import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { nip44 } from "nostr-tools";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import type { EventTemplate, NostrEvent } from "nostr-tools/pure";
import { RelayPool } from "applesauce-relay";

import {
  banlistLocator,
  bytesToHex,
  communityIdOf,
  controlGroupKey,
  hex32,
  random32,
} from "@/lib/concord/derive";
import { buildEditionRumor } from "@/lib/concord/edition";
import {
  KIND_COMMUNITY_LIST,
  KIND_COMMUNITY_LIST_LEGACY,
  KIND_JOIN_LEAVE,
  KIND_SEAL_ENCRYPTED,
  KIND_SEAL_PLAINTEXT,
  KIND_WRAP,
  VSK_BANLIST,
  VSK_CHANNEL,
  VSK_METADATA,
} from "@/lib/concord/kinds";
import type { InviteBundle } from "@/lib/concord/invite";
import { foldControlState, openControlEditions } from "@/lib/concord/control";
import { openWrap, sealRumor, wrapSeal } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";

const readListSlotsForWrite = vi.hoisted(() => vi.fn());
const mirroredMembershipCount = vi.hoisted(() => vi.fn(async () => 0));
const confirmNoListFragments = vi.hoisted(() => vi.fn(async () => true));
const syncCommunities = vi.hoisted(() => vi.fn(async () => ({})));
const loadStoredCommunities = vi.hoisted(() =>
  vi.fn(async (): Promise<Community[]> => []),
);
vi.mock("@/services/concord-communities", () => ({
  readListSlotsForWrite,
  mirroredMembershipCount,
  confirmNoListFragments,
  syncCommunities,
  loadStoredCommunities,
}));
const dissolvedAt = vi.hoisted(() =>
  vi.fn(async (): Promise<number | undefined> => undefined),
);
vi.mock("@/services/concord-dissolution", () => ({ dissolvedAt }));
const readStoredRoster = vi.hoisted(() =>
  vi.fn(async () => ({ coalesced: new Map<string, { state: string }>() })),
);
vi.mock("@/services/concord-members", () => ({ readStoredRoster }));
const foldStoredControl = vi.hoisted(() => vi.fn());
vi.mock("@/services/concord-state", async (importActual) => {
  const actual =
    await importActual<typeof import("@/services/concord-state")>();
  foldStoredControl.mockImplementation(actual.foldStoredControl);
  return { foldStoredControl };
});
const publishEvent = vi.hoisted(() =>
  vi.fn(async (_event: NostrEvent) => undefined),
);
vi.mock("@/services/hub", () => ({ publishEvent }));
const publishWrap = vi.hoisted(() =>
  vi.fn(async (_relays: string[], _wrap: NostrEvent) => ({
    accepted: ["wss://r.example"],
    rejected: [],
  })),
);
vi.mock("@/services/concord-publish", () => ({ publishWrap }));

const { joinFromInvite, JoinError } = await import("./concord-join");

const sk = generateSecretKey();
const pubkey = getPublicKey(sk);
const selfKey = nip44.getConversationKey(sk, pubkey);
const signer = {
  signEvent: async (template: EventTemplate) =>
    finalizeEvent(template, sk) as NostrEvent,
  nip44: {
    encrypt: async (_pk: string, text: string) => nip44.encrypt(text, selfKey),
    decrypt: async (_pk: string, ct: string) => nip44.decrypt(ct, selfKey),
  },
};

const ownerSk = generateSecretKey();
const OWNER = getPublicKey(ownerSk);
const SALT = random32();
const CID = communityIdOf(hex32(OWNER), SALT);
/** The Community's real root: what its Control Plane is wrapped under. */
const ROOT = random32();

const ownerSigner = {
  signEvent: async (template: EventTemplate) =>
    finalizeEvent(template, ownerSk) as NostrEvent,
};

/**
 * One Control edition as the relay holds it: a plaintext-sealed kind-3308
 * rumor, wrapped at the LEGACY control address of `root` (no `control_pk`, so
 * the root-derived key is address, signer and read key at once).
 */
async function controlWrap(opts: {
  root?: Uint8Array;
  communityId?: Uint8Array;
  epoch?: bigint;
  vsk: string;
  entityId: Uint8Array;
  content: unknown;
  actor?: {
    pubkey: string;
    signEvent: (t: EventTemplate) => Promise<NostrEvent>;
  };
  createdAtSecs?: number;
}): Promise<NostrEvent> {
  const actor = opts.actor ?? {
    pubkey: OWNER,
    signEvent: ownerSigner.signEvent,
  };
  const group = controlGroupKey(
    opts.root ?? ROOT,
    opts.communityId ?? CID,
    opts.epoch ?? 0n,
  );
  const rumor = buildEditionRumor({
    vsk: opts.vsk,
    entityId: opts.entityId,
    version: 1n,
    content: JSON.stringify(opts.content),
    actorPubkey: actor.pubkey,
    createdAtSecs: opts.createdAtSecs ?? 1_700_000_000,
  });
  const seal = await sealRumor(rumor, KIND_SEAL_PLAINTEXT, group, actor);
  return wrapSeal(seal, group);
}

/** The owner's genesis metadata edition (CORD-02 §1), the epoch-0 anchor. */
const genesis = () =>
  controlWrap({ vsk: VSK_METADATA, entityId: CID, content: { name: "Test" } });

let relay: MockRelay;
let pool: RelayPool;

/** Serve this plane from the mock relay the default bundle points at. */
async function serve(events: NostrEvent[]) {
  await relay?.close();
  relay = await startMockRelay({ kind: "normal", events });
}

beforeAll(async () => {
  pool = new RelayPool();
  await serve([await genesis()]);
});
afterAll(async () => {
  await relay?.close();
  pool.close();
});

function bundleOf(over: Partial<InviteBundle> = {}): InviteBundle {
  return {
    community_id: bytesToHex(CID),
    owner: OWNER,
    owner_salt: bytesToHex(SALT),
    community_root: bytesToHex(ROOT),
    root_epoch: 0,
    channels: [],
    relays: [relay.url],
    name: "Test",
    ...over,
  };
}

const join = (bundle: InviteBundle) =>
  joinFromInvite(bundle, pubkey, signer, { pool });

/** 32 bytes of hex as the unpadded base64url a fragment is written in. */
function b64(hex: string): string {
  let bin = "";
  for (let i = 0; i < hex.length; i += 2) {
    bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

type WrittenSnapshot = Record<string, unknown> & {
  rev?: number;
  channels?: Array<{ id: string }>;
};

/** What the nth published list event decrypts back to. */
function publishedList(n = 0) {
  const event = publishEvent.mock.calls[n][0];
  return JSON.parse(nip44.decrypt(event.content, selfKey)) as {
    entries: Array<
      Record<string, unknown> & {
        community_id: string;
        seed?: WrittenSnapshot;
        current: WrittenSnapshot;
      }
    >;
    tombstones: Array<{ community_id: string }>;
    frags?: number;
  };
}

/** The kinds of every event published so far, in order. */
const publishedKinds = () => publishEvent.mock.calls.map(([e]) => e.kind);

const chan = (id: string, epoch = 0) => ({
  id,
  key: bytesToHex(random32()),
  epoch,
  name: "c",
});

beforeEach(() => {
  readListSlotsForWrite.mockReset();
  readListSlotsForWrite.mockResolvedValue({ slots: [], unreadable: 0 });
  mirroredMembershipCount.mockReset();
  mirroredMembershipCount.mockResolvedValue(0);
  confirmNoListFragments.mockReset();
  confirmNoListFragments.mockResolvedValue(true);
  loadStoredCommunities.mockReset();
  loadStoredCommunities.mockResolvedValue([]);
  dissolvedAt.mockReset();
  dissolvedAt.mockResolvedValue(undefined);
  publishEvent.mockClear();
  publishWrap.mockClear();
  syncCommunities.mockClear();
});

describe("joinFromInvite", () => {
  it("keeps the fragment's other memberships when it writes the join into it", async () => {
    const existing = { community_id: "aa".repeat(32) };
    readListSlotsForWrite.mockResolvedValue({
      slots: [
        {
          kind: KIND_COMMUNITY_LIST,
          d: "0",
          eventId: "x",
          createdAt: 1_700_000_000,
          list: { frags: 1, entries: [existing], tombstones: [] },
        },
      ],
      unreadable: 0,
    });
    const bundle = bundleOf();
    const outcome = await join(bundle);

    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
    const list = publishedList();
    // The existing membership survives — this is the whole read-modify-write.
    expect(list.entries.map((e) => e.community_id).sort()).toEqual(
      [b64(existing.community_id), b64(bundle.community_id)].sort(),
    );
    expect(list.frags).toBe(1);
    // …and the write must outrank the copy it replaces, or a relay resolving on
    // created_at alone can discard it.
    const event = publishEvent.mock.calls[0][0];
    expect(event.created_at).toBeGreaterThan(1_700_000_000);
  });

  it("REFUSES to write when part of the List would not decrypt", async () => {
    // The write replaces the coordinate, so publishing over a slot this client
    // cannot read destroys every membership in it — keys included.
    readListSlotsForWrite.mockResolvedValue({ slots: [], unreadable: 1 });
    await expect(join(bundleOf())).rejects.toThrow(JoinError);
    expect(publishEvent).not.toHaveBeenCalled();
    expect(publishWrap).not.toHaveBeenCalled();
  });

  it("REFUSES to write when no relay served a List the vault says exists", async () => {
    readListSlotsForWrite.mockResolvedValue({ slots: [], unreadable: 0 });
    mirroredMembershipCount.mockResolvedValue(3);
    await expect(join(bundleOf())).rejects.toThrow(/could not be read/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("never opens fragment 0 without a complete read proving no fragment exists (§8: absence is never a fact)", async () => {
    // An unseen fragment 0 would be overwritten and fragments 1.. pushed out
    // of range by `frags: 1`: an unanswered relay is not an empty one.
    confirmNoListFragments.mockResolvedValue(false);
    await expect(join(bundleOf())).rejects.toThrow(/could not be confirmed/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("writes a first List as fragment 0 when the member genuinely has none", async () => {
    await join(bundleOf());
    const event = publishEvent.mock.calls[0][0];
    expect(event.kind).toBe(KIND_COMMUNITY_LIST);
    expect(event.tags).toEqual([["d", "0"]]);
    expect(publishedList().entries).toHaveLength(1);
  });

  it("keys a fragment write by its own index", async () => {
    readListSlotsForWrite.mockResolvedValue({
      slots: [
        {
          kind: KIND_COMMUNITY_LIST,
          d: "1",
          eventId: "y",
          createdAt: 1_700_000_000,
          list: { frags: 2, entries: [], tombstones: [] },
        },
      ],
      unreadable: 0,
    });
    await join(bundleOf());
    const event = publishEvent.mock.calls[0][0];
    expect(event.kind).toBe(KIND_COMMUNITY_LIST);
    expect(event.tags).toEqual([["d", "1"]]);
  });

  it("writes only the fragment, never the union, when the member holds both generations", async () => {
    // CORD-02 §8, owner decision: 13302 read, never written. The fragment takes
    // its own page plus the join; the retired List's other memberships stay
    // where they are, still read.
    const onlyInFragment = {
      community_id: "bb".repeat(32),
      current: { owner: "cc".repeat(32), mystery: 7 },
      added_at: 5,
    };
    readListSlotsForWrite.mockResolvedValue({
      slots: [
        {
          kind: KIND_COMMUNITY_LIST,
          d: "0",
          eventId: "y",
          createdAt: 1_700_000_500,
          list: { entries: [onlyInFragment], tombstones: [] },
        },
        {
          kind: KIND_COMMUNITY_LIST_LEGACY,
          d: "",
          eventId: "x",
          createdAt: 1_700_000_900,
          list: {
            entries: [{ community_id: "aa".repeat(32) }],
            tombstones: [],
          },
        },
      ],
      unreadable: 0,
    });
    const bundle = bundleOf();
    const outcome = await join(bundle);

    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
    expect(publishedKinds()).toEqual([KIND_COMMUNITY_LIST]);

    // Spelled the way §8 fixes for the fragmented kind, and without "aa".
    const fragment = publishedList(0);
    expect(fragment.entries.map((e) => e.community_id).sort()).toEqual(
      [b64("bb".repeat(32)), b64(bundle.community_id)].sort(),
    );
    // The page's other entry rides through with its unknown fields intact.
    expect(
      fragment.entries.find((e) => e.community_id === b64("bb".repeat(32)))
        ?.current.mystery,
    ).toBe(7);

    // The write outranks the copy IT replaces, not the retired List.
    const event = publishEvent.mock.calls[0][0];
    expect(event.created_at).toBeGreaterThan(1_700_000_500);
    expect(event.tags).toEqual([["d", "0"]]);
  });

  it("rewrites the fragment already holding the membership, not the newest", async () => {
    const communityId = bundleOf().community_id;
    readListSlotsForWrite.mockResolvedValue({
      slots: [
        {
          kind: KIND_COMMUNITY_LIST,
          d: "0",
          eventId: "y",
          createdAt: 1_700_000_000,
          list: { entries: [{ community_id: communityId }], tombstones: [] },
        },
        {
          kind: KIND_COMMUNITY_LIST,
          d: "1",
          eventId: "z",
          createdAt: 1_700_000_900,
          list: { entries: [], tombstones: [] },
        },
      ],
      unreadable: 0,
    });
    await join(bundleOf());
    expect(publishEvent.mock.calls).toHaveLength(1);
    expect(publishEvent.mock.calls[0][0].tags).toEqual([["d", "0"]]);
  });

  it("fails the join when its one write is refused, even with a retired List held", async () => {
    // There is no second generation to fall back on: the retired List is never
    // written, so a refused fragment means nothing landed.
    readListSlotsForWrite.mockResolvedValue({
      slots: [
        {
          kind: KIND_COMMUNITY_LIST_LEGACY,
          d: "",
          eventId: "x",
          createdAt: 1_700_000_000,
          list: { entries: [], tombstones: [] },
        },
        {
          kind: KIND_COMMUNITY_LIST,
          d: "0",
          eventId: "y",
          createdAt: 1_700_000_500,
          list: { entries: [], tombstones: [] },
        },
      ],
      unreadable: 0,
    });
    publishEvent.mockImplementationOnce(async () => {
      throw new Error("every relay refused it");
    });
    await expect(join(bundleOf())).rejects.toThrow(/could not be saved/);
    expect(publishedKinds()).toEqual([KIND_COMMUNITY_LIST]);
  });

  it("refuses the join only when nothing fits at all", async () => {
    // A fragment page has no narrower form: §8 scopes the write to its own
    // page, so an overflowing one is the member needing a repack.
    readListSlotsForWrite.mockResolvedValue({
      slots: [
        {
          kind: KIND_COMMUNITY_LIST,
          d: "0",
          eventId: "x",
          createdAt: 1_700_000_000,
          list: {
            entries: [
              {
                community_id: "aa".repeat(32),
                current: { name: "x".repeat(70_000) },
              },
            ],
            tombstones: [],
          },
        },
      ],
      unreadable: 0,
    });
    await expect(join(bundleOf())).rejects.toThrow(/too large/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("refuses an expired invite, before anything is signed", async () => {
    const stale = bundleOf({ expires_at: Date.now() - 1000 });
    await expect(join(stale)).rejects.toThrow(/expired/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("announces the join at the guestbook, sealed and wrapped", async () => {
    await join(bundleOf());
    const [relays, wrap] = publishWrap.mock.calls[0];
    expect(relays).toEqual([relay.url]);
    expect(wrap.kind).toBe(KIND_WRAP);
    // The rumor is sealed ENCRYPTED (CORD-02 §5) — only the Control Plane is
    // plaintext — so the wrap opens to a 20013 seal, never a bare rumor.
    expect(wrap.tags.some((t) => t[0] === "p")).toBe(true);
    expect(KIND_SEAL_ENCRYPTED).toBe(20013);
    expect(KIND_JOIN_LEAVE).toBe(3306);
  });

  it("keeps the membership when only the announcement fails", async () => {
    // The Guestbook is off-consensus: a failure costs a row in a members list,
    // never access.
    publishWrap.mockRejectedValueOnce(new Error("every relay refused"));
    const outcome = await join(bundleOf());
    expect(outcome.guestbook).toBe("failed");
    expect(publishEvent).toHaveBeenCalledTimes(1);
  });

  describe("the §8 writer rules on a fragment", () => {
    const A = chan("aa".repeat(32));
    const B = chan("bb".repeat(32));

    /** The membership as another device wrote it into fragment 0. */
    function heldFragment(
      bundle: InviteBundle,
      current: Record<string, unknown>,
      extra: Partial<Record<string, unknown>> = {},
    ) {
      const { community_id: _id, ...material } = bundle;
      return {
        kind: KIND_COMMUNITY_LIST,
        d: "0",
        eventId: "y",
        createdAt: 1_700_000_000,
        list: {
          frags: 1,
          entries: [
            {
              community_id: bundle.community_id,
              current: { ...material, ...current },
              added_at: 1000,
              ...extra,
            },
          ],
          tombstones: [],
        },
      };
    }

    it("bumps rev past what it read when a re-join grants a channel key", async () => {
      const bundle = bundleOf({ channels: [B] });
      readListSlotsForWrite.mockResolvedValue({
        slots: [heldFragment(bundle, { channels: [A] })],
        unreadable: 0,
      });
      await joinFromInvite(bundle, pubkey, signer);
      const [entry] = publishedList().entries;
      // The read copy is the base and the bundle only adds to it…
      expect(entry.current.channels?.map((c) => c.id)).toEqual([
        b64(A.id),
        b64(B.id),
      ]);
      // …and the change is a revision, or a stale copy on any relay would
      // out-sort it forever.
      expect(entry.current.rev).toBe(1);
      // The two required omissions: no id inside the snapshot, no equal seed.
      expect(entry.current.community_id).toBeUndefined();
      expect(entry.seed).toBeUndefined();
    });

    it("keeps the rev it read when the join changes nothing", async () => {
      const bundle = bundleOf({ channels: [A] });
      readListSlotsForWrite.mockResolvedValue({
        slots: [heldFragment(bundle, { channels: [A], rev: 3 })],
        unreadable: 0,
      });
      await joinFromInvite(bundle, pubkey, signer);
      const [entry] = publishedList().entries;
      expect(entry.current.rev).toBe(3);
      expect(entry.current.channels?.map((c) => c.id)).toEqual([b64(A.id)]);
    });

    it("reads the rev from every copy it holds, not just the page it rewrites", async () => {
      // The fragment's copy was never revised; the retired List's was, three
      // times. A bump that only looked at the page would land UNDER it.
      const bundle = bundleOf({ channels: [B] });
      const { community_id: _id, ...material } = bundle;
      readListSlotsForWrite.mockResolvedValue({
        slots: [
          heldFragment(bundle, { channels: [] }),
          {
            kind: KIND_COMMUNITY_LIST_LEGACY,
            d: "",
            eventId: "x",
            createdAt: 1_700_000_000,
            list: {
              entries: [
                {
                  community_id: bundle.community_id,
                  seed: { ...material, channels: [A], rev: 3 },
                  current: { ...material, channels: [A], rev: 3 },
                  added_at: 1000,
                },
              ],
              tombstones: [],
            },
          },
        ],
        unreadable: 0,
      });
      await joinFromInvite(bundle, pubkey, signer);
      // Only the fragment is written, but its rev clears the retired copy's.
      expect(publishedKinds()).toEqual([KIND_COMMUNITY_LIST]);
      const fragment = publishedList(0).entries[0];
      expect(fragment.current.rev).toBe(4);
      expect(fragment.current.channels?.map((c) => c.id)).toEqual([
        b64(A.id),
        b64(B.id),
      ]);
    });

    it("drops a retired entry from the fragment it rewrites", async () => {
      // The tombstone alone carries the state; the entry it retires is whole
      // snapshots with private keys inside, paid on every device, forever.
      const bundle = bundleOf();
      const retired = {
        community_id: "bb".repeat(32),
        current: { owner: "cc".repeat(32), channels: [A] },
        added_at: 5,
      };
      readListSlotsForWrite.mockResolvedValue({
        slots: [
          {
            kind: KIND_COMMUNITY_LIST,
            d: "0",
            eventId: "y",
            createdAt: 1_700_000_000,
            list: {
              entries: [retired],
              tombstones: [
                { community_id: retired.community_id, removed_at: 5 },
              ],
            },
          },
          {
            kind: KIND_COMMUNITY_LIST_LEGACY,
            d: "",
            eventId: "x",
            createdAt: 1_700_000_000,
            list: { entries: [], tombstones: [] },
          },
        ],
        unreadable: 0,
      });
      await joinFromInvite(bundle, pubkey, signer);
      expect(publishedKinds()).toEqual([KIND_COMMUNITY_LIST]);
      const fragment = publishedList(0);
      expect(fragment.entries.map((e) => e.community_id)).toEqual([
        b64(bundle.community_id),
      ]);
      expect(fragment.tombstones.map((t) => t.community_id)).toEqual([
        b64(retired.community_id),
      ]);
    });

    it("measures the ceiling in bytes, not UTF-16 units", async () => {
      // NIP-44 ciphertext is base64, so on a real signer the two agree; this
      // pins the unit the guard uses, with a signer that encrypts to nothing.
      const plain = {
        ...signer,
        nip44: {
          encrypt: async (_pk: string, text: string) => text,
          decrypt: async (_pk: string, text: string) => text,
        },
      };
      readListSlotsForWrite.mockResolvedValue({
        slots: [
          {
            kind: KIND_COMMUNITY_LIST_LEGACY,
            d: "",
            eventId: "x",
            createdAt: 1_700_000_000,
            list: {
              entries: [
                {
                  community_id: "aa".repeat(32),
                  // 30,000 code units, 90,000 bytes.
                  current: { name: "€".repeat(30_000) },
                },
              ],
              tombstones: [],
            },
          },
        ],
        unreadable: 0,
      });
      const bundle = bundleOf();
      await joinFromInvite(bundle, pubkey, plain);
      // Counted in UTF-16 units the union would fit and carry "aa" across;
      // counted in bytes it does not, so fragment 0 carries the join alone.
      const written = JSON.parse(publishEvent.mock.calls[0][0].content) as {
        entries: Array<{ community_id: string }>;
        frags?: number;
      };
      expect(written.entries.map((e) => e.community_id)).toEqual([
        b64(bundle.community_id),
      ]);
      expect(written.frags).toBe(1);
    });
  });
});

describe("joinFromInvite — CORD-02 §8, owner decision: 13302 read, never written", () => {
  const retiredSlot = (entries: unknown[], createdAt = 1_700_000_000) => ({
    kind: KIND_COMMUNITY_LIST_LEGACY,
    d: "",
    eventId: "x",
    createdAt,
    list: { entries, tombstones: [] },
  });

  it("(a) gives a member with no List fragment 0 with frags 1, and no 13302", async () => {
    const outcome = await join(bundleOf());
    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
    expect(publishedKinds()).toEqual([KIND_COMMUNITY_LIST]);
    expect(publishEvent.mock.calls[0][0].tags).toEqual([["d", "0"]]);
    const list = publishedList();
    expect(list.frags).toBe(1);
    expect(list.entries.map((e) => e.community_id)).toEqual([
      b64(bundleOf().community_id),
    ]);
  });

  it("(b) migrates a 13302-only List's other memberships into fragment 0 with the join", async () => {
    const other = {
      community_id: "aa".repeat(32),
      current: { owner: "cc".repeat(32), mystery: 7 },
      added_at: 5,
    };
    readListSlotsForWrite.mockResolvedValue({
      slots: [retiredSlot([other])],
      unreadable: 0,
    });
    const bundle = bundleOf();
    const outcome = await join(bundle);

    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
    expect(publishedKinds()).toEqual([KIND_COMMUNITY_LIST]);
    const event = publishEvent.mock.calls[0][0];
    expect(event.tags).toEqual([["d", "0"]]);
    const list = publishedList();
    expect(list.frags).toBe(1);
    expect(list.entries.map((e) => e.community_id).sort()).toEqual(
      [b64(other.community_id), b64(bundle.community_id)].sort(),
    );
    expect(
      list.entries.find((e) => e.community_id === b64(other.community_id))
        ?.current.mystery,
    ).toBe(7);
  });

  it("(c) writes only a fragment for a member holding both, yet keeps the key read from 13302", async () => {
    const onlyInRetired = chan("dd".repeat(32));
    const bundle = bundleOf({ channels: [] });
    const { community_id: _id, ...material } = bundle;
    readListSlotsForWrite.mockResolvedValue({
      slots: [
        {
          kind: KIND_COMMUNITY_LIST,
          d: "0",
          eventId: "y",
          createdAt: 1_700_000_500,
          list: { frags: 1, entries: [], tombstones: [] },
        },
        retiredSlot([
          {
            community_id: bundle.community_id,
            current: { ...material, channels: [onlyInRetired] },
            added_at: 1000,
          },
        ]),
      ],
      unreadable: 0,
    });
    const outcome = await join(bundle);

    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
    expect(publishedKinds()).toEqual([KIND_COMMUNITY_LIST]);
    const [entry] = publishedList().entries;
    expect(entry.community_id).toBe(b64(bundle.community_id));
    expect(entry.current.channels?.map((c) => c.id)).toEqual([
      b64(onlyInRetired.id),
    ]);
  });

  it("(d) falls back to the join alone when the 13302 union will not fit fragment 0", async () => {
    // Joining outranks migrating: the retired List keeps the rest, still read.
    const huge = {
      community_id: "bb".repeat(32),
      current: { owner: "cc".repeat(32), name: "x".repeat(70_000) },
      added_at: 5,
    };
    readListSlotsForWrite.mockResolvedValue({
      slots: [retiredSlot([huge])],
      unreadable: 0,
    });
    const bundle = bundleOf();
    const outcome = await join(bundle);

    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
    expect(publishedKinds()).toEqual([KIND_COMMUNITY_LIST]);
    const list = publishedList();
    expect(list.frags).toBe(1);
    expect(list.tombstones).toEqual([]);
    expect(list.entries.map((e) => e.community_id)).toEqual([
      b64(bundle.community_id),
    ]);
  });
});

/** The genesis plane folded as `foldStoredControl` would from the store. */
async function storedFold(extra: NostrEvent[] = []) {
  const view = controlGroupKey(ROOT, CID, 0n);
  const opened = (await Promise.all([genesis(), ...extra])).map((w) =>
    openWrap(w, view),
  );
  return foldControlState(openControlEditions(opened), CID, OWNER);
}

describe("joinFromInvite — authenticating the root (CORD-05 §1, §6)", () => {
  /** A held membership, as the vault rehydrates it. */
  function heldCommunity(over: Partial<Community> = {}): Community {
    return {
      id: CID,
      idHex: bytesToHex(CID),
      owner: OWNER,
      ownerSalt: SALT,
      root: ROOT,
      rootEpoch: 0n,
      heldRoots: [],
      privateChannels: [],
      relays: [relay.url],
      name: "Test",
      ...over,
    };
  }

  afterEach(async () => {
    // Most cases swap the served plane; put the anchored one back.
    await serve([await genesis()]);
  });

  it("accepts when the owner's genesis metadata opens under the delivered keys", async () => {
    const outcome = await join(bundleOf());
    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
  });

  it("writes NOTHING when the plane read whole holds no anchor", async () => {
    // "The verdict is drawn from absence, so it trusts only a complete read: an
    // empty or unreachable plane defers the join, never waves it through."
    await serve([]);
    await expect(join(bundleOf())).rejects.toThrow(/not accepted/);
    expect(publishEvent).not.toHaveBeenCalled();
    expect(publishWrap).not.toHaveBeenCalled();
    expect(readListSlotsForWrite).not.toHaveBeenCalled();
  });

  it("defers, rather than refuses, when no relay could be read", async () => {
    await expect(
      join(bundleOf({ relays: ["ws://127.0.0.1:1"] })),
    ).rejects.toThrow(/could not be read/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("refuses a real Community's identity paired with an attacker's root", async () => {
    // The owner proof passes — community_id, owner and salt are the real ones,
    // riding in every bundle — but the genesis lives under ROOT, and the plane
    // this root addresses is empty.
    const forged = bundleOf({ community_root: bytesToHex(random32()) });
    await expect(join(forged)).rejects.toThrow(/not accepted/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("refuses another Community's genesis re-wrapped under the attacker's root", async () => {
    // The attacker owns a Community too, and re-wraps ITS genesis (the owner's
    // genuine signature) at the address the forged root derives: the eid names
    // the other Community, so it anchors nothing here.
    const attackerRoot = random32();
    const otherSalt = random32();
    const otherCid = communityIdOf(hex32(OWNER), otherSalt);
    await serve([
      await controlWrap({
        root: attackerRoot,
        communityId: CID,
        vsk: VSK_METADATA,
        entityId: otherCid,
        content: { name: "Other" },
      }),
    ]);
    await expect(
      join(bundleOf({ community_root: bytesToHex(attackerRoot) })),
    ).rejects.toThrow(/not accepted/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("on a rotated plane wants the Community's metadata head AND an owner-signed edition", async () => {
    // Compaction re-wraps current heads: the metadata head may be an admin's,
    // and the owner's signature can be on anything that survived.
    const adminSk = generateSecretKey();
    const admin = {
      pubkey: getPublicKey(adminSk),
      signEvent: async (t: EventTemplate) =>
        finalizeEvent(t, adminSk) as NostrEvent,
    };
    const rotated = random32();
    const at = { root: rotated, epoch: 2n };
    const metadataHead = await controlWrap({
      ...at,
      vsk: VSK_METADATA,
      entityId: CID,
      content: { name: "Renamed" },
      actor: admin,
    });
    const ownerChannel = await controlWrap({
      ...at,
      vsk: VSK_CHANNEL,
      entityId: random32(),
      content: { name: "general", private: false },
    });
    // `serve` restarts the relay on a fresh port, so the bundle is built after
    // each serve to point at the live one.
    const bundle = () =>
      bundleOf({ community_root: bytesToHex(rotated), root_epoch: 2 });

    await serve([metadataHead]);
    await expect(join(bundle())).rejects.toThrow(/not accepted/);

    await serve([metadataHead, ownerChannel]);
    const outcome = await join(bundle());
    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
  });

  it("refuses a Community whose Banlist names the joiner", async () => {
    await serve([
      await genesis(),
      await controlWrap({
        vsk: VSK_BANLIST,
        entityId: banlistLocator(CID),
        content: [pubkey],
        createdAtSecs: 1_700_000_001,
      }),
    ]);
    await expect(join(bundleOf())).rejects.toThrow(/banned/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("refuses a Community this client holds as dissolved, without a relay read", async () => {
    dissolvedAt.mockResolvedValue(7_000);
    await expect(
      join(bundleOf({ relays: ["ws://127.0.0.1:1"] })),
    ).rejects.toThrow(/dissolved/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("refuses a bundle whose base differs from the membership already held", async () => {
    loadStoredCommunities.mockResolvedValue([heldCommunity()]);
    for (const over of [
      { community_root: bytesToHex(random32()) },
      { root_epoch: 1 },
      { control_pk: "ab".repeat(32) },
    ]) {
      await expect(join(bundleOf(over))).rejects.toThrow(/do not match/);
    }
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("lets a matching bundle fill gaps without re-reading the plane", async () => {
    // The held root was authenticated when first accepted; a bundle that only
    // vends a Channel key needs no anchor read — even with its relays dark.
    // The stored fold judges the grant (legacy Roster: key possession).
    loadStoredCommunities.mockResolvedValue([heldCommunity()]);
    foldStoredControl.mockResolvedValueOnce(await storedFold());
    const outcome = await join(
      bundleOf({
        relays: ["ws://127.0.0.1:1"],
        channels: [
          {
            id: "cd".repeat(32),
            key: "ef".repeat(32),
            epoch: 1,
            name: "staff",
          },
        ],
      }),
    );
    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
  });

  it("writes no second Join while the member's own Join stands (CORD-02 §5)", async () => {
    // "A client never publishes a Join while one of its own stands."
    loadStoredCommunities.mockResolvedValue([heldCommunity()]);
    foldStoredControl.mockResolvedValueOnce(await storedFold());
    readStoredRoster.mockResolvedValueOnce({
      coalesced: new Map([[pubkey, { state: "join" }]]),
    });
    const outcome = await join(
      bundleOf({ channels: [chan("cd".repeat(32), 1)] }),
    );
    expect(outcome.guestbook).toBe("standing");
    expect(publishWrap).not.toHaveBeenCalled();
  });

  it("does write a Join for a held member whose own state is not a standing Join", async () => {
    // The vault holding the Community is not a Join standing: a kicked member,
    // or one whose Join never landed, re-announces on accepting an invite.
    for (const state of ["kick", undefined]) {
      publishWrap.mockClear();
      loadStoredCommunities.mockResolvedValue([heldCommunity()]);
      foldStoredControl.mockResolvedValueOnce(await storedFold());
      readStoredRoster.mockResolvedValueOnce({
        coalesced: new Map(state ? [[pubkey, { state }]] : []),
      });
      const outcome = await join(
        bundleOf({ channels: [chan("cd".repeat(32), 1)] }),
      );
      expect(outcome.guestbook).toBe("published");
      expect(publishWrap).toHaveBeenCalledTimes(1);
    }
  });
});

describe("joinFromInvite — whose Channel keys it keeps (CORD-03 §5, CORD-05 §1)", () => {
  afterEach(async () => {
    await serve([await genesis()]);
  });

  const written = () =>
    (publishedList().entries[0].current.channels ?? []).map((c) => c.id);

  it("never stores a public grant (key = community_root) as a private key", async () => {
    const pub = {
      id: "aa".repeat(32),
      key: bytesToHex(ROOT),
      epoch: 0,
      name: "general",
    };
    const priv = chan("bb".repeat(32), 1);
    const outcome = await join(bundleOf({ channels: [pub, priv] }));
    expect(written()).toEqual([b64(priv.id)]);
    expect(outcome.refusedChannels).toBeUndefined();
  });

  it("drops the Channel keys a banned sender hands over, and keeps the join", async () => {
    // "from a deliverer it says holds the key's Channel and hasn't banned"
    const sender = getPublicKey(generateSecretKey());
    await serve([
      await genesis(),
      await controlWrap({
        vsk: VSK_BANLIST,
        entityId: banlistLocator(CID),
        content: [sender],
        createdAtSecs: 1_700_000_001,
      }),
    ]);
    const outcome = await joinFromInvite(
      bundleOf({ channels: [chan("bb".repeat(32), 1)] }),
      pubkey,
      signer,
      { pool, sender },
    );
    expect(outcome.refusedChannels).toBe(1);
    expect(written()).toEqual([]);
  });

  it("refuses a catch-up bundle for a held Community whose Banlist names the reader", async () => {
    // CORD-05 §6: "A recipient refuses a Direct Invite to a Community that has
    // banned it" — a held one too.
    loadStoredCommunities.mockResolvedValue([
      {
        id: CID,
        idHex: bytesToHex(CID),
        owner: OWNER,
        ownerSalt: SALT,
        root: ROOT,
        rootEpoch: 0n,
        heldRoots: [],
        privateChannels: [],
        relays: [relay.url],
        name: "Test",
      },
    ]);
    foldStoredControl.mockResolvedValueOnce(
      await storedFold([
        await controlWrap({
          vsk: VSK_BANLIST,
          entityId: banlistLocator(CID),
          content: [pubkey],
          createdAtSecs: 1_700_000_001,
        }),
      ]),
    );
    await expect(
      join(bundleOf({ channels: [chan("bb".repeat(32), 1)] })),
    ).rejects.toThrow(/banned/);
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("defers a catch-up when this device has not read the plane, rather than judging an empty fold", async () => {
    // An empty fold reads as a legacy Roster with nobody banned: it must not
    // wave a key through.
    loadStoredCommunities.mockResolvedValue([
      {
        id: CID,
        idHex: bytesToHex(CID),
        owner: OWNER,
        ownerSalt: SALT,
        root: ROOT,
        rootEpoch: 0n,
        heldRoots: [],
        privateChannels: [],
        relays: [relay.url],
        name: "Test",
      },
    ]);
    foldStoredControl.mockResolvedValueOnce(foldControlState([], CID, OWNER));
    await expect(
      join(bundleOf({ channels: [chan("bb".repeat(32), 1)] })),
    ).rejects.toThrow(/not loaded yet/);
    expect(publishEvent).not.toHaveBeenCalled();
  });
});
