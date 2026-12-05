/**
 * The outbox, drained.
 *
 * The cases that matter are the ones where "just try again" is wrong: a wrap
 * that was already accepted before the app died, a refusal no retry can fix,
 * and a rate limit that must stop the pass rather than burn every queued
 * message's budget against a closed door.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, getPublicKey } from "nostr-tools/pure";

import { bytesToHex, channelGroupKey, random32 } from "@/lib/concord/derive";
import type { FoldedControl } from "@/lib/concord/control";
import { KIND_MESSAGE, KIND_ZAP } from "@/lib/concord/kinds";
import { zapRumorTags } from "@/lib/concord/zaps";
import type { Channel, Community } from "@/lib/concord/types";
import { voiceKeysOf } from "@/lib/concord/channels";

const communityId = random32();
const idHex = bytesToHex(communityId);
const channelId = random32();
const channelIdHex = bytesToHex(channelId);
const root = random32();

const SK = vi.hoisted(() => new Uint8Array(32).fill(7));
const pubkey = getPublicKey(SK);

const published = vi.hoisted(() =>
  vi.fn(async () => ({ accepted: ["wss://x"], rejected: [] })),
);
const banned = vi.hoisted(() => new Set<string>());

vi.mock("@/services/concord-publish", () => ({ publishWrap: published }));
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
    },
  },
}));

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

/** A case's own fold, when the default one won't do. */
const override = vi.hoisted(() => ({ folded: undefined as unknown }));

vi.mock("@/services/concord-channel-resolve", () => ({
  resolveChannel: async () => ({
    community: community(),
    channel: channel(),
    folded: (override.folded as FoldedControl | undefined) ?? folded(),
  }),
}));

const {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} = await import("@/lib/concord/control");
const { _resetRolesV2ForTests } = await import("@/lib/concord/roles-v2");
const { EVERYONE_DEFAULTS, v2Community, writersChain, writersLedger } =
  await import("@/test/concord-roles-v2");
const { schnorr } = await import("@noble/curves/secp256k1.js");
const { hexToBytes, writerGroupKey } = await import("@/lib/concord/derive");
const { writerCertificateId } = await import("@/lib/concord/writers");
const { openWrap } = await import("@/lib/concord/stream");
const { drainOutbox, dueOutbox, enqueueOutbox, outboxForChannel, retryOutbox } =
  await import("./concord-outbox");
const { ConcordAdapter } = await import("@/lib/chat/adapters/concord-adapter");
const { writeChatRumors } = await import("@/services/concord-rumor-store");
const { default: db, OUTBOX_NEVER } = await import("@/services/db");

const { channelScope, onWireScopes } = await import("@/lib/concord/wire-bus");
const { SEND_BURST, consumeSend, resetSendLimits } =
  await import("@/lib/concord/send-rate-limit");
const { _resetDissolutionForTests } =
  await import("@/services/concord-dissolution");

const NOW = 1_800_000_000;

/** Long enough for the bus's coalescing window to flush. */
const FLUSH_WAIT_MS = 80;

/** One queued message, as `sendMessage` would leave it behind. */
async function queue(over: Partial<Parameters<typeof enqueueOutbox>[0]> = {}) {
  return enqueueOutbox({
    pubkey,
    communityId: idHex,
    channel: channelIdHex,
    kind: KIND_MESSAGE,
    content: "hello",
    createdAt: NOW,
    ...over,
  });
}

beforeEach(async () => {
  await db.concordOutbox.clear();
  await db.concordRumors.clear();
  await db.concordKv.clear();
  published.mockClear();
  published.mockResolvedValue({ accepted: ["wss://x"], rejected: [] });
  banned.clear();
  await _resetDissolutionForTests();
  resetSendLimits();
});

describe("draining the outbox", () => {
  it("publishes a queued message, stores it, and drops the row", async () => {
    await queue();
    await drainOutbox(NOW);

    expect(published).toHaveBeenCalledTimes(1);
    expect(await db.concordOutbox.count()).toBe(0);
    const stored = await db.concordRumors.toArray();
    expect(stored).toHaveLength(1);
    expect(stored[0].content).toBe("hello");
  });

  it("keeps a refused message, with what the relay said and a backoff", async () => {
    published.mockRejectedValueOnce(
      new Error("No relay accepted the message."),
    );
    const row = await queue();
    await drainOutbox(NOW);

    const after = await db.concordOutbox.get(row.id);
    expect(after?.status).toBe("failed");
    expect(after?.lastError).toMatch(/no relay accepted/i);
    // Backed off rather than retried on the next ring, which on a dead relay
    // would be a publish loop for as long as the window stays open.
    expect(after?.nextAttemptAt).toBeGreaterThan(NOW);
    expect(await dueOutbox(pubkey, NOW)).toEqual([]);
    // And nothing reached the store: publish-first is intact.
    expect(await db.concordRumors.count()).toBe(0);
  });

  it("does not republish a wrap a previous attempt already landed", async () => {
    // The app died between the relay's OK and the row being dropped. The
    // accepted wrap came back round through the wire, so the rumor is in the
    // store — rebuilding would post a visible duplicate nothing can undo.
    const rumorId = "ab".repeat(32);
    await writeChatRumors(
      idHex,
      [
        {
          rumorId,
          author: pubkey,
          kind: KIND_MESSAGE,
          content: "hello",
          tags: [],
          ms: NOW * 1000,
          createdAt: NOW,
          channel: channelIdHex,
        },
        // Clocked at the row: the write refuses a rumor dated more than an hour
        // ahead of its clock (CORD-03 §3), and NOW is a fixed future instant.
      ],
      NOW,
    );
    const row = await queue();
    await db.concordOutbox.update(row.id, { lastAttemptRumorId: rumorId });

    await drainOutbox(NOW);

    expect(published).not.toHaveBeenCalled();
    expect(await db.concordOutbox.count()).toBe(0);
  });

  it("fails a reply for good once its parent is gone", async () => {
    // Grimoire re-resolves the parent at every attempt rather than preserving
    // armada's thread tags, so a parent deleted while the message waited is a
    // sentence rather than a reply pointing at nothing.
    const row = await queue({ replyToId: "cd".repeat(32) });
    await drainOutbox(NOW);

    const after = await db.concordOutbox.get(row.id);
    expect(after?.status).toBe("failed");
    expect(after?.lastError).toMatch(/replying to is gone/i);
    expect(after?.nextAttemptAt).toBe(OUTBOX_NEVER);
    expect(published).not.toHaveBeenCalled();
  });

  it("fails for good once the community has been dissolved", async () => {
    await db.concordKv.put({ key: `concord-dissolved:${idHex}`, value: 5_000 });
    const row = await queue();
    await drainOutbox(NOW);

    const after = await db.concordOutbox.get(row.id);
    expect(after?.lastError).toMatch(/dissolved/i);
    expect(after?.nextAttemptAt).toBe(OUTBOX_NEVER);
    expect(published).not.toHaveBeenCalled();
  });

  it("fails for good once the sender has been banned", async () => {
    banned.add(pubkey);
    const row = await queue();
    await drainOutbox(NOW);

    const after = await db.concordOutbox.get(row.id);
    expect(after?.lastError).toMatch(/banned/i);
    expect(after?.nextAttemptAt).toBe(OUTBOX_NEVER);
    expect(published).not.toHaveBeenCalled();
  });

  it("stops the whole pass when the rate limit refuses one", async () => {
    // The next row would be refused a millisecond later for the same reason,
    // and each refusal escalates the lockout — so a pass that kept going would
    // punish the queue for being long.
    for (let i = 0; i < 10; i++) consumeSend(idHex);

    const first = await queue({ createdAt: NOW - 2 });
    const second = await queue({ createdAt: NOW - 1 });
    await drainOutbox(NOW);

    expect(published).not.toHaveBeenCalled();
    expect(
      (await db.concordOutbox.get(first.id))?.nextAttemptAt,
    ).toBeGreaterThan(NOW);
    // Untouched: never attempted, so never marked.
    expect((await db.concordOutbox.get(second.id))?.status).toBe("sending");
  });

  it("does not spend the send budget on a row that is already dead", async () => {
    // Five gone-parent replies exhaust the burst if they pay on their way out,
    // and the sixth — a live message — is then refused and stops the pass. A
    // failing row must not be able to rate-limit a good one.
    for (let i = 0; i < SEND_BURST; i++) {
      await queue({ replyToId: "cd".repeat(32), createdAt: NOW - 10 + i });
    }
    await queue({ content: "still sendable", createdAt: NOW });

    await drainOutbox(NOW);
    expect(published).toHaveBeenCalledTimes(1);
    expect((await db.concordRumors.toArray())[0]?.content).toBe(
      "still sendable",
    );
  });

  it("rings the channel when a row dies, so the badge does not stay 'Sending'", async () => {
    // The row is on screen as pending. Nothing re-reads the outbox until the
    // doorbell rings, so without this the reader watches a message that has
    // already failed keep claiming to be on its way.
    banned.add(pubkey);
    // The bus coalesces globally, so let any earlier test's ring flush before
    // listening — otherwise it arrives here and the assertion passes for free.
    await new Promise((resolve) => setTimeout(resolve, FLUSH_WAIT_MS));
    const heard: string[] = [];
    const off = onWireScopes((scopes) => heard.push(...scopes));

    await queue();
    await drainOutbox(NOW);
    await new Promise((resolve) => setTimeout(resolve, FLUSH_WAIT_MS));
    off();

    expect(heard).toContain(channelScope(channelIdHex));
  });

  it("leaves a backed-off row alone until its time comes", async () => {
    const row = await queue();
    await db.concordOutbox.update(row.id, {
      status: "failed",
      nextAttemptAt: NOW + 60,
    });

    await drainOutbox(NOW);
    expect(published).not.toHaveBeenCalled();

    await drainOutbox(NOW + 61);
    expect(published).toHaveBeenCalledTimes(1);
  });

  it("takes a reader's Retry as permission to try a dead row again", async () => {
    const row = await queue();
    await db.concordOutbox.update(row.id, {
      status: "failed",
      nextAttemptAt: OUTBOX_NEVER,
    });
    expect(await dueOutbox(pubkey, NOW)).toEqual([]);

    await retryOutbox(row.id);
    await drainOutbox(NOW);
    expect(published).toHaveBeenCalledTimes(1);
  });
});

describe("a restricted channel (CORD-03 §1)", () => {
  afterEach(() => {
    override.folded = undefined;
    _resetRolesV2ForTests();
    _resetControlMemosForTests();
  });

  it("keeps a queued post, without a writer key, instead of sending it to the read address", async () => {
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
      ...writersLedger(c, channelId),
    ]);
    await prepareControlFold(events, c.cid);
    override.folded = foldControlState(
      events,
      c.cid,
      c.owner.pk,
      undefined,
      undefined,
      true,
      { root, rootEpoch: 0n },
    );
    const row = await queue();
    await drainOutbox(NOW);

    expect(published).not.toHaveBeenCalled();
    const after = await db.concordOutbox.get(row.id);
    expect(after?.status).toBe("failed");
    expect(after?.lastError).toMatch(/waiting for your posting key/i);
    // Retried later, never dropped for good: the key may arrive, or the
    // channel reopen.
    expect(after?.nextAttemptAt).not.toBe(OUTBOX_NEVER);
  });
});

describe("draining to a writer address (CORD-03 §1)", () => {
  afterEach(async () => {
    override.folded = undefined;
    _resetRolesV2ForTests();
    _resetControlMemosForTests();
    await db.concordWriterKeys.clear();
  });

  it("sends a queued post at the writer address once the key and certificate are held", async () => {
    const writerSecret = new Uint8Array(32).fill(0x41);
    const writer = writerGroupKey(writerSecret, channelId, 1).pk;
    const certifierSk = new Uint8Array(32).fill(0x42);
    const certifier = bytesToHex(schnorr.getPublicKey(certifierSk));
    const c = v2Community({ cid: communityId });
    const at = (Math.floor(Date.now() / 1000) - 120) * 1000;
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
      ...writersChain(c, channelId, [
        { at, epoch: 1, writer, root: 0, by: c.owner.pk, certifier },
      ]),
    ]);
    await prepareControlFold(events, c.cid);
    override.folded = foldControlState(
      events,
      c.cid,
      c.owner.pk,
      undefined,
      undefined,
      true,
      { root, rootEpoch: 0n },
    );
    const channelIdHex = bytesToHex(channelId);
    const idHex = bytesToHex(communityId);
    await db.concordWriterKeys.put({
      pubkey,
      idHex,
      channelIdHex,
      kind: "writer",
      epoch: 1,
      keyPubkey: writer,
      secret: bytesToHex(writerSecret),
      certificate: bytesToHex(
        schnorr.sign(
          hexToBytes(
            writerCertificateId(idHex, channelIdHex, 1, pubkey, certifier),
          ),
          certifierSk,
        ),
      ),
      deliverer: "aa".repeat(32),
      updatedAt: Date.now(),
    });
    const row = await queue();
    await drainOutbox(NOW);

    expect(published).toHaveBeenCalledTimes(1);
    const wrap = (published.mock.calls[0] as unknown[])[1] as {
      pubkey: string;
    } & Parameters<typeof openWrap>[0];
    expect(wrap.pubkey).toBe(writer);
    const opened = openWrap(wrap, {
      pk: writer,
      convKey: channel().current.group.convKey,
      restricted: true,
    });
    expect(opened.tags).toContainEqual(["wepoch", "1"]);
    expect(opened.tags.some((t) => t[0] === "wcert")).toBe(true);
    expect(await db.concordOutbox.get(row.id)).toBeUndefined();
  });
});

describe("reading the outbox", () => {
  it("answers with this account's rows in this channel, oldest first", async () => {
    await queue({ content: "second", createdAt: NOW });
    await queue({ content: "first", createdAt: NOW - 10 });
    await queue({ pubkey: "ff".repeat(32), content: "someone else's" });
    await queue({ channel: "ee".repeat(32), content: "another channel" });

    const rows = await outboxForChannel(idHex, channelIdHex, pubkey);
    expect(rows.map((r) => r.content)).toEqual(["first", "second"]);
  });
});

describe("a drain that fires while the adapter's own attempt is still open", () => {
  const conversation = {
    id: `${idHex}:${channelIdHex}`,
    type: "group",
    protocol: "concord",
    title: "general",
    participants: [],
    unreadCount: 0,
  } as unknown as import("@/types/chat").Conversation;

  it("does not send the same message twice", async () => {
    // The window is real: the adapter publishes the first attempt in the
    // background for up to the publish timeout, and a drain fires whenever a
    // relay round comes back or another row is retried. The queued row is due,
    // and the dedupe pre-check cannot help — the wrap has not been accepted
    // yet — so an unclaimed row is rebuilt under a NEW rumor id and published
    // a second time. Both copies land, and nothing afterwards can tell they
    // were one message.
    let accept: (() => void) | undefined;
    published.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve({ accepted: ["wss://x"], rejected: [] });
        }),
    );

    const adapter = new ConcordAdapter();
    await adapter.sendMessage(conversation, "exactly once");
    expect(published).toHaveBeenCalledTimes(1);

    await drainOutbox(NOW);
    expect(published).toHaveBeenCalledTimes(1);

    accept?.();
    await adapter._settleSends();
    expect(await db.concordRumors.count()).toBe(1);
    expect(await db.concordOutbox.count()).toBe(0);
  });
});

/**
 * A private zap (CORD.md) rides the same outbox as a message, because by the
 * time it is queued the sats are already gone: a refused publish has to be
 * retried, not surrendered. What the drain must not do is mistake it for
 * anything else — the proof and the target both live in `extraTags`.
 */
describe("a queued private zap", () => {
  const conversation = {
    id: `${idHex}:${channelIdHex}`,
    type: "group",
    protocol: "concord",
    title: "general",
    participants: [],
    unreadCount: 0,
  } as unknown as import("@/types/chat").Conversation;

  const PREIMAGE = "11".repeat(32);
  const TARGET = "ef".repeat(32);

  /** A zap of 21 sats on a stored message, queued as `sendZap` leaves it. */
  async function queueZap() {
    return queue({
      kind: KIND_ZAP,
      content: "nice",
      extraTags: zapRumorTags({
        targetId: TARGET,
        targetKind: KIND_MESSAGE,
        recipient: "aa".repeat(32),
        amountMsats: 21_000,
        bolt11: "lnbc210n1p",
        preimage: PREIMAGE,
      }),
    });
  }

  it("drains into a kind-9735 rumor carrying its proof and target", async () => {
    await queueZap();
    await drainOutbox(NOW);

    const [stored] = await db.concordRumors.toArray();
    expect(stored.kind).toBe(KIND_ZAP);
    expect(stored.content).toBe("nice");
    const tag = (name: string) =>
      stored.tags.find(([n]: string[]) => n === name)?.[1];
    expect(tag("e")).toBe(TARGET);
    expect(tag("preimage")).toBe(PREIMAGE);
    expect(tag("amount")).toBe("21000");
    expect(tag("bolt11")).toBe("lnbc210n1p");
    // A zap is not a threaded reply: NIP-22 root tags here would make every
    // other client render it as a comment on the message.
    expect(
      stored.tags.some(([n]: string[]) => ["K", "E", "P"].includes(n)),
    ).toBe(false);
    // And the binding tags every chat rumor carries are still there.
    expect(tag("channel")).toBe(channelIdHex);
    expect(tag("epoch")).toBe("0");
  });

  it("keeps the proof queued when no relay took it", async () => {
    published.mockRejectedValueOnce(
      new Error("No relay accepted the message."),
    );
    const row = await queueZap();
    await drainOutbox(NOW);

    const after = await db.concordOutbox.get(row.id);
    expect(after?.status).toBe("failed");
    // The payment settled; losing this row would lose the only record of it.
    expect(after?.extraTags?.some(([n]) => n === "preimage")).toBe(true);
  });

  it("publishes and stores it through the adapter, target resolved", async () => {
    await writeChatRumors(
      idHex,
      [
        {
          rumorId: TARGET,
          author: "aa".repeat(32),
          kind: KIND_MESSAGE,
          content: "zap me",
          tags: [],
          ms: NOW * 1000,
          createdAt: NOW,
          channel: channelIdHex,
        },
        // Clocked at the row: the write refuses a rumor dated more than an hour
        // ahead of its clock (CORD-03 §3), and NOW is a fixed future instant.
      ],
      NOW,
    );

    const adapter = new ConcordAdapter();
    await adapter.sendZap(conversation, TARGET, {
      amountMsats: 21_000,
      bolt11: "lnbc210n1p",
      preimage: PREIMAGE,
      comment: "nice",
    });

    expect(published).toHaveBeenCalledTimes(1);
    expect(await db.concordOutbox.count()).toBe(0);
    const zap = (await db.concordRumors.toArray()).find((r) => r.id !== TARGET);
    expect(zap?.tags.find(([n]: string[]) => n === "p")?.[1]).toBe(
      "aa".repeat(32),
    );
    expect(zap?.tags.find(([n]: string[]) => n === "k")?.[1]).toBe(
      String(KIND_MESSAGE),
    );
  });

  it("carries the comment's custom emoji into the rumor", async () => {
    await writeChatRumors(
      idHex,
      [
        {
          rumorId: TARGET,
          author: "aa".repeat(32),
          kind: KIND_MESSAGE,
          content: "zap me",
          tags: [],
          ms: NOW * 1000,
          createdAt: NOW,
          channel: channelIdHex,
        },
        // Clocked at the row: the write refuses a rumor dated more than an hour
        // ahead of its clock (CORD-03 §3), and NOW is a fixed future instant.
      ],
      NOW,
    );

    const adapter = new ConcordAdapter();
    await adapter.sendZap(conversation, TARGET, {
      amountMsats: 21_000,
      bolt11: "lnbc210n1p",
      preimage: PREIMAGE,
      comment: ":pepe:",
      emojiTags: [{ shortcode: "pepe", url: "https://example.com/pepe.png" }],
    });

    const zap = (await db.concordRumors.toArray()).find((r) => r.id !== TARGET);
    expect(zap?.tags).toContainEqual([
      "emoji",
      "pepe",
      "https://example.com/pepe.png",
    ]);
  });

  it("refuses a zap with no payment proof", async () => {
    const adapter = new ConcordAdapter();
    await expect(
      adapter.sendZap(conversation, TARGET, {
        amountMsats: 21_000,
        bolt11: "lnbc210n1p",
        preimage: "",
        comment: "",
      }),
    ).rejects.toThrow(/payment proof/i);
    expect(published).not.toHaveBeenCalled();
  });
});
