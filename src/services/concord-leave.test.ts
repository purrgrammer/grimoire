/**
 * Leaving a Community (CORD-02 §5 Leave, §8 tombstone and capture). Fails on
 * `main`, which had no leave path at all (re-audit at d9cc3c5, interop run).
 */
import { canonical32 } from "@/lib/concord/community-list";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nip44 } from "nostr-tools";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import type { EventTemplate, NostrEvent } from "nostr-tools/pure";

import {
  bytesToHex,
  communityIdOf,
  guestbookGroupKey,
  hex32,
  random32,
} from "@/lib/concord/derive";
import {
  KIND_COMMUNITY_LIST,
  KIND_COMMUNITY_LIST_LEGACY,
  KIND_JOIN_LEAVE,
} from "@/lib/concord/kinds";
import { openWrap } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";
import db from "@/services/db";

const readListSlotsForWrite = vi.hoisted(() => vi.fn());
const syncCommunities = vi.hoisted(() => vi.fn(async () => ({})));
const loadStoredCommunities = vi.hoisted(() =>
  vi.fn(async (): Promise<Community[]> => []),
);
vi.mock("@/services/concord-communities", () => ({
  readListSlotsForWrite,
  syncCommunities,
  loadStoredCommunities,
  mirroredMembershipCount: vi.fn(async () => 0),
  confirmNoListFragments: vi.fn(async () => true),
}));
const publishEvent = vi.hoisted(() =>
  vi.fn(async (_event: NostrEvent) => undefined),
);
vi.mock("@/services/hub", () => ({ publishEvent }));
const publishWrap = vi.hoisted(() =>
  vi.fn(async (_relays: string[], _wrap: NostrEvent) => ({
    accepted: ["ws://r"],
    rejected: [],
  })),
);
vi.mock("@/services/concord-publish", () => ({ publishWrap }));
const clearCommunityRumors = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/services/concord-rumor-store", async (importActual) => ({
  ...(await importActual<typeof import("@/services/concord-rumor-store")>()),
  clearCommunityRumors,
}));

const { leaveCommunity, departedEntry } = await import("./concord-leave");

const sk = generateSecretKey();
const pubkey = getPublicKey(sk);
const selfKey = nip44.getConversationKey(sk, pubkey);
const signer = {
  signEvent: async (t: EventTemplate) => finalizeEvent(t, sk) as NostrEvent,
  nip44: {
    encrypt: async (_pk: string, text: string) => nip44.encrypt(text, selfKey),
    decrypt: async (_pk: string, ct: string) => nip44.decrypt(ct, selfKey),
  },
};

const OWNER = getPublicKey(generateSecretKey());
const SALT = random32();
const CID = communityIdOf(hex32(OWNER), SALT);
const CID_HEX = bytesToHex(CID);
const ROOT = random32();
const OTHER = bytesToHex(random32());

const community: Community = {
  id: CID,
  idHex: CID_HEX,
  owner: OWNER,
  ownerSalt: SALT,
  root: ROOT,
  rootEpoch: 2n,
  heldRoots: [],
  privateChannels: [],
  relays: ["ws://127.0.0.1:1"],
  name: "Lantern Club",
};

const material = (name: string) => ({
  owner: OWNER,
  owner_salt: bytesToHex(SALT),
  community_root: bytesToHex(ROOT),
  root_epoch: 2,
  channels: [
    { id: "cd".repeat(32), key: "ef".repeat(32), epoch: 1, name: "staff" },
  ],
  relays: ["ws://127.0.0.1:1"],
  name,
});

function slot(kind: number, d: string, entries: string[], extra = {}) {
  return {
    kind,
    d,
    eventId: `${kind}:${d}`,
    createdAt: 1_700_000_000,
    list: {
      ...extra,
      entries: entries.map((id) => ({
        community_id: id,
        current: material(id === CID_HEX ? "Lantern Club" : "Other"),
        added_at: 1_000,
      })),
      tombstones: [],
    },
  };
}

function published(n: number) {
  const event = publishEvent.mock.calls[n][0];
  return {
    event,
    list: JSON.parse(nip44.decrypt(event.content, selfKey)) as {
      entries: Array<{ community_id: string }>;
      tombstones: Array<{ community_id: string; removed_at: number }>;
    },
  };
}

beforeEach(async () => {
  readListSlotsForWrite.mockReset();
  loadStoredCommunities.mockReset();
  loadStoredCommunities.mockResolvedValue([community]);
  publishEvent.mockClear();
  publishWrap.mockClear();
  publishEvent.mockReset();
  publishEvent.mockImplementation(async () => undefined);
  publishWrap.mockImplementation(async () => ({
    accepted: ["ws://r"],
    rejected: [],
  }));
  syncCommunities.mockClear();
  clearCommunityRumors.mockClear();
  await db.concordKv.clear();
});

describe("leaveCommunity (CORD-02 §5, §8)", () => {
  it("publishes a self-signed Leave at the current epoch's Guestbook", async () => {
    readListSlotsForWrite.mockResolvedValue({
      slots: [slot(KIND_COMMUNITY_LIST_LEGACY, "", [CID_HEX])],
      unreadable: 0,
    });
    const outcome = await leaveCommunity(CID_HEX, pubkey, signer);
    expect(outcome.guestbook).toBe("published");
    const [relays, wrap] = publishWrap.mock.calls[0];
    expect(relays).toEqual(community.relays);
    const opened = openWrap(wrap, guestbookGroupKey(ROOT, CID, 2n));
    expect(opened.kind).toBe(KIND_JOIN_LEAVE);
    expect(opened.content).toBe("leave");
    expect(opened.author).toBe(pubkey);
  });

  it("tombstones the membership and drops its entry, keeping every other one", async () => {
    readListSlotsForWrite.mockResolvedValue({
      slots: [
        slot(KIND_COMMUNITY_LIST, "0", [OTHER], { frags: 2 }),
        slot(KIND_COMMUNITY_LIST, "1", [CID_HEX], { frags: 2 }),
        slot(KIND_COMMUNITY_LIST_LEGACY, "", [CID_HEX, OTHER]),
      ],
      unreadable: 0,
    });
    const before = Date.now();
    const outcome = await leaveCommunity(CID_HEX, pubkey, signer);
    // The retired List is read, never written (owner decision): the
    // fragment's tombstone retires the 13302 copy for every reader.
    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
    // Only the fragment holding it is rewritten (a scoped write, §8).
    const writes = publishEvent.mock.calls.map((_, i) => published(i));
    const frag = writes.find((w) => w.event.kind === KIND_COMMUNITY_LIST)!;
    expect(frag.event.tags).toEqual([["d", "1"]]);
    expect(frag.list.entries).toEqual([]);
    expect(frag.list.tombstones).toHaveLength(1);
    expect(frag.list.tombstones[0].removed_at).toBeGreaterThanOrEqual(before);
    expect(
      writes.some((w) => w.event.kind === KIND_COMMUNITY_LIST_LEGACY),
    ).toBe(false);
    // Local teardown: the vault re-read, the decrypted messages wiped.
    expect(syncCommunities).toHaveBeenCalled();
    expect(clearCommunityRumors).toHaveBeenCalledWith(CID_HEX);
  });

  it("opens fragment 0 when only the retired List holds it, never writing 13302 (owner decision)", async () => {
    readListSlotsForWrite.mockResolvedValue({
      slots: [slot(KIND_COMMUNITY_LIST_LEGACY, "", [CID_HEX, OTHER])],
      unreadable: 0,
    });
    const outcome = await leaveCommunity(CID_HEX, pubkey, signer);
    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
    const [write] = publishEvent.mock.calls.map((_, i) => published(i));
    expect(write.event.tags).toEqual([["d", "0"]]);
    expect((write.list as { frags?: number }).frags).toBe(1);
    // The retired List's other membership migrates; the left one is
    // tombstoned, its entry dropped.
    // Fragment ids are written in base64url (§8); read them back as hex.
    expect(write.list.entries.map((e) => canonical32(e.community_id))).toEqual([
      OTHER,
    ]);
    expect(
      write.list.tombstones.map((t) => canonical32(t.community_id)),
    ).toEqual([CID_HEX]);
  });

  it("captures the departing keys locally before tombstoning (§8 SHOULD)", async () => {
    readListSlotsForWrite.mockResolvedValue({
      slots: [slot(KIND_COMMUNITY_LIST_LEGACY, "", [CID_HEX])],
      unreadable: 0,
    });
    await leaveCommunity(CID_HEX, pubkey, signer);
    const captured = (await departedEntry(pubkey, CID_HEX)) as {
      entry: { current: { community_root: string; channels: unknown[] } };
    };
    expect(captured.entry.current.community_root).toBe(bytesToHex(ROOT));
    expect(captured.entry.current.channels).toHaveLength(1);
  });

  it("writes nothing when part of the List would not decrypt, or none was served", async () => {
    for (const read of [
      { slots: [slot(KIND_COMMUNITY_LIST, "0", [CID_HEX])], unreadable: 1 },
      { slots: [], unreadable: 0 },
    ]) {
      readListSlotsForWrite.mockResolvedValue(read);
      await expect(leaveCommunity(CID_HEX, pubkey, signer)).rejects.toThrow(
        /nothing was changed/,
      );
    }
    expect(publishWrap).not.toHaveBeenCalled();
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("still tombstones when the Guestbook Leave fails (it is off-consensus)", async () => {
    publishWrap.mockImplementation(async () => {
      throw new Error("relay down");
    });
    readListSlotsForWrite.mockResolvedValue({
      slots: [slot(KIND_COMMUNITY_LIST_LEGACY, "", [CID_HEX])],
      unreadable: 0,
    });
    const outcome = await leaveCommunity(CID_HEX, pubkey, signer);
    expect(outcome.guestbook).toBe("failed");
    expect(published(0).list.tombstones).toHaveLength(1);
  });

  it("announces nothing when the List write fails: the tombstone goes first", async () => {
    publishEvent.mockImplementationOnce(async () => {
      throw new Error("blocked");
    });
    readListSlotsForWrite.mockResolvedValue({
      slots: [slot(KIND_COMMUNITY_LIST_LEGACY, "", [CID_HEX])],
      unreadable: 0,
    });
    await expect(leaveCommunity(CID_HEX, pubkey, signer)).rejects.toThrow(
      /You have not left/,
    );
    expect(publishWrap).not.toHaveBeenCalled();
    expect(clearCommunityRumors).not.toHaveBeenCalled();
  });

  it("refuses the owner, and a staffer holding the control_root", async () => {
    for (const held of [
      { ...community, owner: pubkey },
      { ...community, controlRoot: random32() },
    ]) {
      loadStoredCommunities.mockResolvedValue([held]);
      readListSlotsForWrite.mockResolvedValue({
        slots: [slot(KIND_COMMUNITY_LIST_LEGACY, "", [CID_HEX])],
        unreadable: 0,
      });
      await expect(leaveCommunity(CID_HEX, pubkey, signer)).rejects.toThrow(
        /owner|control key/,
      );
    }
    expect(publishEvent).not.toHaveBeenCalled();
    expect(publishWrap).not.toHaveBeenCalled();
  });

  it("dates the tombstone past the entry's added_at, whatever this clock says", async () => {
    const future = Date.now() + 3_600_000;
    const s = slot(KIND_COMMUNITY_LIST_LEGACY, "", [CID_HEX]);
    s.list.entries[0].added_at = future;
    readListSlotsForWrite.mockResolvedValue({ slots: [s], unreadable: 0 });
    await leaveCommunity(CID_HEX, pubkey, signer);
    expect(published(0).list.tombstones[0].removed_at).toBe(future + 1);
  });

  it("rewrites only documents holding the membership", async () => {
    readListSlotsForWrite.mockResolvedValue({
      slots: [
        slot(KIND_COMMUNITY_LIST, "0", [CID_HEX], { frags: 1 }),
        slot(KIND_COMMUNITY_LIST_LEGACY, "", [OTHER]),
      ],
      unreadable: 0,
    });
    const outcome = await leaveCommunity(CID_HEX, pubkey, signer);
    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
  });

  it("does not exempt a write that grows: a tombstone-only page over the ceiling is not sent", async () => {
    // §8 exempts only "a write that strictly shrinks a fragment".
    const big = slot(KIND_COMMUNITY_LIST, "0", [OTHER], {
      frags: 1,
      padding: "x".repeat(70_000),
    });
    readListSlotsForWrite.mockResolvedValue({ slots: [big], unreadable: 0 });
    await expect(leaveCommunity(CID_HEX, pubkey, signer)).rejects.toThrow(
      /You have not left/,
    );
    expect(publishWrap).not.toHaveBeenCalled();
  });

  it("leaves even from a fragment over the ceiling: a shrinking write is exempt", async () => {
    // "a member already over it must still be able to leave"
    const big = slot(KIND_COMMUNITY_LIST, "0", [CID_HEX], {
      frags: 1,
      padding: "x".repeat(70_000),
    });
    readListSlotsForWrite.mockResolvedValue({ slots: [big], unreadable: 0 });
    const outcome = await leaveCommunity(CID_HEX, pubkey, signer);
    expect(outcome.listKinds).toEqual([KIND_COMMUNITY_LIST]);
  });
});
