import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import { nip44 } from "nostr-tools";

import {
  bytesToHex,
  communityIdOf,
  hex32,
  random32,
} from "@/lib/concord/derive";
import {
  KIND_COMMUNITY_LIST,
  KIND_COMMUNITY_LIST_LEGACY,
} from "@/lib/concord/kinds";
import type {
  CommunityList,
  CommunityListEntry,
  JoinMaterial,
} from "@/lib/concord/community-list";
import type { NostrEvent } from "@/types/nostr";

// The vault must be readable with no network and no relay selection at all.
const requestEvents = vi.hoisted(() => vi.fn());
const requestEventsWithOutcome = vi.hoisted(() => vi.fn());
vi.mock("@/lib/relay-subscription", () => ({
  requestEvents,
  requestEventsWithOutcome,
}));
vi.mock("@/services/relay-selection", () => ({
  selectRelaysForFilter: vi.fn(async () => ({
    relays: ["wss://outbox.example"],
    reasoning: [],
    isOptimized: true,
  })),
}));
vi.mock("@/services/event-store", () => ({ default: {} }));

/** The things the logout wipe does in MEMORY, which Dexie cannot show. */
const invalidateChannelDirectory = vi.hoisted(() => vi.fn());
vi.mock("@/services/concord-channel-directory", () => ({
  invalidateChannelDirectory,
}));
const resetNotifPrefsMemory = vi.hoisted(() => vi.fn());
vi.mock("@/services/concord-notif-prefs", () => ({ resetNotifPrefsMemory }));
const resetAnnouncedMemory = vi.hoisted(() => vi.fn());
vi.mock("@/lib/concord/notify", () => ({ resetAnnouncedMemory }));

const {
  _resetDecryptMemoForTests,
  clearCommunities,
  confirmNoListFragments,
  loadStoredCommunities,
  readJoinedAtMs,
  syncCommunities,
} = await import("./concord-communities");
const { markChannelRead } = await import("./concord-reads");
const { wipeConcordTables } = await import("./logout-concord-wipe");
const { default: db } = await import("./db");
const { draftKey, draftsReady, readDraft, writeDraft } =
  await import("./chat-drafts");
const { CHAT_PREFS_STORAGE_KEY, concordPrefsManager, loadPrefs } =
  await import("./concord-prefs");

const sk = generateSecretKey();
const pubkey = getPublicKey(sk);
const selfKey = nip44.getConversationKey(sk, pubkey);
/** The real signer capability, exactly as an account exposes it. */
const signer = {
  nip44: {
    decrypt: async (_pk: string, ct: string) => nip44.decrypt(ct, selfKey),
  },
};

function joinMaterial(name: string): JoinMaterial & { community_id: string } {
  const owner = bytesToHex(random32());
  const salt = random32();
  return {
    community_id: bytesToHex(communityIdOf(hex32(owner), salt)),
    owner,
    owner_salt: bytesToHex(salt),
    community_root: bytesToHex(random32()),
    root_epoch: 0,
    channels: [],
    relays: ["wss://community.example"],
    name,
  };
}

function entry(
  jm: JoinMaterial & { community_id: string },
  addedAt = 1000,
): CommunityListEntry {
  return {
    community_id: jm.community_id,
    seed: jm,
    current: jm,
    added_at: addedAt,
  };
}

/** A genuine list event: the list JSON, NIP-44 self-encrypted, signed. */
function listEvent(
  list: CommunityList,
  createdAt = 1_700_000_000,
  opts: { kind?: number; d?: string } = {},
): NostrEvent {
  return finalizeEvent(
    {
      kind: opts.kind ?? KIND_COMMUNITY_LIST,
      content: nip44.encrypt(JSON.stringify(list), selfKey),
      tags: opts.d === undefined ? [] : [["d", opts.d]],
      created_at: createdAt,
    },
    sk,
  ) as NostrEvent;
}

/** One fragment of a §8 List: kind 33302 at `d` = the index in decimal. */
const fragment = (
  index: number,
  list: CommunityList,
  createdAt = 1_700_000_000,
) => listEvent(list, createdAt, { d: String(index) });

/** The retired single-event List armada still writes today. */
const legacyListEvent = (list: CommunityList, createdAt = 1_700_000_000) =>
  listEvent(list, createdAt, { kind: KIND_COMMUNITY_LIST_LEGACY });

/** Re-spell every named 32-byte value as unpadded base64url, as §8 fixes it. */
function asBase64url(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asBase64url);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const named = NAMED_32.has(k) && typeof v === "string";
      out[k] = named ? hexToB64url(v as string) : asBase64url(v);
    }
    return out;
  }
  return value;
}

const NAMED_32 = new Set([
  "community_id",
  "owner",
  "owner_salt",
  "community_root",
  "control_pk",
  "id",
  "key",
]);

function hexToB64url(hex: string): string {
  let bin = "";
  for (let i = 0; i < hex.length; i += 2) {
    bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

beforeEach(async () => {
  await db.concordCommunities.clear();
  await db.concordKv.clear();
  _resetDecryptMemoForTests();
  requestEvents.mockReset();
});

describe("readJoinedAtMs", () => {
  it("reads the list entry's added_at", async () => {
    const alpha = joinMaterial("Alpha");
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(alpha, 4242)], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);
    expect(await readJoinedAtMs(pubkey, alpha.community_id)).toBe(4242);
  });

  it("is UNDEFINED, never 0, when it cannot be established", async () => {
    // A join time of 0 makes every rotation in history postdate the join, which
    // turns off the single guard stopping a stale-invite joiner being ejected
    // from channels. "We do not know" must be distinguishable from "epoch 0",
    // so the watcher can decline to act at all — the way armada does.
    const alpha = joinMaterial("Alpha");
    const broken = entry(alpha);
    delete (broken as { added_at?: number }).added_at;
    requestEvents.mockResolvedValue([
      listEvent({ entries: [broken], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);
    expect(await readJoinedAtMs(pubkey, alpha.community_id)).toBeUndefined();

    // …and for a community with no row at all.
    expect(await readJoinedAtMs(pubkey, "ff".repeat(32))).toBeUndefined();
  });
});

describe("syncCommunities", () => {
  it("decrypts the list and mirrors the live memberships", async () => {
    const alpha = joinMaterial("Alpha");
    const beta = joinMaterial("Beta");
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(alpha), entry(beta)], tombstones: [] }),
    ]);

    const result = await syncCommunities(pubkey, signer);
    expect(result.status).toBe("ok");
    expect(result.communities.map((c) => c.name)).toEqual(["Alpha", "Beta"]);
    // And they survive without a signer or a relay — the point of mirroring.
    expect((await loadStoredCommunities(pubkey)).map((c) => c.name)).toEqual([
      "Alpha",
      "Beta",
    ]);
  });

  it("drops a tombstoned membership from the mirror", async () => {
    const alpha = joinMaterial("Alpha");
    const gone = joinMaterial("Gone");
    requestEvents.mockResolvedValue([
      listEvent({
        entries: [entry(alpha), entry(gone)],
        tombstones: [{ community_id: gone.community_id, removed_at: 5000 }],
      }),
    ]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities.map((c) => c.name)).toEqual(["Alpha"]);
  });

  it("removes a community the user has since left", async () => {
    // The replace is a delete-then-put in one transaction; without the delete
    // a left community would linger in the vault forever.
    const alpha = joinMaterial("Alpha");
    const beta = joinMaterial("Beta");
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(alpha), entry(beta)], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);

    requestEvents.mockResolvedValue([
      listEvent(
        {
          entries: [entry(alpha), entry(beta)],
          tombstones: [{ community_id: beta.community_id, removed_at: 9000 }],
        },
        1_700_000_100,
      ),
    ]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities.map((c) => c.name)).toEqual(["Alpha"]);
  });

  it("takes the newest event when a relay serves two copies", async () => {
    const old = joinMaterial("Old");
    const fresh = joinMaterial("Fresh");
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(old)], tombstones: [] }, 1_700_000_000),
      listEvent({ entries: [entry(fresh)], tombstones: [] }, 1_700_000_500),
    ]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities.map((c) => c.name)).toEqual(["Fresh"]);
  });

  it("memoizes the decrypt of a given list event", async () => {
    // Independently of the mirror floor below: a remote signer round-trip on a
    // few KB of NIP-44 is the one cost worth never paying twice.
    const decrypt = vi.fn(signer.nip44.decrypt);
    const event = listEvent({
      entries: [entry(joinMaterial("Alpha"))],
      tombstones: [],
    });
    requestEvents.mockResolvedValue([event]);
    await syncCommunities(pubkey, { nip44: { decrypt } });
    await db.concordKv.clear(); // drop the floor, so only the memo can save us
    await syncCommunities(pubkey, { nip44: { decrypt } });
    expect(decrypt).toHaveBeenCalledTimes(1);
  });

  it("NEVER clears the vault when the list will not decrypt", async () => {
    // The community_root and channel keys live in that document: a wrongful
    // empty looks exactly like leaving every community at once.
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(joinMaterial("Alpha"))], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);

    requestEvents.mockResolvedValue([
      {
        ...listEvent({ entries: [], tombstones: [] }, 1_700_000_900),
        content: "garbage",
      },
    ]);
    const result = await syncCommunities(pubkey, signer);
    // The slot that would not decrypt keeps the copy already held, so the union
    // still names Alpha — and the status stays "ok" precisely because there IS
    // a readable list: reporting the failure would blank a working view.
    expect(result.status).toBe("ok");
    expect(result.communities.map((c) => c.name)).toEqual(["Alpha"]);
  });

  it("unions the fragments of a §8 List", async () => {
    const alpha = joinMaterial("Alpha");
    const beta = joinMaterial("Beta");
    requestEvents.mockResolvedValue([
      fragment(0, { frags: 2, entries: [entry(alpha)], tombstones: [] }),
      fragment(1, { frags: 2, entries: [entry(beta)], tombstones: [] }),
    ]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities.map((c) => c.name)).toEqual(["Alpha", "Beta"]);
  });

  it("keeps a fragment no relay answered for this time", async () => {
    // The whole reason each fragment is mirrored with its document: a short
    // read is news not yet heard, never a subtraction.
    const alpha = joinMaterial("Alpha");
    const beta = joinMaterial("Beta");
    requestEvents.mockResolvedValue([
      fragment(0, { frags: 2, entries: [entry(alpha)], tombstones: [] }),
      fragment(1, { frags: 2, entries: [entry(beta)], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);

    requestEvents.mockResolvedValue([
      fragment(
        0,
        { frags: 2, entries: [entry(alpha)], tombstones: [] },
        1_700_000_500,
      ),
    ]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities.map((c) => c.name)).toEqual(["Alpha", "Beta"]);
  });

  it("ignores a fragment past the declared count", async () => {
    // A repack that lowered `frags` leaves its dropped fragments dormant, not
    // inert: unioning one would resurrect the memberships it moved away.
    const alpha = joinMaterial("Alpha");
    const dormant = joinMaterial("Dormant");
    requestEvents.mockResolvedValue([
      fragment(
        0,
        { frags: 1, entries: [entry(alpha)], tombstones: [] },
        1_700_000_900,
      ),
      fragment(1, { frags: 2, entries: [entry(dormant)], tombstones: [] }),
    ]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities.map((c) => c.name)).toEqual(["Alpha"]);
  });

  it("reads the retired single-event List beside the fragmented one", async () => {
    // Armada writes 13302 today; the day it migrates, a client reading only one
    // generation empties every vault with no error anywhere.
    const legacy = joinMaterial("Legacy");
    const current = joinMaterial("Current");
    requestEvents.mockResolvedValue([
      legacyListEvent({ entries: [entry(legacy)], tombstones: [] }),
      fragment(0, { frags: 1, entries: [entry(current)], tombstones: [] }),
    ]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities.map((c) => c.name)).toEqual(["Current", "Legacy"]);
  });

  it("cannot resurrect a membership the other generation tombstoned", async () => {
    const left = joinMaterial("Left");
    requestEvents.mockResolvedValue([
      legacyListEvent({ entries: [entry(left, 1000)], tombstones: [] }),
      fragment(0, {
        frags: 1,
        entries: [],
        tombstones: [{ community_id: left.community_id, removed_at: 9000 }],
      }),
    ]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities).toEqual([]);
  });

  it("reads a List spelled in unpadded base64url", async () => {
    // CORD-02 §8 fixes every named 32-byte value as 43 characters of unpadded
    // base64url; earlier revisions (and armada today) write hex. The lengths
    // differ, so both spellings are readable without ambiguity.
    const alpha = joinMaterial("Alpha");
    const list = asBase64url({
      frags: 1,
      entries: [entry(alpha)],
      tombstones: [],
    }) as CommunityList;
    requestEvents.mockResolvedValue([fragment(0, list)]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities.map((c) => c.name)).toEqual(["Alpha"]);
    // …and the vault holds it in grimoire's own canonical spelling, so every
    // derivation and Dexie key downstream is untouched by the change.
    expect(communities[0].idHex).toBe(alpha.community_id);
  });

  it("ignores a kind-33302 event that is not a List fragment", async () => {
    // Kind 33302 is not grimoire's to police — a real account already carries
    // one whose `d` is an opaque id, encrypted to nobody here. Treating it as a
    // fragment makes its failed decrypt a hole in the List, which withholds the
    // whole mirror write and freezes the member's communities.
    const alpha = joinMaterial("Alpha");
    requestEvents.mockResolvedValue([
      fragment(0, { frags: 1, entries: [entry(alpha)], tombstones: [] }),
      {
        ...listEvent({ entries: [], tombstones: [] }, 1_700_000_500, {
          d: "19cc76d8390951975",
        }),
        content: "not encrypted to this key",
      },
    ]);
    const result = await syncCommunities(pubkey, signer);
    expect(result.status).toBe("ok");
    expect(result.communities.map((c) => c.name)).toEqual(["Alpha"]);
  });

  it("withholds the whole write when one fragment will not decrypt", async () => {
    // The mirror is replaced wholesale, so a union with a hole in it DELETES
    // the memberships that slot carries. One flaky signer round-trip — routine
    // with a bunker, and there is one call per fragment — must not cost keys.
    const alpha = joinMaterial("Alpha");
    const beta = joinMaterial("Beta");
    requestEvents.mockResolvedValue([
      fragment(0, { frags: 2, entries: [entry(alpha)], tombstones: [] }),
      {
        ...fragment(1, { frags: 2, entries: [entry(beta)], tombstones: [] }),
        content: "garbage",
      },
    ]);
    const result = await syncCommunities(pubkey, signer);
    expect(result.status).toBe("decrypt-failed");
    expect(result.communities).toEqual([]);
    expect(await db.concordCommunities.count()).toBe(0);
  });

  it("honours the pre-slot floor on the first sync after upgrading", async () => {
    // An account upgraded from the single-event List has rows and an old floor
    // but no slots. Without reading that floor, a lagging relay's genuine older
    // list is accepted and mirrored, deleting every membership joined since.
    const alpha = joinMaterial("Alpha");
    const beta = joinMaterial("Beta");
    const current = legacyListEvent(
      { entries: [entry(alpha), entry(beta)], tombstones: [] },
      1_700_000_900,
    );
    requestEvents.mockResolvedValue([current]);
    await syncCommunities(pubkey, signer);

    // Re-stage the account as one that upgraded: rows mirrored, the OLD floor
    // recorded, and no slot rows at all.
    await db.concordKv.clear();
    await db.concordKv.put({
      key: `concordListState:${pubkey}`,
      value: { eventId: current.id, createdAt: current.created_at },
    });
    _resetDecryptMemoForTests();

    requestEvents.mockResolvedValue([
      legacyListEvent(
        { entries: [entry(alpha)], tombstones: [] },
        1_700_000_100,
      ),
    ]);
    const { communities } = await syncCommunities(pubkey, signer);
    expect(communities.map((c) => c.name)).toEqual(["Alpha", "Beta"]);
  });

  it("reports decrypt-failed only when nothing readable is left", async () => {
    requestEvents.mockResolvedValue([
      {
        ...listEvent({ entries: [], tombstones: [] }),
        content: "garbage",
      },
    ]);
    const result = await syncCommunities(pubkey, signer);
    expect(result.status).toBe("decrypt-failed");
    expect(result.communities).toEqual([]);
  });

  it("retries a transient decrypt failure rather than memoizing it", async () => {
    const event = listEvent({
      entries: [entry(joinMaterial("Alpha"))],
      tombstones: [],
    });
    requestEvents.mockResolvedValue([event]);
    const decrypt = vi
      .fn()
      .mockRejectedValueOnce(new Error("signer asleep"))
      .mockImplementation(signer.nip44.decrypt);

    expect((await syncCommunities(pubkey, { nip44: { decrypt } })).status).toBe(
      "decrypt-failed",
    );
    expect((await syncCommunities(pubkey, { nip44: { decrypt } })).status).toBe(
      "ok",
    );
  });

  it("returns the stored vault untouched with no NIP-44 signer", async () => {
    // A read-only account, or a remote signer still connecting: the
    // communities must not blank while it wakes up.
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(joinMaterial("Alpha"))], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);

    const result = await syncCommunities(pubkey, {});
    expect(result.status).toBe("no-decryptor");
    expect(result.communities.map((c) => c.name)).toEqual(["Alpha"]);
    expect(requestEvents).toHaveBeenCalledTimes(1); // no pointless fetch
  });

  it("keeps the vault when no relay serves a list", async () => {
    // Silence is not proof of absence — the relays may simply not carry it.
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(joinMaterial("Alpha"))], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);

    requestEvents.mockResolvedValue([]);
    const result = await syncCommunities(pubkey, signer);
    expect(result.status).toBe("ok");
    expect(result.communities.map((c) => c.name)).toEqual(["Alpha"]);
  });

  it("refuses an OLDER list served by a lagging relay", async () => {
    // Armada gets this from its merge ("a transient short relay read can't
    // drop rooms"). With no merge, monotonicity is the substitute: a relay
    // behind on a replaceable serves a genuine, decryptable, older 13302, and
    // taking it deletes the rows — keys and all — for everything joined since.
    const alpha = joinMaterial("Alpha");
    const beta = joinMaterial("Beta");
    requestEvents.mockResolvedValue([
      listEvent(
        { entries: [entry(alpha), entry(beta)], tombstones: [] },
        1_700_000_500,
      ),
    ]);
    await syncCommunities(pubkey, signer);

    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(alpha)], tombstones: [] }, 1_700_000_100),
    ]);
    const result = await syncCommunities(pubkey, signer);
    expect(result.status).toBe("ok");
    expect(result.communities.map((c) => c.name)).toEqual(["Alpha", "Beta"]);
  });

  it("does not re-decrypt the list event already mirrored", async () => {
    const event = listEvent({
      entries: [entry(joinMaterial("Alpha"))],
      tombstones: [],
    });
    requestEvents.mockResolvedValue([event]);
    const decrypt = vi.fn(signer.nip44.decrypt);
    await syncCommunities(pubkey, { nip44: { decrypt } });
    _resetDecryptMemoForTests(); // even with a cold memo
    await syncCommunities(pubkey, { nip44: { decrypt } });
    expect(decrypt).toHaveBeenCalledTimes(1);
  });

  it("holds the floor for a viewer whose list is legitimately empty", async () => {
    // The floor lives beside the rows, not on them, so an empty vault still
    // refuses a rollback to an older document.
    requestEvents.mockResolvedValue([
      listEvent({ entries: [], tombstones: [] }, 1_700_000_500),
    ]);
    await syncCommunities(pubkey, signer);

    requestEvents.mockResolvedValue([
      listEvent(
        { entries: [entry(joinMaterial("Ghost"))], tombstones: [] },
        1_700_000_100,
      ),
    ]);
    expect((await syncCommunities(pubkey, signer)).communities).toEqual([]);
  });

  it("keeps one account's vault out of another's", async () => {
    // The rows carry decrypted community_roots, so they are keyed by viewer.
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(joinMaterial("Alpha"))], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);

    const other = getPublicKey(generateSecretKey());
    expect(await loadStoredCommunities(other)).toEqual([]);
    await clearCommunities(other);
    expect(await loadStoredCommunities(pubkey)).toHaveLength(1);
    await clearCommunities(pubkey);
    expect(await loadStoredCommunities(pubkey)).toEqual([]);
    // And the floor goes with the rows, so a re-login re-mirrors from scratch.
    expect(
      await db.concordKv.get(`concordListState:${pubkey}`),
    ).toBeUndefined();
  });

  it("wipes the keys with the static table wipe alone (logout, chunk not loaded)", async () => {
    // The user menu runs `wipeConcordTables` statically and loads the stack
    // lazily for the in-memory half. If that chunk cannot load, the tables
    // must still be gone.
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(joinMaterial("Alpha"))], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);
    expect(await loadStoredCommunities(pubkey)).toHaveLength(1);
    await db.concordAdoptions.put({
      pubkey,
      idHex: "cc".repeat(32),
    } as never);
    await db.concordOutbox.put({ id: "x", pubkey } as never);

    await wipeConcordTables(pubkey);

    expect(
      await db.concordCommunities.where("pubkey").equals(pubkey).count(),
    ).toBe(0);
    expect(
      await db.concordAdoptions.where("pubkey").equals(pubkey).count(),
    ).toBe(0);
    expect(await db.concordOutbox.where("pubkey").equals(pubkey).count()).toBe(
      0,
    );
    expect(await db.concordKv.count()).toBe(0);
  });

  it("takes the decrypted messages, not just the keys", async () => {
    // The comment on the rumor store said "Wiped on logout" for the whole port
    // and nothing did it: `clearCommunityRumors` had no caller outside its own
    // test. Clearing the keys alone protects nothing — these rows are ALREADY
    // plaintext, so nothing has to be decrypted a second time to read them.
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(joinMaterial("Alpha"))], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);

    await db.concordRumors.put({
      id: "aa".repeat(32),
      communityId: "cc".repeat(32),
      kind: 9,
      pubkey,
      created_at: 1,
      ms: 1000,
      content: "the plaintext of a private message",
      tags: [],
      sig: "",
      channel: "dd".repeat(32),
    } as never);
    await db.concordKv.put({ key: "wire-cursor:whatever", value: 1 });
    // Read state names the channels this person was reading and when they last
    // looked — the same class of thing, and account-scoped, so it goes too.
    await markChannelRead(pubkey, "cc".repeat(32), "dd".repeat(32), 1_700_000);

    await clearCommunities(pubkey);

    expect(await db.concordRumors.count()).toBe(0);
    expect(await db.concordKv.count()).toBe(0);
    expect(await db.chatReads.count()).toBe(0);
  });

  it("takes what was never sent as well as what was read", async () => {
    // A queued send and a half-typed draft are prose this account WROTE and no
    // relay has even seen. Both are account-scoped, so both go — and only this
    // account's: signing out must not wipe another account's composer.
    const other = getPublicKey(generateSecretKey());
    await db.concordOutbox.bulkPut([
      {
        id: "mine",
        pubkey,
        communityId: "cc".repeat(32),
        channel: "dd".repeat(32),
        kind: 9,
        content: "never sent",
        createdAt: 1,
        status: "failed",
        attempts: 1,
      },
      {
        id: "theirs",
        pubkey: other,
        communityId: "cc".repeat(32),
        channel: "dd".repeat(32),
        kind: 9,
        content: "someone else's",
        createdAt: 1,
        status: "failed",
        attempts: 1,
      },
    ]);
    await db.chatDrafts.bulkPut([
      {
        key: `${pubkey}:concord:cc:dd`,
        content: { half: "typed" },
        updatedAt: 1,
      },
      {
        key: `${other}:concord:cc:dd`,
        content: { half: "typed" },
        updatedAt: 1,
      },
    ]);

    await clearCommunities(pubkey);

    expect((await db.concordOutbox.toArray()).map((r) => r.id)).toEqual([
      "theirs",
    ]);
    expect((await db.chatDrafts.toArray()).map((r) => r.key)).toEqual([
      `${other}:concord:cc:dd`,
    ]);
  });

  it("forgets the in-memory channel directory, names and all", async () => {
    // It holds decrypted community and channel names, so it must not outlive
    // the fold it read them from — a memo left populated is the running tab's
    // copy of what was just erased from disk.
    invalidateChannelDirectory.mockClear();
    await clearCommunities(pubkey);
    expect(invalidateChannelDirectory).toHaveBeenCalled();
  });

  it("forgets the notification levels the emptied kv table held", async () => {
    // The rows go with `db.concordKv.clear()` above; the memo in front of them
    // has to go too, or this tab keeps muting channels for the next account.
    resetNotifPrefsMemory.mockClear();
    await clearCommunities(pubkey);
    expect(resetNotifPrefsMemory).toHaveBeenCalled();
  });

  it("forgets the drafts it was holding in memory to answer renders", async () => {
    // The rows go with the wipe above; the cache in front of them answers the
    // composer synchronously, so leaving it populated hands one account's
    // half-typed messages to whoever signs in next.
    const key = draftKey(pubkey, "concord", "cc:dd");
    await draftsReady();
    writeDraft(key, { type: "doc" });
    expect(readDraft(key)).toBeDefined();

    await clearCommunities(pubkey);
    expect(readDraft(key)).toBeUndefined();
  });

  it("forgets how this device had the sidebar arranged", async () => {
    // Pins and folded categories live in localStorage rather than `concordKv`,
    // so the table wipe cannot reach them — and they name the communities and channels this account cared
    // enough about to arrange, which is the same disclosure the levels go for.
    concordPrefsManager.togglePin("cc".repeat(32), "dd".repeat(32));
    concordPrefsManager.toggleCategoryCollapsed("cc".repeat(32), "voice");
    expect(localStorage.getItem(CHAT_PREFS_STORAGE_KEY)).not.toBeNull();

    await clearCommunities(pubkey);

    expect(localStorage.getItem(CHAT_PREFS_STORAGE_KEY)).toBeNull();
    // And the tab it was still painting from, not only the stored copy.
    expect(concordPrefsManager.value.pinnedChannels).toEqual([]);
    expect(loadPrefs().collapsedCategories).toEqual({});
  });

  it("forgets which messages this tab has already announced", async () => {
    // Rumor ids belonging to the account that just left. Bounded and opaque,
    // so nothing leaks — but the memo block is where the account's traces go,
    // and a memo nobody reset is the one that gets missed next time.
    resetAnnouncedMemory.mockClear();
    await clearCommunities(pubkey);
    expect(resetAnnouncedMemory).toHaveBeenCalled();
  });

  it("drops a stored row whose owner commitment no longer verifies", async () => {
    const jm = joinMaterial("Alpha");
    requestEvents.mockResolvedValue([
      listEvent({ entries: [entry(jm)], tombstones: [] }),
    ]);
    await syncCommunities(pubkey, signer);

    const row = (
      await db.concordCommunities.where("pubkey").equals(pubkey).toArray()
    )[0];
    const tampered = row.entry as CommunityListEntry;
    tampered.current = { ...tampered.current, owner: bytesToHex(random32()) };
    await db.concordCommunities.put({ ...row, entry: tampered });

    expect(await loadStoredCommunities(pubkey)).toEqual([]);
  });
});

describe("confirmNoListFragments (CORD-02 §8: absence is never a fact)", () => {
  const pk = "aa".repeat(32);
  it("is false when a relay did not finish, even with nothing found", async () => {
    requestEventsWithOutcome.mockResolvedValue({
      events: [],
      relays: { "wss://a": "eose", "wss://b": "timeout" },
    });
    expect(await confirmNoListFragments(pk)).toBe(false);
  });
  it("is true only when every relay finished and none holds a fragment", async () => {
    requestEventsWithOutcome.mockResolvedValue({
      events: [],
      relays: { "wss://a": "eose" },
    });
    expect(await confirmNoListFragments(pk)).toBe(true);
  });
  it("is false when a fragment exists", async () => {
    requestEventsWithOutcome.mockResolvedValue({
      events: [{ kind: 33302 }],
      relays: { "wss://a": "eose" },
    });
    expect(await confirmNoListFragments(pk)).toBe(false);
  });
});

describe("seed-only channel keys get a persisted read cutoff (CORD-02 §8)", () => {
  it("stamps the first time this device saw the key, and keeps it", async () => {
    const jm = joinMaterial("Seeded");
    const ch = "ab".repeat(32);
    const current = {
      ...jm,
      root_epoch: 1,
      channels: [{ id: ch, key: "6".repeat(64), epoch: 2, name: "s" }],
    };
    const seed = {
      ...jm,
      root_epoch: 0,
      channels: [{ id: ch, key: "5".repeat(64), epoch: 1, name: "s" }],
    };
    await db.concordCommunities.put({
      pubkey,
      idHex: jm.community_id,
      entry: { community_id: jm.community_id, seed, current, added_at: 1 },
    } as never);
    const first = await loadStoredCommunities(pubkey);
    const cutoff = first.find((c) => c.idHex === jm.community_id)!
      .privateChannels[0].priors![0].retiredAt;
    expect(typeof cutoff).toBe("number");
    vi.setSystemTime(Date.now() + 3_600_000);
    const again = await loadStoredCommunities(pubkey);
    vi.useRealTimers();
    expect(
      again.find((c) => c.idHex === jm.community_id)!.privateChannels[0]
        .priors![0].retiredAt,
    ).toBe(cutoff);
  });
});
