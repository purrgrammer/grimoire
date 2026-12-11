import { beforeEach, describe, expect, it } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools";

import { bytesToHex, random32 } from "@/lib/concord/derive";
import {
  KIND_CONTROL,
  KIND_JOIN_LEAVE,
  KIND_MESSAGE,
  KIND_SEAL_ENCRYPTED,
  KIND_SEAL_PLAINTEXT,
} from "@/lib/concord/kinds";
import type { OpenedEvent, OpenedWireEvent } from "@/lib/concord/stream";
import db from "@/services/db";

import {
  clearCommunityRumors,
  noteControlSnapshot,
  observedAuthors,
  pruneControlSnapshots,
  queryChannelRumors,
  queryPlane,
  readControlSnapshot,
  readFoldedControl,
  writeFoldedControl,
  writeChatRumors,
  writeOpened,
} from "./concord-rumor-store";

const COMMUNITY = bytesToHex(random32());
const OTHER = bytesToHex(random32());
const author = generateSecretKey();

let counter = 0;

/** A wire-opened event: everything the plane fences actually inspect. */
function opened(over: Partial<OpenedWireEvent> = {}): OpenedWireEvent {
  counter++;
  const seal = finalizeEvent(
    { kind: KIND_SEAL_PLAINTEXT, content: "{}", tags: [], created_at: 1 },
    author,
  ) as NostrEvent;
  return {
    rumorId: counter.toString(16).padStart(64, "0"),
    author: getPublicKey(author),
    kind: KIND_CONTROL,
    content: "{}",
    tags: [],
    createdAt: 1_700_000_000,
    ms: 1_700_000_000_000,
    wrapId: `w${counter}`.padStart(64, "0"),
    streamPk: "aa".repeat(32),
    sealKind: KIND_SEAL_PLAINTEXT,
    seal,
    ...over,
  };
}

beforeEach(async () => {
  await db.concordRumors.clear();
  await db.concordSnapshots.clear();
});

describe("the plane boundary — writeOpened", () => {
  it("stores a well-formed control edition", async () => {
    expect((await writeOpened(COMMUNITY, [opened()], "control")).ok).toBe(true);
    expect(await queryPlane(COMMUNITY, "control")).toHaveLength(1);
  });

  it("refuses a rumor whose kind belongs to another plane", async () => {
    // A holder of the CONTROL stream key wrapping a guestbook kind. Planes are
    // read back by kind, so without this the guestbook read serves it.
    await writeOpened(
      COMMUNITY,
      [opened({ kind: KIND_JOIN_LEAVE, sealKind: KIND_SEAL_PLAINTEXT })],
      "control",
    );
    expect(await queryPlane(COMMUNITY, "control")).toEqual([]);
    expect(await queryPlane(COMMUNITY, "guestbook")).toEqual([]);
  });

  it("refuses a control edition under the WRONG seal form", async () => {
    // CORD-02 §5 fixes 3308 as plaintext-sealed because a compaction re-wraps
    // it verbatim. An encrypted one could never survive that — it would mint
    // state that vanishes for the next joiner.
    await writeOpened(
      COMMUNITY,
      [opened({ sealKind: KIND_SEAL_ENCRYPTED })],
      "control",
    );
    expect(await queryPlane(COMMUNITY, "control")).toEqual([]);
  });

  it("refuses a plane rumor carrying a `channel` tag", async () => {
    // Half the fence: a channel tag would index it under a chat timeline —
    // possibly a private channel, possibly in another community.
    await writeOpened(
      COMMUNITY,
      [opened({ tags: [["channel", "bb".repeat(32)]] })],
      "control",
    );
    expect(await queryPlane(COMMUNITY, "control")).toEqual([]);
  });

  it("keeps the good rows when one in the batch is refused", async () => {
    await writeOpened(
      COMMUNITY,
      [opened(), opened({ kind: KIND_MESSAGE })],
      "control",
    );
    expect(await queryPlane(COMMUNITY, "control")).toHaveLength(1);
  });
});

describe("the plane boundary — writeChatRumors", () => {
  it("stores a chat message with its channel binding", async () => {
    const chat: OpenedEvent & { channel: string } = {
      ...opened({ kind: KIND_MESSAGE }),
      channel: "CC".repeat(32),
    };
    expect((await writeChatRumors(COMMUNITY, [chat])).ok).toBe(true);
    const rows = await db.concordRumors
      .where("communityId")
      .equals(COMMUNITY)
      .toArray();
    // Normalized: CORD-01 has hex lowercase, and a query on the other spelling
    // must not miss the row.
    expect(rows[0].channel).toBe("cc".repeat(32));
  });

  it("refuses an ALREADY-EXPIRED rumor at ingest (CORD-08 §3)", async () => {
    // Storing one only hands the read filter something to hide and a local
    // sweep something to delete — and meanwhile it sits in Dexie as plaintext
    // at rest, which is exactly what the sender asked would not happen.
    const expired: OpenedEvent & { channel: string } = {
      ...opened({
        kind: KIND_MESSAGE,
        tags: [["expiration", "1000"]],
        createdAt: 500,
        ms: 500_000,
      }),
      channel: "cc".repeat(32),
    };
    const live: OpenedEvent & { channel: string } = {
      ...opened({
        kind: KIND_MESSAGE,
        tags: [["expiration", "9000"]],
        createdAt: 500,
        ms: 500_000,
      }),
      channel: "cc".repeat(32),
    };
    await writeChatRumors(COMMUNITY, [expired, live], 5000);
    const rows = await db.concordRumors
      .where("communityId")
      .equals(COMMUNITY)
      .toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(live.rumorId);
  });

  it("refuses a rumor dated more than an hour past the clock, and acks none of it (CORD-03 §3)", async () => {
    // "One dated more than an hour ahead isn't held, and stays on the relays
    // until its date nears": not stored, and its wrap not among the accepted
    // ids, so a parked copy stays parked and the next backfill re-reads it. One
    // dated within the hour IS stored — the fold holds it instead.
    const now = 1_700_000_000;
    const far: OpenedEvent & { channel: string; wrapId: string } = {
      ...opened({ kind: KIND_MESSAGE, createdAt: now + 3601 }),
      channel: "cc".repeat(32),
      wrapId: "f1".repeat(32),
    };
    const edge: OpenedEvent & { channel: string; wrapId: string } = {
      ...opened({ kind: KIND_MESSAGE, createdAt: now + 3600 }),
      channel: "cc".repeat(32),
      wrapId: "f2".repeat(32),
    };
    const held: OpenedEvent & { channel: string; wrapId: string } = {
      ...opened({ kind: KIND_MESSAGE, createdAt: now + 30 }),
      channel: "cc".repeat(32),
      wrapId: "f3".repeat(32),
    };
    const written = await writeChatRumors(COMMUNITY, [far, edge, held], now);
    expect(written.ok).toBe(true);
    expect(written.wrapIds.sort()).toEqual([edge.wrapId, held.wrapId].sort());
    const rows = await db.concordRumors
      .where("communityId")
      .equals(COMMUNITY)
      .toArray();
    expect(rows.map((r) => r.id).sort()).toEqual(
      [edge.rumorId, held.rumorId].sort(),
    );
  });

  it("refuses a chat rumor carrying a PLANE's kind", async () => {
    // The other half of the fence: a holder of any one channel's stream key
    // could otherwise wrap a kind-3308 rumor with a valid channel binding and
    // have the plane read serve it as a control edition. Nothing downstream
    // catches it — a stored rumor has no seal for the edition parser to check.
    const forged: OpenedEvent & { channel: string } = {
      ...opened({ kind: KIND_CONTROL }),
      channel: "cc".repeat(32),
    };
    await writeChatRumors(COMMUNITY, [forged]);
    expect(await queryPlane(COMMUNITY, "control")).toEqual([]);
  });
});

describe("queryChannelRumors — the paging bound", () => {
  const CHANNEL = "cc".repeat(32);

  /** One stored chat rumor at a given second. */
  async function chat(
    kind: number,
    createdAt: number,
    channel = CHANNEL,
  ): Promise<string> {
    const row: OpenedEvent & { channel: string } = {
      ...opened({ kind, createdAt, ms: createdAt * 1000 }),
      channel,
    };
    await writeChatRumors(COMMUNITY, [row]);
    return row.rumorId;
  }

  it("keeps a delete that is NEWER than the page it deletes into", async () => {
    // The whole point: a kind-5 arrives after the message it removes, so
    // bounding side events by `until` hides the tombstone behind the very page
    // that reveals its target — and deleted messages come back to life when
    // you scroll into history.
    const message = await chat(KIND_MESSAGE, 100);
    const del = await chat(5, 200);
    const ids = (
      await queryChannelRumors(COMMUNITY, CHANNEL, { limit: 50, until: 150 })
    ).map((r) => r.rumorId);
    expect(ids).toContain(message);
    expect(ids).toContain(del);
  });

  it("still drops a side event older than the window it would decorate", async () => {
    await chat(7, 10);
    const message = await chat(KIND_MESSAGE, 100);
    const ids = (
      await queryChannelRumors(COMMUNITY, CHANNEL, { limit: 1 })
    ).map((r) => r.rumorId);
    expect(ids).toEqual([message]);
  });

  it("includes a row sitting exactly ON the bound", async () => {
    const message = await chat(KIND_MESSAGE, 150);
    const ids = (
      await queryChannelRumors(COMMUNITY, CHANNEL, { limit: 50, until: 150 })
    ).map((r) => r.rumorId);
    expect(ids).toContain(message);
  });

  it("spends the page budget on ROWS ONLY, so a reaction flood cannot shrink it", async () => {
    for (let i = 0; i < 10; i++) await chat(KIND_MESSAGE, 100 + i);
    for (let i = 0; i < 100; i++) await chat(7, 100 + i);
    const got = await queryChannelRumors(COMMUNITY, CHANNEL, { limit: 5 });
    expect(got.filter((r) => r.kind === KIND_MESSAGE)).toHaveLength(5);
  });

  it("pages the newest rows first and never crosses into another channel", async () => {
    const OTHER_CHANNEL = "dd".repeat(32);
    await chat(KIND_MESSAGE, 500, OTHER_CHANNEL);
    const newest = await chat(KIND_MESSAGE, 300);
    await chat(KIND_MESSAGE, 200);
    await chat(KIND_MESSAGE, 100);
    const got = await queryChannelRumors(COMMUNITY, CHANNEL, { limit: 2 });
    expect(got).toHaveLength(2);
    expect(got[0].rumorId).toBe(newest);
    expect(got.every((r) => r.createdAt >= 200)).toBe(true);
  });

  it("admits a side event tied with the budget's last row, but not a row", async () => {
    // The walk stops one row PAST the page so a tie at the boundary is SEEN
    // rather than cut off mid-second — but `limit` is still a hard cap on rows,
    // so the tied message is dropped by the slice while the reaction it shares
    // a second with is kept, decorating what remains.
    await chat(KIND_MESSAGE, 100);
    await chat(KIND_MESSAGE, 100);
    await chat(7, 100);
    const got = await queryChannelRumors(COMMUNITY, CHANNEL, { limit: 1 });
    expect(got.filter((r) => r.kind === KIND_MESSAGE)).toHaveLength(1);
    expect(got.filter((r) => r.kind === 7)).toHaveLength(1);
  });

  it("pages past HELD messages, so they never hide the history below them (CORD-03 §3)", async () => {
    // Three messages dated ahead of the clock sit newest in the index. Counted
    // against a two-row page, the page would be all of them and the reader
    // would see nothing. They ride along — the fold needs them to know when to
    // re-run — but the budget is spent on rows the reader can see.
    const now = 1_700_000_000;
    const older = await chat(KIND_MESSAGE, now - 200);
    const newer = await chat(KIND_MESSAGE, now - 100);
    const heldIds = await Promise.all([
      chat(KIND_MESSAGE, now + 60),
      chat(KIND_MESSAGE, now + 120),
      chat(KIND_MESSAGE, now + 180),
    ]);
    const page = await queryChannelRumors(COMMUNITY, CHANNEL, {
      limit: 2,
      nowSecs: now,
    });
    const ids = page.map((r) => r.rumorId);
    expect(ids).toContain(older);
    expect(ids).toContain(newer);
    for (const id of heldIds) expect(ids).toContain(id);
    // A message within the hold window is an ordinary row.
    const soon = await chat(KIND_MESSAGE, now + 5);
    const next = await queryChannelRumors(COMMUNITY, CHANNEL, {
      limit: 2,
      nowSecs: now,
    });
    const shown = next
      .filter((r) => r.createdAt <= now + 5)
      .map((r) => r.rumorId);
    expect(shown.sort()).toEqual([newer, soon].sort());
  });

  it("serves nothing at all for a zero-row page", async () => {
    // Not a caller today, but the walk can only spend a budget it is given: at
    // limit 0 it scanned the whole channel and, with no oldest row to bound
    // them, handed back every side event in it.
    await chat(KIND_MESSAGE, 100);
    await chat(7, 200);
    expect(await queryChannelRumors(COMMUNITY, CHANNEL, { limit: 0 })).toEqual(
      [],
    );
  });
});

describe("community isolation", () => {
  it("never serves one community's plane into another's", async () => {
    await writeOpened(COMMUNITY, [opened()], "control");
    await writeOpened(OTHER, [opened()], "control");
    expect(await queryPlane(COMMUNITY, "control")).toHaveLength(1);
    expect(await queryPlane(OTHER, "control")).toHaveLength(1);

    await clearCommunityRumors(OTHER);
    expect(await queryPlane(COMMUNITY, "control")).toHaveLength(1);
    expect(await queryPlane(OTHER, "control")).toEqual([]);
  });
});

describe("control snapshot membership", () => {
  it("records which control address each edition arrived on", async () => {
    const pk = "11".repeat(32);
    await writeOpened(COMMUNITY, [opened({ streamPk: pk })], "control", {
      refounded: true,
    });
    const set = await readControlSnapshot(COMMUNITY, pk);
    expect(set?.size).toBe(1);
  });

  it("skips the bookkeeping for a community that never Refounded", async () => {
    // Nothing reads it there, and writing it grows an id list forever.
    const pk = "22".repeat(32);
    await writeOpened(COMMUNITY, [opened({ streamPk: pk })], "control", {
      refounded: false,
    });
    expect(await readControlSnapshot(COMMUNITY, pk)).toBeUndefined();
  });

  it("defaults to recording when the caller does not know", async () => {
    const pk = "33".repeat(32);
    await writeOpened(COMMUNITY, [opened({ streamPk: pk })], "control");
    expect(await readControlSnapshot(COMMUNITY, pk)).toBeDefined();
  });

  it("merges rather than replaces across sweeps", async () => {
    const pk = "44".repeat(32);
    await noteControlSnapshot(COMMUNITY, [{ streamPk: pk, rumorId: "a" }]);
    await noteControlSnapshot(COMMUNITY, [{ streamPk: pk, rumorId: "b" }]);
    expect([...(await readControlSnapshot(COMMUNITY, pk))!].sort()).toEqual([
      "a",
      "b",
    ]);
  });

  it("prunes the addresses whose keys are no longer held", async () => {
    await noteControlSnapshot(COMMUNITY, [
      { streamPk: "55".repeat(32), rumorId: "a" },
      { streamPk: "66".repeat(32), rumorId: "b" },
    ]);
    await pruneControlSnapshots(COMMUNITY, ["55".repeat(32)]);
    expect(await readControlSnapshot(COMMUNITY, "55".repeat(32))).toBeDefined();
    expect(
      await readControlSnapshot(COMMUNITY, "66".repeat(32)),
    ).toBeUndefined();
  });
});

describe("the materialized fold", () => {
  const emptyFold = () => ({
    roster: { roles: [], grants: [] },
    ownerHex: "aa".repeat(32),
    channels: new Map(),
    banned: new Set<string>(),
    bannedAt: new Map(),
    pins: new Map(),
    inviteLinks: new Map(),
    heads: new Map(),
    incomplete: [] as string[],
  });

  it("round-trips a fold this build wrote", async () => {
    await writeFoldedControl(COMMUNITY, 0n, emptyFold());
    expect(await readFoldedControl(COMMUNITY, 0n)).toBeDefined();
  });

  it("rejects one written before a field its readers dereference", async () => {
    // Dexie rehydrates behind an unchecked cast, so a snapshot from an older
    // build arrives TYPED as current and throws on first read. Rejecting costs
    // one re-fold from editions already on disk.
    const { inviteLinks: _dropped, ...older } = emptyFold();
    await db.concordKv.put({
      key: `concordFold:${COMMUNITY}@0`,
      value: older,
    });
    expect(await readFoldedControl(COMMUNITY, 0n)).toBeUndefined();
  });
});

describe("the materialized fold: Categories (CORD-03 §4)", () => {
  const v2Fold = (extra: Record<string, unknown>) => ({
    roster: { roles: [], grants: [] },
    ownerHex: "aa".repeat(32),
    channels: new Map(),
    banned: new Set<string>(),
    bannedAt: new Map(),
    pins: new Map(),
    inviteLinks: new Map(),
    heads: new Map(),
    incomplete: [] as string[],
    rolesV2: true as const,
    writers: new Map(),
    ...extra,
  });

  it("rejects a Roles v2 fold written before Categories were projected", async () => {
    // Its Channels carry `category`, so without its Categories every filed
    // Channel would render uncategorized until something re-folded it.
    await db.concordKv.put({
      key: `concordFold:${COMMUNITY}@0`,
      value: v2Fold({}),
    });
    expect(await readFoldedControl(COMMUNITY, 0n)).toBeUndefined();
  });

  it("keeps one that carries them", async () => {
    await writeFoldedControl(COMMUNITY, 0n, v2Fold({ categories: [] }));
    expect(await readFoldedControl(COMMUNITY, 0n)).toBeDefined();
  });
});

describe("observedAuthors and held posts (CORD-03 §1)", () => {
  it("takes no post a Channel's ledger holds as a sign of presence, at the read address too", async () => {
    const community = "44".repeat(32);
    const channel = "55".repeat(32);
    const held = "66".repeat(32);
    const stands = "77".repeat(32);
    await db.concordRumors.bulkPut([
      {
        id: "a".repeat(64),
        communityId: community,
        kind: 9,
        channel,
        created_at: 1_000,
        pubkey: held,
        content: "",
        tags: [],
      },
      {
        id: "b".repeat(64),
        communityId: community,
        kind: 9,
        channel,
        created_at: 1_000,
        pubkey: stands,
        content: "",
        tags: [],
      },
    ]);
    const seen = await observedAuthors(
      community,
      new Map([[channel, (row: { pubkey: string }) => row.pubkey === stands]]),
    );
    expect(seen.has(stands)).toBe(true);
    expect(seen.has(held)).toBe(false);
  });
});
