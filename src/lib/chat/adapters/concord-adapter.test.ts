/**
 * The send path's two refusals: a ban, and a grave.
 *
 * The dissolution gate had no test at all, which is how the phase-6 TODO it
 * closes sat open — and it carries the one carve-out in CORD-02 §9, so getting
 * it wrong either seals a member out of erasing themselves or lets a dead
 * community keep accepting messages.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, getPublicKey } from "nostr-tools/pure";
import { nip19 } from "nostr-tools";
import type { NostrEvent } from "nostr-tools";

import {
  bytesToHex,
  channelGroupKey,
  hexToBytes,
  random32,
  writerGroupKey,
} from "@/lib/concord/derive";
import type { FoldedControl } from "@/lib/concord/control";
import { CHAT_HOLD_SKEW_SECS } from "@/lib/concord/clock";
import { KIND_MESSAGE } from "@/lib/concord/kinds";
import {
  channelScope,
  emitWireScopes,
  foldScope,
} from "@/lib/concord/wire-bus";
import type { Channel, Community } from "@/lib/concord/types";
import type { Conversation, Message } from "@/types/chat";
import { voiceKeysOf } from "@/lib/concord/channels";
import { mockInvoice, paymentHashOf } from "@/test/bolt11-mock";

const communityId = random32();
const idHex = bytesToHex(communityId);
const channelId = random32();
const channelIdHex = bytesToHex(channelId);
const root = random32();

const SK = vi.hoisted(() => new Uint8Array(32).fill(9));
const pubkey = getPublicKey(SK);

const published = vi.hoisted(() =>
  vi.fn(async () => ({
    accepted: ["wss://x"],
    rejected: [],
  })),
);
const banned = vi.hoisted(() => new Set<string>());

const synced = vi.hoisted(() =>
  vi.fn(async (_c: unknown, _ch: unknown, opts?: { onFresh?: () => void }) => {
    opts?.onFresh?.();
  }),
);

vi.mock("applesauce-common/helpers/bolt11", async (importOriginal) => {
  const { mockParseBolt11 } = await import("@/test/bolt11-mock");
  return mockParseBolt11(
    await importOriginal<typeof import("applesauce-common/helpers/bolt11")>(),
  );
});

vi.mock("@/services/concord-publish", () => ({ publishWrap: published }));
vi.mock("@/services/concord-channel-sync", () => ({ syncChannel: synced }));
const accountListeners = vi.hoisted(() => new Set<() => void>());
vi.mock("@/services/accounts", () => ({
  default: {
    active$: {
      value: {
        pubkey: getPublicKey(SK),
        signer: {
          signEvent: async (t: unknown) =>
            finalizeEvent(t as never, SK) as never,
        },
      },
      subscribe: (next: () => void) => {
        accountListeners.add(next);
        return { unsubscribe: () => accountListeners.delete(next) };
      },
    },
  },
}));

const { ConcordAdapter, imetaTag } = await import("./concord-adapter");
const { writeChatRumors } = await import("@/services/concord-rumor-store");
const { default: db } = await import("@/services/db");
const { _resetDissolutionForTests } =
  await import("@/services/concord-dissolution");
const { resetSendLimits } = await import("@/lib/concord/send-rate-limit");
const {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} = await import("@/lib/concord/control");
const { _resetRolesV2ForTests } = await import("@/lib/concord/roles-v2");
const {
  actor,
  coordinate,
  EVERYONE_DEFAULTS,
  v2Community,
  writersChain,
  writersLedger,
} = await import("@/test/concord-roles-v2");
const { sha256 } = await import("@noble/hashes/sha2.js");
const { writeOpened } = await import("@/services/concord-rumor-store");
const { buildRumor, openWrap } = await import("@/lib/concord/stream");
const {
  ADD_REACTIONS_BIT,
  scopedCertificateId,
  verifyWriterCertificate,
  writerCertificateId,
} = await import("@/lib/concord/writers");
const { schnorr } = await import("@noble/curves/secp256k1.js");
const auth = await import("@/lib/concord/stream-auth");
const { writerJudgmentOf } = await import("@/lib/concord/chat");
const { judgeWrite } = await import("@/lib/concord/writers");
const { Permissions } = await import("@/lib/concord/roles");

function community(): Community {
  return {
    id: communityId,
    idHex,
    owner: "aa".repeat(32),
    ownerSalt: random32(),
    root,
    rootEpoch: 0n,
    heldRoots: [{ epoch: 0n, key: root }],
    privateChannels: [],
    relays: ["wss://x"],
    name: "Test",
  };
}

function channel(): Channel {
  const group = channelGroupKey(root, channelId, 0n);
  return {
    id: channelId,
    idHex: channelIdHex,
    name: "general",
    isPrivate: false,
    repositories: [],
    streams: [{ epoch: 0n, group }],
    current: { epoch: 0n, group },
    voice: voiceKeysOf(root, channelId, 0n),
  };
}

function folded(): FoldedControl {
  return {
    roster: { roles: [], grants: [] },
    ownerHex: "aa".repeat(32),
    channels: new Map(),
    banned: new Set(banned),
    bannedAt: new Map(),
    pins: new Map(),
    inviteLinks: new Map(),
    heads: new Map(),
    incomplete: [],
  };
}

const conversation = {
  id: `${idHex}:${channelIdHex}`,
  type: "group",
  protocol: "concord",
  title: "general",
  participants: [],
  unreadCount: 0,
} as Conversation;

/** Stand in for the vault + fold reads, which are covered by their own tests. */
function adapter() {
  const a = new ConcordAdapter();
  (
    a as unknown as {
      resolve: () => Promise<{
        community: Community;
        channel: Channel;
        folded: FoldedControl;
      }>;
    }
  ).resolve = async () => ({
    community: community(),
    channel: channel(),
    folded: folded(),
  });
  return a;
}

const MINE = "11".repeat(32);

beforeEach(async () => {
  await db.concordRumors.clear();
  await db.concordKv.clear();
  await db.concordOutbox.clear();
  published.mockClear();
  published.mockResolvedValue({ accepted: ["wss://x"], rejected: [] });
  synced.mockClear();
  banned.clear();
  await _resetDissolutionForTests();
  resetSendLimits();
});

/** Record the community as dissolved the way a real probe would. */
async function bury(ms: number): Promise<void> {
  await db.concordKv.put({ key: `concord-dissolved:${idHex}`, value: ms });
}

/** One of the viewer's own stored messages, so a self-delete has a target. */
async function myMessage(): Promise<string> {
  await writeChatRumors(idHex, [
    {
      rumorId: MINE,
      author: pubkey,
      kind: KIND_MESSAGE,
      content: "mine",
      tags: [],
      ms: 1000,
      createdAt: 1,
      channel: channelIdHex,
    },
  ]);
  return MINE;
}

describe("the dissolution gate on sending", () => {
  it("sends normally while the community is alive", async () => {
    const a = adapter();
    await a.sendMessage(conversation, "hello");
    await a._settleSends();
    expect(published).toHaveBeenCalledTimes(1);
  });

  it("refuses a message once the community is dissolved", async () => {
    await bury(5_000);
    await expect(adapter().sendMessage(conversation, "hello")).rejects.toThrow(
      /dissolved/i,
    );
    expect(published).not.toHaveBeenCalled();
  });

  it("still honors a member's delete of THEIR OWN message post-seal", async () => {
    // CORD-02 §9's one carve-out: a self-scrub cannot inject content, and a
    // departing member deserves to erase themselves.
    const id = await myMessage();
    await bury(5_000);
    await adapter().deleteMessage(conversation, id);
    expect(published).toHaveBeenCalledTimes(1);
  });

  it("does not let the carve-out reach someone ELSE's message", async () => {
    await writeChatRumors(idHex, [
      {
        rumorId: "22".repeat(32),
        author: "ff".repeat(32),
        kind: KIND_MESSAGE,
        content: "theirs",
        tags: [],
        ms: 1000,
        createdAt: 1,
        channel: channelIdHex,
      },
    ]);
    await bury(5_000);
    await expect(
      adapter().deleteMessage(conversation, "22".repeat(32)),
    ).rejects.toThrow(/your own/i);
    expect(published).not.toHaveBeenCalled();
  });

  it("refuses a banned author before anything is signed", async () => {
    banned.add(pubkey);
    await expect(adapter().sendMessage(conversation, "hello")).rejects.toThrow(
      /banned/i,
    );
    expect(published).not.toHaveBeenCalled();
  });
});

describe("mention p tags on an outgoing message", () => {
  const FRIEND = "ab".repeat(32);
  const npub = nip19.npubEncode(FRIEND);

  /** Every `p` tag on the rumor the send stored. */
  async function sentPTags(): Promise<string[]> {
    const rows = await db.concordRumors.toArray();
    const sent = rows.find((r) => r.pubkey === pubkey);
    return (sent?.tags ?? [])
      .filter((t) => t[0] === "p")
      .map((t) => t[1] ?? "");
  }

  it("names the person the message mentions", async () => {
    // The interop point: this is the tag an armada reader's mention badge and
    // notifier match on. It rides the sealed rumor, so no relay sees it.
    const a = adapter();
    await a.sendMessage(conversation, `hey nostr:${npub} look at this`);
    await a._settleSends();
    expect(await sentPTags()).toEqual([FRIEND]);
  });

  it("does not tag the sender for mentioning themselves", async () => {
    const mine = nip19.npubEncode(pubkey);
    const a = adapter();
    await a.sendMessage(conversation, `nostr:${mine} talking to myself`);
    await a._settleSends();
    expect(await sentPTags()).toEqual([]);
  });

  it("tags a replied-to author once, even when the reply also @-mentions them", async () => {
    // `buildConcordCommentTags` already p-tags the parent, so an unexcluded
    // extraction would double it — one tag, one person.
    const parent = "cd".repeat(32);
    await writeChatRumors(idHex, [
      {
        rumorId: parent,
        author: FRIEND,
        kind: KIND_MESSAGE,
        content: "theirs",
        tags: [],
        ms: 1000,
        createdAt: 1,
        channel: channelIdHex,
      },
    ]);
    const a = adapter();
    await a.sendMessage(conversation, `yes nostr:${npub}`, {
      replyTo: parent,
    });
    await a._settleSends();
    expect(await sentPTags()).toEqual([FRIEND]);
  });
});

describe("paging backwards", () => {
  /** One stored message per given second, authored by someone else. */
  async function seed(seconds: number[]): Promise<void> {
    await writeChatRumors(
      idHex,
      seconds.map((createdAt, i) => ({
        rumorId: (i + 1).toString(16).padStart(64, "0"),
        author: "ff".repeat(32),
        kind: KIND_MESSAGE,
        content: `m${i}`,
        tags: [],
        ms: createdAt * 1000,
        createdAt,
        channel: channelIdHex,
      })),
    );
  }

  /** Watch the standing emitter the way ChatViewer does. */
  function watch(a: ReturnType<typeof adapter>) {
    const seen: Message[][] = [];
    const sub = a.loadMessages(conversation).subscribe((m) => seen.push(m));
    return {
      seen,
      last: () => seen[seen.length - 1],
      stop: () => sub.unsubscribe(),
    };
  }

  it("widens the rendered window instead of re-reading the newest page", async () => {
    // The defect this covers: the store gained the history and the reader never
    // saw it, because every repaint re-read the newest 200 rows over the top.
    const seconds = Array.from({ length: 250 }, (_, i) => i + 1);
    await seed(seconds);
    const a = adapter();
    const feed = watch(a);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(200));

    const page = await a.loadMoreMessages(
      conversation,
      feed.last()[0].timestamp,
    );
    expect(page).toHaveLength(50);
    expect(page.every((m) => m.timestamp < 51)).toBe(true);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(250));
    // The page the caller wants may only exist on the wire, so the click has to
    // reach for it BELOW the oldest row on screen and repaint as it lands. What
    // that fetch actually returns is covered against a real relay in
    // `concord-adapter-backfill.test.ts`; this is the contract, not the effect.
    expect(synced).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ until: 51, onFresh: expect.any(Function) }),
    );
    feed.stop();
  });

  it("reports the end of the history once nothing older is left", async () => {
    // ChatViewer reads a short page as "stop offering the button", so the
    // second click has to come back short rather than repeat the first page.
    await seed(Array.from({ length: 250 }, (_, i) => i + 1));
    const a = adapter();
    const feed = watch(a);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(200));

    await a.loadMoreMessages(conversation, feed.last()[0].timestamp);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(250));
    const second = await a.loadMoreMessages(
      conversation,
      feed.last()[0].timestamp,
    );
    expect(second).toEqual([]);
    feed.stop();
  });

  it("counts the page strictly older than the boundary, and renders the ties anyway", async () => {
    // Inclusive here would hand back the row the caller already has and make
    // "is this the end" off by one. The same-second sibling it costs us is
    // absent from the COUNT only — the emitter still paints it.
    await seed([10, 10, 20]);
    const a = adapter();
    const feed = watch(a);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(3));

    expect(await a.loadMoreMessages(conversation, 10)).toEqual([]);
    expect(feed.last().filter((m) => m.timestamp === 10)).toHaveLength(2);
    feed.stop();
  });

  it("forgets the widened window when the conversation is torn down", async () => {
    await seed(Array.from({ length: 250 }, (_, i) => i + 1));
    const a = adapter();
    const feed = watch(a);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(200));
    await a.loadMoreMessages(conversation, feed.last()[0].timestamp);
    feed.stop();
    a.cleanup(conversation.id);

    const reopened = watch(a);
    await vi.waitFor(() => expect(reopened.last()).toHaveLength(200));
    reopened.stop();
  });

  it("paints a reopened channel even when the previous open's backfill lands after teardown", async () => {
    // Seen switching channels and back: the first open's backfill was still
    // in flight at teardown, finished into the dead stream, and recorded its
    // page as already emitted — so the reopened stream skipped that same page
    // as "unchanged" and the channel sat on "Loading messages" for good.
    let release!: () => void;
    synced.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const a = adapter();
    const first = watch(a);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    first.stop();
    a.cleanup(conversation.id);

    await seed([1]);
    release();
    // Let the stale loop finish its re-read and publish.
    await new Promise((r) => setTimeout(r, 50));

    const reopened = watch(a);
    await vi.waitFor(() => expect(reopened.last()).toHaveLength(1));
    reopened.stop();
  });

  it("never shrinks a timeline the opener asked to be wider than a page", async () => {
    // The repaints behind a click read with no options at all, so a window that
    // ignored the opener's own `limit` would answer the first "load older" with
    // FEWER messages than were already on screen.
    await seed(Array.from({ length: 600 }, (_, i) => i + 1));
    const a = adapter();
    const seen: Message[][] = [];
    const sub = a
      .loadMessages(conversation, { limit: 500 })
      .subscribe((m) => seen.push(m));
    // The deepest seed in this file — 600 rows read and folded twice. The
    // default one-second wait loses to it whenever the whole suite is running,
    // and the failure reads as `seen` being empty rather than as a timeout.
    const settle = { timeout: 15_000 };
    await vi.waitFor(
      () => expect(seen[seen.length - 1]).toHaveLength(500),
      settle,
    );

    await a.loadMoreMessages(conversation, seen[seen.length - 1][0].timestamp);
    await vi.waitFor(
      () => expect(seen[seen.length - 1]).toHaveLength(600),
      settle,
    );
    expect(seen.every((t) => t.length >= 500)).toBe(true);
    sub.unsubscribe();
    // The generous `settle` above raised the wrong dial: `vi.waitFor` can wait
    // 15s, but the TEST still ended at vitest's 5s default, which is what
    // actually fired under full-suite load. This is the binding one.
  }, 30_000);

  it("does not leave the window widened by a click that failed", async () => {
    // A failed click paints nothing, so a window left wide is pure cost: every
    // later doorbell ring re-reads and re-folds a page more than the reader can
    // see, for the rest of the session.
    await seed(Array.from({ length: 700 }, (_, i) => i + 1));
    const a = adapter();
    const feed = watch(a);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(200));

    synced.mockRejectedValueOnce(new Error("vault is locked"));
    await expect(
      a.loadMoreMessages(conversation, feed.last()[0].timestamp),
    ).rejects.toThrow(/vault/);
    expect(feed.last()).toHaveLength(200);

    // The retry is the FIRST page, not the second: one click, one page.
    await a.loadMoreMessages(conversation, feed.last()[0].timestamp);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(400));
    feed.stop();
  });
});

describe("the imeta tag for an attachment", () => {
  const base = {
    url: "https://blossom.example/abc",
    sha256: "cc".repeat(32),
    mimeType: "application/octet-stream",
    size: 1234,
  };

  it("publishes the AES-GCM params for an encrypted blob", async () => {
    // These are the ONLY copy: the blob on the host is ciphertext, and a
    // message that omits them is permanently unreadable by everyone including
    // its author.
    const tag = imetaTag({
      ...base,
      originalMime: "image/png",
      encryption: {
        algorithm: "aes-gcm",
        key: "aa".repeat(32),
        nonce: "bb".repeat(16),
        ox: "dd".repeat(32),
      },
    });
    expect(tag[0]).toBe("imeta");
    expect(tag).toContain(`encryption-algorithm aes-gcm`);
    expect(tag).toContain(`decryption-key ${"aa".repeat(32)}`);
    expect(tag).toContain(`decryption-nonce ${"bb".repeat(16)}`);
    expect(tag).toContain(`ox ${"dd".repeat(32)}`);
    // The server's `m` describes the CIPHERTEXT; the plaintext's own type is
    // what tells a reader what it is about to render.
    expect(tag).toContain("m image/png");
  });

  it("says nothing about encryption for a plain blob", async () => {
    const tag = imetaTag({ ...base, mimeType: "image/png" });
    expect(tag.some((f) => f.startsWith("decryption-"))).toBe(false);
    expect(tag).toContain("m image/png");
  });
});

describe("unread state", () => {
  const THEM = "ff".repeat(32);
  const BANNED = "ee".repeat(32);
  const NOW = () => Math.floor(Date.now() / 1000);

  let seq = 0;
  /** Stored messages, from whoever, at whenever — one write per call. */
  async function post(
    rows: Array<{ at: number; author?: string; tags?: string[][] }>,
  ): Promise<void> {
    await writeChatRumors(
      idHex,
      rows.map((row) => {
        seq += 1;
        return {
          rumorId: (seq + 0x1000).toString(16).padStart(64, "0"),
          author: row.author ?? THEM,
          kind: KIND_MESSAGE,
          content: `m${seq}`,
          tags: row.tags ?? [],
          ms: row.at * 1000,
          createdAt: row.at,
          channel: channelIdHex,
        };
      }),
    );
  }

  const countFor = async (a: ReturnType<typeof adapter>) =>
    (await a.resolveConversation(identifier())).unreadCount;

  const identifier = () =>
    ({
      type: "concord",
      communityId: idHex,
      channelId: channelIdHex,
    }) as never;

  beforeEach(async () => {
    await db.chatReads.clear();
    seq = 0;
  });

  it("reports what has arrived since the last visit, and nothing after a mark", async () => {
    // Read once. `NOW()` is the wall clock, so calling it again for the
    // assertion made this fail whenever a second ticked between the write and
    // the check — a one-in-however-many flake that says nothing about the code.
    const now = NOW();
    const a = adapter();
    await post([{ at: now - 300 }, { at: now - 200 }]);
    expect(await countFor(a)).toBe(2);

    await a.markRead(conversation, now - 200);
    expect(await countFor(a)).toBe(0);
    expect(await a.getLastRead(conversation)).toBe(now - 200);
  });

  it("never counts the reader's own messages", async () => {
    const a = adapter();
    await post([
      { at: NOW() - 300, author: pubkey },
      { at: NOW() - 200, author: pubkey },
    ]);
    expect(await countFor(a)).toBe(0);
  });

  it("clears a badge whose newest rows the timeline never showed", async () => {
    // The stuck badge. A member is banned after posting; the fold drops their
    // messages, so the newest row ChatViewer can offer is OLDER than the newest
    // row in Dexie. Stamping what the reader saw would leave the count lit with
    // nothing to click.
    // One wall-clock read, so a second ticking mid-test cannot move the
    // timestamps the assertions below compare exactly.
    const now = NOW();
    const a = adapter();
    banned.add(BANNED);
    await post([{ at: now - 300 }, { at: now - 100, author: BANNED }]);
    // The snapshot has the fold in hand, so the hidden row does not badge…
    expect(await countFor(a)).toBe(1);

    // …and the stamp still has to cover it, because `markRead` scans WITHOUT a
    // banlist. What ChatViewer hands over is the newest FOLD-VISIBLE message.
    await a.markRead(conversation, now - 300);
    expect(await a.getLastRead(conversation)).toBe(now - 100);
    expect(await countFor(a)).toBe(0);
  });

  it("clears it even when the hidden rows sit above the scan cap", async () => {
    // The same bug, in the shape that survives an ascending scan: with more
    // unread than the cap, `latest` must still be the NEWEST counted row.
    const a = adapter();
    banned.add(BANNED);
    const base = NOW() - 5000;
    await post([
      ...Array.from({ length: 150 }, (_, i) => ({ at: base + i })),
      { at: NOW() - 10, author: BANNED },
    ]);

    await a.markRead(conversation, base + 149);
    expect(await countFor(a)).toBe(0);
  });

  it("never stores a message dated more than an hour ahead (CORD-03 §3)", async () => {
    // "One dated more than an hour ahead isn't held, and stays on the relays
    // until its date nears." It used to be stored and merely kept out of the
    // count; now ingest refuses it, so nothing on this device has to hide it.
    const a = adapter();
    await post([{ at: NOW() - 100 }, { at: NOW() + 7200 }]);
    expect(await db.concordRumors.count()).toBe(1);
    expect(await countFor(a)).toBe(1);
    // A stamp cannot reach past the hold window either, so a row that is not
    // on screen can never mark the channel read.
    await a.markRead(conversation, NOW() + 7200);
    expect(await a.getLastRead(conversation)).toBeLessThanOrEqual(
      NOW() + CHAT_HOLD_SKEW_SECS,
    );
  });

  it("holds a message dated ahead: stored, but unseen and uncounted", async () => {
    // CORD-03 §3: "A reader holds a message dated more than a few seconds past
    // its own clock until that time, and only then judges and shows it, as if
    // it arrived then." Stored — the next read must not have to fetch it — but
    // withheld from the timeline and the badge until the clock reaches it.
    // Dated far enough ahead that no slow test runner reaches it.
    const now = NOW();
    const a = adapter();
    const seen: Message[][] = [];
    const sub = a.loadMessages(conversation).subscribe((m) => seen.push(m));
    await post([{ at: now - 100 }, { at: now + 600 }]);
    emitWireScopes([channelScope(channelIdHex)]);
    await vi.waitFor(() => expect(seen[seen.length - 1]).toHaveLength(1));
    expect(await db.concordRumors.count()).toBe(2);
    expect(await countFor(a)).toBe(1);
    sub.unsubscribe();
    a.cleanup(conversation.id);
  });

  it("shows a held message when its time comes, with no new write", async () => {
    // The adapter arms a timer for the nearest held message and rings the
    // channel when it comes due. Only the END state is asserted: how far the
    // runner gets before the hold expires is its own business.
    const now = NOW();
    const a = adapter();
    const seen: Message[][] = [];
    const sub = a.loadMessages(conversation).subscribe((m) => seen.push(m));
    await post([{ at: now - 100 }, { at: now + CHAT_HOLD_SKEW_SECS + 1 }]);
    emitWireScopes([channelScope(channelIdHex)]);
    await vi.waitFor(() => expect(seen[seen.length - 1]).toHaveLength(2), {
      timeout: 10_000,
    });
    expect(seen[seen.length - 1].map((m) => m.timestamp)).toEqual([
      now - 100,
      now + CHAT_HOLD_SKEW_SECS + 1,
    ]);
    sub.unsubscribe();
    a.cleanup(conversation.id);
  });

  it("stamps nothing for a channel with nothing loaded", async () => {
    const a = adapter();
    await post([{ at: NOW() - 100 }]);
    await a.markRead(conversation, 0);
    expect(await a.getLastRead(conversation)).toBe(0);
    expect(await countFor(a)).toBe(1);
  });
});

describe("delivery state", () => {
  /** Watch the standing emitter the way ChatViewer does. */
  function watch(a: ReturnType<typeof adapter>) {
    const seen: Message[][] = [];
    const sub = a.loadMessages(conversation).subscribe((m) => seen.push(m));
    return {
      last: () => seen[seen.length - 1],
      count: () => seen.length,
      stop: () => sub.unsubscribe(),
    };
  }

  const settle = () => new Promise((r) => setTimeout(r, 120));

  it("resolves the send and shows the message queued, not lost", async () => {
    published.mockRejectedValue(new Error("No relay accepted the message."));
    const a = adapter();
    const view = watch(a);

    // The point of the whole change: this does NOT throw, so the composer
    // clears and the text lives in the timeline instead of in a toast.
    await expect(
      a.sendMessage(conversation, "into the void"),
    ).resolves.toBeUndefined();
    await a._settleSends();
    await settle();

    const rows = view.last() ?? [];
    expect(rows.map((m) => m.content)).toContain("into the void");
    expect(rows.find((m) => m.content === "into the void")?.delivery).toBe(
      "failed",
    );
    // And publish-first holds: nothing a relay refused reached the store.
    expect(await db.concordRumors.count()).toBe(0);
    view.stop();
  });

  it("leaves nothing queued once a relay took it", async () => {
    const a = adapter();
    const view = watch(a);
    await a.sendMessage(conversation, "delivered");
    await a._settleSends();
    await settle();

    expect(await db.concordOutbox.count()).toBe(0);
    expect(await db.concordRumors.count()).toBe(1);
    expect((view.last() ?? []).every((m) => !m.delivery)).toBe(true);
    view.stop();
  });

  it("shows the message once, not twice, while the row is being dropped", async () => {
    // The echo race: the store row is written and the doorbell rung BEFORE the
    // outbox row is deleted, so a re-read in that window sees both halves of
    // the same message.
    const a = adapter();
    await a.sendMessage(conversation, "echo");
    await a._settleSends();
    const stored = (await db.concordRumors.toArray())[0];
    // Put the row back exactly as it stood mid-flight.
    await db.concordOutbox.put({
      id: "queued",
      pubkey,
      communityId: idHex,
      channel: channelIdHex,
      kind: KIND_MESSAGE,
      content: "echo",
      createdAt: stored.created_at,
      status: "sending",
      attempts: 1,
      lastAttemptRumorId: stored.id,
    });

    const view = watch(a);
    await settle();
    expect(
      (view.last() ?? []).filter((m) => m.content === "echo"),
    ).toHaveLength(1);
    view.stop();
  });

  it("repaints when a queued message flips from sending to failed", async () => {
    // The emission is suppressed unless the timeline actually changed, and a
    // status flip changes no id at all — an id-only signature would swallow
    // exactly the repaint that tells the reader their message did not go.
    const a = adapter();
    const view = watch(a);
    await db.concordOutbox.put({
      id: "queued",
      pubkey,
      communityId: idHex,
      channel: channelIdHex,
      kind: KIND_MESSAGE,
      content: "pending",
      createdAt: 100,
      status: "sending",
      attempts: 1,
    });
    await settle();
    const before = view.count();
    expect(view.last()?.find((m) => m.id === "queued")?.delivery).toBe(
      "sending",
    );

    await db.concordOutbox.update("queued", { status: "failed" });
    emitWireScopes([channelScope(channelIdHex)]);
    await settle();

    expect(view.count()).toBeGreaterThan(before);
    expect(view.last()?.find((m) => m.id === "queued")?.delivery).toBe(
      "failed",
    );
    view.stop();
  });

  it("forgets a discarded message and nothing else", async () => {
    published.mockRejectedValue(new Error("nope"));
    const a = adapter();
    await a.sendMessage(conversation, "give up on me");
    await a._settleSends();
    const row = (await db.concordOutbox.toArray())[0];

    await a.discardSend(conversation, row.id);
    expect(await db.concordOutbox.count()).toBe(0);
  });

  it("keeps a refused reaction throwing, with nothing queued", async () => {
    // A queued reaction would need a UI of its own and an answer to "react to a
    // message deleted while you were offline". It stays publish-first.
    published.mockRejectedValue(new Error("nope"));
    const id = await myMessage();
    await expect(
      adapter().sendReaction(conversation, id, "🔥"),
    ).rejects.toThrow();
    expect(await db.concordOutbox.count()).toBe(0);
  });

  it("keeps a refused self-delete throwing, with nothing queued", async () => {
    // The context menu says "Message deleted" when this resolves, so resolving
    // early would say it about a message that is still there.
    published.mockRejectedValue(new Error("nope"));
    const id = await myMessage();
    await expect(adapter().deleteMessage(conversation, id)).rejects.toThrow();
    expect(await db.concordOutbox.count()).toBe(0);
  });
});

describe("a message a moderator took down", () => {
  const OWNER = "aa".repeat(32);
  const FRIEND = "ab".repeat(32);
  const VICTIM = "cd".repeat(64).slice(0, 64);

  /** Their message, and optionally a kind-5 naming it. */
  async function seed(deleter?: string): Promise<string> {
    await writeChatRumors(idHex, [
      {
        rumorId: VICTIM,
        author: FRIEND,
        kind: KIND_MESSAGE,
        content: "the words that were removed",
        tags: [],
        ms: 1000,
        createdAt: 1,
        channel: channelIdHex,
      },
      ...(deleter
        ? [
            {
              rumorId: "ef".repeat(32),
              author: deleter,
              kind: 5,
              content: "",
              tags: [["e", VICTIM]],
              ms: 2000,
              createdAt: 2,
              channel: channelIdHex,
            },
          ]
        : []),
    ]);
    return VICTIM;
  }

  /** Watch the standing emitter the way ChatViewer does. */
  function watch(a: ReturnType<typeof adapter>) {
    const seen: Message[][] = [];
    const sub = a.loadMessages(conversation).subscribe((m) => seen.push(m));
    return {
      seen,
      last: () => seen[seen.length - 1],
      stop: () => sub.unsubscribe(),
    };
  }

  it("renders a tombstone naming the moderator, with the words gone", async () => {
    // The owner outranks everyone by the community_id itself, so their delete
    // needs no citation — this is the authorized case.
    await seed(OWNER);
    const a = adapter();
    const feed = watch(a);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(1));

    const [row] = feed.last();
    expect(row.id).toBe(VICTIM);
    expect(row.author).toBe(FRIEND);
    expect(row.metadata?.deleted).toBe(true);
    expect(row.metadata?.deletedBy).toBe(OWNER);
    expect(row.content).toBe("");
    expect(row.event.content).toBe("");
    expect(row.event.tags).toEqual([]);
    // Nowhere in the emission — not in content, not in a tag, not in the event.
    expect(JSON.stringify(feed.last())).not.toContain("the words that were");
    feed.stop();
  });

  it("leaves a self-deleted message as a silent gap", async () => {
    await seed(FRIEND);
    const a = adapter();
    const feed = watch(a);
    // Nothing to wait FOR, so wait for the read to have happened at all: the
    // backfill's final publish emits the empty timeline.
    await vi.waitFor(() => expect(feed.last()).toEqual([]));
    feed.stop();
  });

  it("replaces the message live when the delete lands mid-session", async () => {
    // The repaint the dedupe signature nearly suppressed: the tombstone carries
    // the same id, the same timestamp and no delivery state, so an id-only
    // signature leaves the removed words on screen until something else moves.
    await seed();
    const a = adapter();
    const feed = watch(a);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(1));
    expect(feed.last()[0].metadata?.deleted).toBeUndefined();

    await writeChatRumors(idHex, [
      {
        rumorId: "ef".repeat(32),
        author: OWNER,
        kind: 5,
        content: "",
        tags: [["e", VICTIM]],
        ms: 2000,
        createdAt: 2,
        channel: channelIdHex,
      },
    ]);
    emitWireScopes([channelScope(channelIdHex)]);

    await vi.waitFor(() => expect(feed.last()[0].metadata?.deleted).toBe(true));
    feed.stop();
  });

  it("ignores a delete from someone with no authority over it", async () => {
    await seed("dd".repeat(32));
    const a = adapter();
    const feed = watch(a);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(1));
    expect(feed.last()[0].metadata?.deleted).toBeUndefined();
    expect(feed.last()[0].content).toBe("the words that were removed");
    feed.stop();
  });
});

/**
 * A private zap reaches the reader as its own row citing what it paid for.
 *
 * The fold has already refused every unproven one, so a row here means value
 * verifiably moved — and the zap rumor itself must never surface as a message.
 */
describe("a verified private zap in the timeline", () => {
  const TARGET = "ab".repeat(32);
  const ZAP = "cd".repeat(32);
  const PAYER = "ee".repeat(32);
  const AUTHOR = "ff".repeat(32);
  const PREIMAGE = "11".repeat(32);

  function watch(a: ReturnType<typeof adapter>) {
    const seen: Message[][] = [];
    const sub = a.loadMessages(conversation).subscribe((m) => seen.push(m));
    return {
      last: () => seen[seen.length - 1],
      stop: () => sub.unsubscribe(),
    };
  }

  async function seedZap(): Promise<void> {
    await writeChatRumors(idHex, [
      {
        rumorId: TARGET,
        author: AUTHOR,
        kind: KIND_MESSAGE,
        content: "worth sats",
        tags: [],
        ms: 1000,
        createdAt: 1,
        channel: channelIdHex,
      },
      {
        rumorId: ZAP,
        author: PAYER,
        kind: 9735,
        content: "nice",
        tags: [
          ["e", TARGET],
          ["p", AUTHOR],
          ["k", String(KIND_MESSAGE)],
          ["amount", "21000"],
          [
            "bolt11",
            mockInvoice(21_000, { paymentHash: paymentHashOf(PREIMAGE) }),
          ],
          ["preimage", PREIMAGE],
        ],
        ms: 2000,
        createdAt: 2,
        channel: channelIdHex,
      },
    ]);
  }

  it("renders the zap as a zap row, not as a message", async () => {
    await seedZap();
    const a = adapter();
    const feed = watch(a);
    await vi.waitFor(() => expect(feed.last()).toHaveLength(2));

    const [message, zap] = feed.last();
    expect(message.type).toBe("user");
    expect(zap.type).toBe("zap");
    expect(zap.author).toBe(PAYER);
    expect(zap.content).toBe("nice");
    expect(zap.metadata?.zapAmount).toBe(21);
    expect(zap.metadata?.zapRecipient).toBe(AUTHOR);
    // The row cites the message it paid for, so the reader can see what was
    // zapped — resolved through the adapter, since a rumor id is on no relay.
    expect(zap.replyTo).toEqual({ id: TARGET });
    feed.stop();
  });
});

describe("overlapping timeline reads", () => {
  /** An adapter whose store reads are counted and released by hand. */
  function gated() {
    const a = adapter();
    const releases: Array<() => void> = [];
    let started = 0;
    (
      a as unknown as {
        read: () => Promise<Message[]>;
      }
    ).read = () => {
      const n = ++started;
      return new Promise<Message[]>((resolve) =>
        releases.push(() => resolve([{ id: `read-${n}` } as Message])),
      );
    };
    const readMerged = () =>
      (
        a as unknown as {
          readMerged: (id: unknown) => Promise<Message[]>;
        }
      ).readMerged({
        type: "concord",
        communityId: idHex,
        channelId: channelIdHex,
      });
    const flush = () => new Promise((r) => setTimeout(r, 0));
    return { readMerged, releases, started: () => started, flush };
  }

  it("runs at most one more read behind the running one, shared by every caller", async () => {
    // A backfill repaints per relay page while doorbells ring: five reads of
    // one channel overlapping used to cost five whole reads (#301).
    const g = gated();
    const first = g.readMerged();
    const rest = [
      g.readMerged(),
      g.readMerged(),
      g.readMerged(),
      g.readMerged(),
    ];
    await g.flush();
    expect(g.started()).toBe(1);

    g.releases[0]();
    expect((await first)[0].id).toBe("read-1");
    await g.flush();
    expect(g.started()).toBe(2);

    g.releases[1]();
    const answers = await Promise.all(rest);
    expect(answers.map((m) => m[0].id)).toEqual([
      "read-2",
      "read-2",
      "read-2",
      "read-2",
    ]);
    expect(g.started()).toBe(2);
  });

  it("never answers a late caller with a read that started before it", async () => {
    // The running read may predate the write the caller is repainting for, so
    // sharing IT would drop that write until the next ring.
    const g = gated();
    void g.readMerged();
    await g.flush();
    const late = g.readMerged();
    g.releases[0]();
    await g.flush();
    g.releases[1]();
    expect((await late)[0].id).toBe("read-2");
  });

  it("starts fresh once nothing is running", async () => {
    const g = gated();
    const one = g.readMerged();
    await g.flush();
    g.releases[0]();
    await one;
    await g.flush();
    const two = g.readMerged();
    await g.flush();
    g.releases[1]();
    expect((await two)[0].id).toBe("read-2");
    expect(g.started()).toBe(2);
  });
});

describe("channel permissions on sending (CORD-04 §8)", () => {
  /** A Roles v2 fold whose @everyone may not post in this channel. */
  async function v2Folded(): Promise<FoldedControl> {
    const c = v2Community({ cid: communityId });
    const kind = new TextEncoder().encode("everyone");
    const inner = new Uint8Array(kind.length + 32);
    inner.set(kind, 0);
    inner.set(c.everyone, kind.length);
    const outer = new Uint8Array(64);
    outer.set(channelId, 0);
    outer.set(sha256(inner), 32);
    const events = openControlEditions([
      c.edition({
        vsk: "13",
        eid: c.everyone,
        content: { permissions: EVERYONE_DEFAULTS.toString() },
        by: c.owner,
      }).event,
      c.edition({
        vsk: "2",
        eid: channelId,
        content: { name: "general", private: false },
        by: c.owner,
      }).event,
      c.edition({
        vsk: "14",
        eid: coordinate(c.cid, "concord/acl", sha256(outer)),
        content: {
          scope: channelIdHex,
          target: { kind: "everyone" },
          allow: "0",
          deny: String(1n << 14n),
        },
        by: c.owner,
      }).event,
    ]);
    await prepareControlFold(events, c.cid);
    return foldControlState(
      events,
      c.cid,
      c.owner.pk,
      undefined,
      undefined,
      true,
      { root, rootEpoch: 0n },
    );
  }

  function adapterWith(f: FoldedControl) {
    const a = new ConcordAdapter();
    (a as unknown as { resolve: () => Promise<unknown> }).resolve =
      async () => ({ community: community(), channel: channel(), folded: f });
    return a;
  }

  it("refuses a post its author couldn't make, before anything is signed", async () => {
    const a = adapterWith(await v2Folded());
    await expect(a.sendMessage(conversation, "hello")).rejects.toThrow(
      /can't post in this channel/i,
    );
    expect(published).not.toHaveBeenCalled();
  });
});

describe("restricted channels on sending (CORD-03 §1)", () => {
  // Each case folds the same Community id; a tracking fold keeps the head it
  // settled on (CORD-04 §1), so start every case without one.
  const reset = () => {
    _resetRolesV2ForTests();
    _resetControlMemosForTests();
  };
  beforeEach(reset);
  afterEach(reset);

  /** A Roles v2 fold whose Writers ledger routes this channel's posts. */
  async function restricted(locked = false): Promise<FoldedControl> {
    const c = v2Community({ cid: communityId });
    const events = openControlEditions([
      c.edition({
        vsk: "13",
        eid: c.everyone,
        content: { permissions: EVERYONE_DEFAULTS.toString() },
        by: c.owner,
      }).event,
      c.edition({
        vsk: "2",
        eid: channelId,
        content: { name: "general", private: false },
        by: c.owner,
      }).event,
      ...writersLedger(c, channelId, { locked }),
    ]);
    await prepareControlFold(events, c.cid);
    return foldControlState(
      events,
      c.cid,
      c.owner.pk,
      undefined,
      undefined,
      true,
      { root, rootEpoch: 0n },
    );
  }

  function adapterWith(f: FoldedControl) {
    const a = new ConcordAdapter();
    (a as unknown as { resolve: () => Promise<unknown> }).resolve =
      async () => ({ community: community(), channel: channel(), folded: f });
    return a;
  }

  /** Someone else's stored message to react to. */
  async function target(): Promise<string> {
    const createdAt = Math.floor(Date.now() / 1000) - 60;
    const rumorId = "ab".repeat(32);
    await writeChatRumors(idHex, [
      {
        rumorId,
        author: "ff".repeat(32),
        kind: KIND_MESSAGE,
        content: "hi",
        tags: [],
        ms: createdAt * 1000,
        createdAt,
        channel: channelIdHex,
      },
    ]);
    return rumorId;
  }

  it("refuses a post without a writer key, before anything is signed", async () => {
    const a = adapterWith(await restricted());
    await expect(a.sendMessage(conversation, "hello")).rejects.toThrow(
      /waiting for your posting key/i,
    );
    expect(published).not.toHaveBeenCalled();
  });

  it("still sends a reaction, which stays at the read address", async () => {
    const a = adapterWith(await restricted());
    await a.sendReaction(conversation, await target(), "+");
    expect(published).toHaveBeenCalledTimes(1);
  });

  it("refuses a reaction too while the window is Locked and no key is held", async () => {
    const a = adapterWith(await restricted(true));
    const id = await target();
    await expect(a.sendReaction(conversation, id, "+")).rejects.toThrow(
      /waiting for your posting key/i,
    );
    expect(published).not.toHaveBeenCalled();
  });
});

describe("writing at a writer address (CORD-03 §1)", () => {
  const reset = async () => {
    _resetRolesV2ForTests();
    _resetControlMemosForTests();
    await db.concordWriterKeys.clear();
  };
  beforeEach(reset);
  afterEach(reset);

  const writerSecret = new Uint8Array(32).fill(0x31);
  const writer = writerGroupKey(writerSecret, channelId, 1).pk;
  const certifierSk = new Uint8Array(32).fill(0x32);
  const certifier = bytesToHex(schnorr.getPublicKey(certifierSk));
  const at = (Math.floor(Date.now() / 1000) - 120) * 1000;

  async function ledgerFold(
    entries: Array<Record<string, unknown> & { at: number }>,
  ): Promise<FoldedControl> {
    const c = v2Community({ cid: communityId });
    const events = openControlEditions([
      c.edition({
        vsk: "13",
        eid: c.everyone,
        content: { permissions: EVERYONE_DEFAULTS.toString() },
        by: c.owner,
      }).event,
      c.edition({
        vsk: "2",
        eid: channelId,
        content: { name: "general", private: false },
        by: c.owner,
      }).event,
      ...writersChain(
        c,
        channelId,
        entries.map((e) => ("epoch" in e ? { ...e, by: c.owner.pk } : e)),
      ),
    ]);
    await prepareControlFold(events, c.cid);
    return foldControlState(
      events,
      c.cid,
      c.owner.pk,
      undefined,
      undefined,
      true,
      { root, rootEpoch: 0n },
    );
  }
  const writerEntry = (locked = false) => ({
    at,
    epoch: 1,
    writer,
    root: 0,
    certifier,
    ...(locked ? { locked: true } : {}),
  });

  function sign(id: string): string {
    return bytesToHex(schnorr.sign(hexToBytes(id), certifierSk));
  }
  async function holdKey(cert: "whole" | "other" | "scoped" | "none") {
    const base = {
      pubkey,
      idHex,
      channelIdHex,
      kind: "writer",
      epoch: 1,
      keyPubkey: writer,
      secret: bytesToHex(writerSecret),
      deliverer: "aa".repeat(32),
      updatedAt: Date.now(),
    };
    await db.concordWriterKeys.put({
      ...base,
      ...(cert === "whole"
        ? {
            certificate: sign(
              writerCertificateId(idHex, channelIdHex, 1, pubkey, certifier),
            ),
          }
        : cert === "other"
          ? {
              certificate: sign(
                writerCertificateId(
                  idHex,
                  channelIdHex,
                  1,
                  "ee".repeat(32),
                  certifier,
                ),
              ),
            }
          : cert === "scoped"
            ? {
                scoped: {
                  signature: sign(
                    scopedCertificateId(
                      idHex,
                      channelIdHex,
                      1,
                      pubkey,
                      certifier,
                      ADD_REACTIONS_BIT,
                    ),
                  ),
                  rights: ADD_REACTIONS_BIT.toString(),
                },
              }
            : {}),
    });
  }
  function adapterWith(f: FoldedControl) {
    const a = new ConcordAdapter();
    (a as unknown as { resolve: () => Promise<unknown> }).resolve =
      async () => ({ community: community(), channel: channel(), folded: f });
    return a;
  }
  function openPublished(index = 0) {
    const wrap = (published.mock.calls[index] as unknown[])[1] as NostrEvent;
    const opened = openWrap(wrap, {
      pk: wrap.pubkey,
      convKey: channel().current.group.convKey,
      restricted: true,
    });
    return { wrap, opened };
  }

  it("posts at the writer address, signed by the writer key, carrying wepoch and its certificate", async () => {
    await holdKey("whole");
    const a = adapterWith(await ledgerFold([writerEntry()]));
    await a.sendMessage(conversation, "hello writers");
    expect(published).toHaveBeenCalledTimes(1);
    const { wrap, opened } = openPublished();
    expect(wrap.pubkey).toBe(writer);
    expect(opened.author).toBe(pubkey);
    expect(opened.tags).toContainEqual(["wepoch", "1"]);
    const wcert = opened.tags.find((t) => t[0] === "wcert");
    expect(
      verifyWriterCertificate(
        wcert?.[1],
        idHex,
        channelIdHex,
        1,
        pubkey,
        certifier,
      ),
    ).toBe(true);
    // Stored as the wire would store it: at its writer address.
    const row = await db.concordRumors.get(opened.rumorId);
    expect(row?.writer).toBe(writer);
    // And another reader, holding the same fold, stands it.
    const f = await ledgerFold([writerEntry()]);
    const other = "ab".repeat(32);
    expect(
      judgeWrite(
        {
          rumorId: opened.rumorId,
          author: opened.author,
          kind: opened.kind,
          ms: opened.ms,
          tags: opened.tags,
          writerAddress: wrap.pubkey,
        },
        writerJudgmentOf(
          f,
          idHex,
          channelIdHex,
          f.writers!.get(channelIdHex)!,
          Math.floor(Date.now() / 1000),
          { rootEpoch: 0, self: other },
        ),
      ),
    ).toBe("stands");
  });

  it("refuses, before signing, a post whose certificate names someone else", async () => {
    await holdKey("other");
    const a = adapterWith(await ledgerFold([writerEntry()]));
    await expect(a.sendMessage(conversation, "x")).rejects.toThrow(
      /without a certificate/i,
    );
    expect(published).not.toHaveBeenCalled();
  });

  it("refuses, before signing, a post its own reader would hold (a stop names its author)", async () => {
    await holdKey("whole");
    const a = adapterWith(
      await ledgerFold([writerEntry(), { at: at + 1000, stop: pubkey }]),
    );
    await expect(a.sendMessage(conversation, "x")).rejects.toThrow(
      /wouldn't show this/i,
    );
    expect(published).not.toHaveBeenCalled();
  });

  it("Locked: a reaction moves on a scoped certificate; a post is refused", async () => {
    await holdKey("scoped");
    const a = adapterWith(await ledgerFold([writerEntry(true)]));
    const createdAt = Math.floor(Date.now() / 1000) - 60;
    const target = "cd".repeat(32);
    await writeChatRumors(idHex, [
      {
        rumorId: target,
        author: "ff".repeat(32),
        kind: KIND_MESSAGE,
        content: "hi",
        tags: [],
        ms: createdAt * 1000,
        createdAt,
        channel: channelIdHex,
      },
    ]);
    await a.sendReaction(conversation, target, "+");
    const { wrap, opened } = openPublished();
    expect(wrap.pubkey).toBe(writer);
    expect(opened.tags.find((t) => t[0] === "rcert")?.[2]).toBe(
      ADD_REACTIONS_BIT.toString(),
    );
    await expect(a.sendMessage(conversation, "x")).rejects.toThrow(
      /react in this channel, but not post/i,
    );
    expect(published).toHaveBeenCalledTimes(1);
  });

  it("lifts the composer's notice, live, once a key arrives while the channel is open", async () => {
    const a = adapterWith(await ledgerFold([writerEntry()]));
    const resolved = await a.resolveConversation({
      type: "concord",
      communityId: idHex,
      channelId: channelIdHex,
    });
    expect(resolved.metadata?.composerNotice).toMatch(
      /waiting for your posting key/i,
    );
    expect(resolved.metadata?.withholdPrivateZaps).toBe(true);
    const seen: Array<string | undefined> = [];
    const sub = a
      .composerGate$({
        type: "concord",
        communityId: idHex,
        channelId: channelIdHex,
      })!
      .subscribe((gate) => seen.push(gate.notice));
    await holdKey("whole");
    emitWireScopes([foldScope(idHex)]);
    await vi.waitFor(() => expect(seen).toEqual([undefined]), {
      timeout: 3000,
    });
    sub.unsubscribe();
  });

  it("re-reads the gate when the account switches", async () => {
    await holdKey("whole");
    const a = adapterWith(await ledgerFold([writerEntry()]));
    const seen: Array<string | undefined> = [];
    const sub = a
      .composerGate$({
        type: "concord",
        communityId: idHex,
        channelId: channelIdHex,
      })!
      .subscribe((gate) => seen.push(gate.notice));
    for (const l of accountListeners) l();
    await vi.waitFor(() => expect(seen).toEqual([undefined]), {
      timeout: 3000,
    });
    sub.unsubscribe();
  });

  it("withholds the composer from a writer the Roster doesn't let post here", async () => {
    await holdKey("whole");
    const c = v2Community({ cid: communityId });
    const events = openControlEditions([
      c.edition({
        vsk: "13",
        eid: c.everyone,
        content: {
          permissions: (
            EVERYONE_DEFAULTS & ~Permissions.SEND_MESSAGES
          ).toString(),
        },
        by: c.owner,
      }).event,
      c.edition({
        vsk: "2",
        eid: channelId,
        content: { name: "general", private: false },
        by: c.owner,
      }).event,
      ...writersChain(c, channelId, [{ ...writerEntry(), by: c.owner.pk }]),
    ]);
    await prepareControlFold(events, c.cid);
    const f = foldControlState(
      events,
      c.cid,
      c.owner.pk,
      undefined,
      undefined,
      true,
      { root, rootEpoch: 0n },
    );
    const a = adapterWith(f);
    const resolved = await a.resolveConversation({
      type: "concord",
      communityId: idHex,
      channelId: channelIdHex,
    });
    expect(resolved.metadata?.composerNotice).toMatch(/can't post/i);
  });

  it("registers the writer key for AUTH only once the send passed every check", async () => {
    await holdKey("whole");
    const a = adapterWith(await ledgerFold([writerEntry()]));
    auth._resetStreamAuthRegistry();
    resetSendLimits();
    for (let i = 0; i < 200; i++) {
      try {
        await a.sendMessage(conversation, `burst ${i}`);
      } catch {
        break;
      }
    }
    // Rate limited at some point; the registry holds the writer key either
    // way only because sends went out, never from a refused one alone.
    auth._resetStreamAuthRegistry();
    await expect(a.sendMessage(conversation, "refused")).rejects.toThrow();
    expect(auth.isStreamPubkey(writer)).toBe(false);
  });

  it("a reaction outside a Locked window still goes to the read address", async () => {
    await holdKey("whole");
    const a = adapterWith(await ledgerFold([writerEntry()]));
    const createdAt = Math.floor(Date.now() / 1000) - 60;
    const target = "ce".repeat(32);
    await writeChatRumors(idHex, [
      {
        rumorId: target,
        author: "ff".repeat(32),
        kind: KIND_MESSAGE,
        content: "hi",
        tags: [],
        ms: createdAt * 1000,
        createdAt,
        channel: channelIdHex,
      },
    ]);
    await a.sendReaction(conversation, target, "+");
    const wrap = (published.mock.calls[0] as unknown[])[1] as NostrEvent;
    expect(wrap.pubkey).toBe(channel().current.group.pk);
  });
});

describe("a Timeout on sending (CORD-04 §8)", () => {
  it("refuses a timed-out member's post before anything is signed", async () => {
    const c = v2Community({ cid: communityId });
    const mod = actor();
    const role = random32();
    const grant = c.edition({
      vsk: "3",
      eid: c.grantEid(mod.pk),
      content: { member: mod.pk, role_ids: [bytesToHex(role)] },
      by: c.owner,
    });
    const events = openControlEditions([
      c.edition({
        vsk: "13",
        eid: c.everyone,
        content: { permissions: EVERYONE_DEFAULTS.toString() },
        by: c.owner,
      }).event,
      c.edition({
        vsk: "13",
        eid: role,
        content: {
          role_id: bytesToHex(role),
          name: "Mods",
          rank: "T",
          permissions: String(1n << 26n),
          color: 0,
        },
        by: c.owner,
      }).event,
      grant.event,
    ]);
    await prepareControlFold(events, c.cid);
    const f = foldControlState(
      events,
      c.cid,
      c.owner.pk,
      undefined,
      undefined,
      true,
      { root, rootEpoch: 0n },
    );
    const now = Math.floor(Date.now() / 1000);
    const tags = [
      ["p", pubkey],
      ["until", String(now + 3600)],
      ["vac", ...c.vac(mod.pk, 1n, grant.hash)],
    ];
    const rumor = buildRumor({
      kind: 3314,
      content: "",
      tags,
      pubkey: mod.pk,
      createdAtSecs: now - 60,
      ms: null,
    });
    await writeOpened(
      idHex,
      [
        {
          rumorId: rumor.id,
          author: mod.pk,
          kind: 3314,
          content: "",
          tags,
          createdAt: now - 60,
          ms: (now - 60) * 1000,
          wrapId: rumor.id,
          streamPk: "00".repeat(32),
          sealKind: 20013,
          seal: {} as never,
        },
      ],
      "guestbook",
    );
    const a = new ConcordAdapter();
    (a as unknown as { resolve: () => Promise<unknown> }).resolve =
      async () => ({ community: community(), channel: channel(), folded: f });
    await expect(a.sendMessage(conversation, "hello")).rejects.toThrow(
      /timed out/i,
    );
    expect(published).not.toHaveBeenCalled();
  });
});
