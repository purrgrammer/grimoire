/**
 * Presence over a real socket.
 *
 * Everything here is a property a pure test cannot demonstrate: that an
 * ephemeral wrap reaches a listener at all (nothing else in grimoire subscribes
 * to 21059), that the REQ is refcounted rather than one-per-watcher, that a
 * heartbeat from a foreign channel is dropped, and — the load-bearing one — that
 * none of this reaches Dexie. A stored heartbeat would outlive the call it
 * described and file itself as a chat rumor.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools";

import { voiceKeysOf } from "@/lib/concord/channels";
import {
  bytesToHex,
  channelGroupKey,
  random32,
  type GroupKey,
} from "@/lib/concord/derive";
import type { VoiceDirective } from "@/lib/concord/call-moderation";
import {
  KIND_SEAL_ENCRYPTED,
  KIND_VOICE_DIRECTIVE,
  KIND_VOICE_PRESENCE,
} from "@/lib/concord/kinds";
import { buildRumor, sealRumor, wrapSeal } from "@/lib/concord/stream";
import type { Channel } from "@/lib/concord/types";
import { VOICE_STALE_MS, type VoicePresenceFold } from "@/lib/concord/voice";
import {
  _configureEphemeralForTests,
  _liveAddressesForTests,
  _resetEphemeralForTests,
} from "@/services/concord-ephemeral";
import {
  clearVoicePresence,
  publishPresence,
  voicePresenceOf,
  watchChannelVoice,
} from "@/services/concord-presence";
import db from "@/services/db";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";

const root = random32();
const channelId = random32();
const CHANNEL = bytesToHex(channelId);
const chatKey = channelGroupKey(root, channelId, 0n);

const channel: Channel = {
  id: channelId,
  idHex: CHANNEL,
  name: "#general",
  isPrivate: false,
  repositories: [],
  streams: [{ epoch: 0n, group: chatKey }],
  current: { epoch: 0n, group: chatKey },
  voice: voiceKeysOf(root, channelId, 0n),
};

const memberSk = generateSecretKey();
const MEMBER = getPublicKey(memberSk);
const signer = {
  signEvent: async (template: Parameters<typeof finalizeEvent>[0]) =>
    finalizeEvent(template, memberSk),
};

/** A real presence wrap: 23313 rumor, encrypted seal, EPHEMERAL 21059 wrap. */
async function presenceWrap(opts: {
  status: "joined" | "left";
  identity?: string;
  broker?: string;
  sk?: Uint8Array;
  channelIdHex?: string;
  stream?: GroupKey;
  ms?: number;
  /** Wrap at this writer address (signed by it, under the read key). */
  writer?: { pk: string; sk: Uint8Array; epoch: number };
  /** Replace identity/broker with these (an iroh joined, §4 Transports). */
  transportTags?: string[][];
  extraTags?: string[][];
}): Promise<NostrEvent> {
  const sk = opts.sk ?? memberSk;
  const stream = opts.stream ?? chatKey;
  const tags: string[][] = [
    ["channel", opts.channelIdHex ?? CHANNEL],
    ["epoch", "0"],
  ];
  if (opts.writer) tags.push(["wepoch", String(opts.writer.epoch)]);
  if (opts.status === "joined" && opts.transportTags) {
    tags.push(...opts.transportTags);
  } else if (opts.status === "joined") {
    tags.push(["identity", opts.identity ?? "PA-1"]);
    if (opts.broker) tags.push(["broker", opts.broker]);
  }
  tags.push(...(opts.extraTags ?? []));
  const rumor = buildRumor({
    kind: KIND_VOICE_PRESENCE,
    content: opts.status,
    tags,
    pubkey: getPublicKey(sk),
    ms: opts.ms ?? Date.now(),
  });
  const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, stream, {
    signEvent: async (template) => finalizeEvent(template, sk),
  });
  return wrapSeal(
    seal,
    opts.writer
      ? ({
          pk: opts.writer.pk,
          sk: opts.writer.sk,
          convKey: stream.convKey,
        } as GroupKey)
      : stream,
    { ephemeral: true },
  );
}

/**
 * Wait for the relay to have ACCEPTED the REQ. `_liveAddressesForTests` only
 * says the client opened one; an event pushed before the relay registered the
 * subscription is lost outright, because nothing about 21059 is stored.
 */
async function live(): Promise<void> {
  await until(() => relay.reqCount() > 0);
  await new Promise((r) => setTimeout(r, 50));
}

/** Wait until `check` holds, or fail — presence has no completion signal. */
async function until(check: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out waiting for presence");
}

let relay: MockRelay;

beforeEach(async () => {
  relay = await startMockRelay({ kind: "normal" });
});

afterEach(async () => {
  clearVoicePresence();
  _resetEphemeralForTests();
  await relay.close();
  vi.restoreAllMocks();
});

describe("watchChannelVoice", () => {
  it("folds a joined that arrives live on the ephemeral wrap", async () => {
    let fold: VoicePresenceFold = { present: [], claims: new Map() };
    const stop = watchChannelVoice([relay.url], channel, {
      onFold: (next) => {
        fold = next;
      },
    });
    await live();

    relay.push(
      await presenceWrap({
        status: "joined",
        identity: "PA-1",
        broker: "https://b.example",
      }),
    );
    await until(() => fold.present.length === 1);

    expect(fold.present[0]).toMatchObject({
      author: MEMBER,
      identity: "PA-1",
      broker: "https://b.example",
    });
    stop();
  });

  it("drops a member on their `left`", async () => {
    let fold: VoicePresenceFold = { present: [], claims: new Map() };
    const stop = watchChannelVoice([relay.url], channel, {
      onFold: (next) => {
        fold = next;
      },
    });
    await live();

    relay.push(await presenceWrap({ status: "joined", ms: Date.now() }));
    await until(() => fold.present.length === 1);
    relay.push(await presenceWrap({ status: "left", ms: Date.now() + 1 }));
    await until(() => fold.present.length === 0);
    stop();
  });

  it("refuses a heartbeat bound to another channel", async () => {
    // The wrap opens — it is sealed under this channel's key — but its binding
    // names a different channel, so a keyholder cannot splice one member's
    // presence into a room they never claimed.
    let folds = 0;
    let fold: VoicePresenceFold = { present: [], claims: new Map() };
    const stop = watchChannelVoice([relay.url], channel, {
      onFold: (next) => {
        folds += 1;
        fold = next;
      },
    });
    await live();

    relay.push(
      await presenceWrap({
        status: "joined",
        channelIdHex: bytesToHex(random32()),
      }),
    );
    // Give it room to be wrongly accepted.
    await new Promise((r) => setTimeout(r, 200));
    expect(fold.present).toHaveLength(0);
    expect(folds).toBe(1); // the seeded empty fold, and nothing since
    stop();
  });

  it("writes nothing to the rumor store", async () => {
    // The whole reason this bypasses `concord-wire-ingest`: an ephemeral wrap
    // filed as a rumor would outlive the call it described.
    const before = await db.concordRumors.count();
    const stop = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    await live();
    relay.push(await presenceWrap({ status: "joined" }));
    await new Promise((r) => setTimeout(r, 200));
    expect(await db.concordRumors.count()).toBe(before);
    stop();
  });

  it("shares one REQ across watchers and closes it with the last", async () => {
    const first = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    const second = watchChannelVoice([relay.url], channel, {
      onFold: () => {},
    });
    await live();
    const reqs = relay.reqCount();

    first();
    await new Promise((r) => setTimeout(r, 150));
    // Still one watcher: the subscription stays, and nothing was re-issued.
    expect(_liveAddressesForTests(relay.url)).toHaveLength(1);
    expect(relay.reqCount()).toBe(reqs);

    second();
    await until(() => _liveAddressesForTests(relay.url).length === 0);
  });

  it("seeds a fresh watcher from what an earlier one learned", async () => {
    // Presence is never stored, so a cold watcher would otherwise be blind for
    // a full heartbeat — which inside a call means silent tiles.
    const stop = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    await live();
    relay.push(await presenceWrap({ status: "joined", identity: "PA-9" }));

    let seeded: VoicePresenceFold | undefined;
    await until(() => {
      const probe = watchChannelVoice([relay.url], channel, {
        onFold: (f) => {
          seeded ??= f;
        },
      });
      probe();
      const got = seeded?.present.length === 1;
      if (!got) seeded = undefined;
      return got;
    });
    expect(seeded?.present[0].identity).toBe("PA-9");
    stop();
  });
});

describe("a Writers ledger's presence judge (CORD-03 §1 Locked)", () => {
  it("counts no presence the ledger doesn't stand behind", async () => {
    let fold: VoicePresenceFold = { present: [], claims: new Map() };
    const locked: Channel = { ...channel, presenceStands: () => false };
    const stop = watchChannelVoice([relay.url], locked, {
      onFold: (next) => {
        fold = next;
      },
    });
    await live();
    relay.push(await presenceWrap({ status: "joined" }));
    await new Promise((r) => setTimeout(r, 300));
    expect(fold.present).toEqual([]);
    stop();
  });

  it("judges by the newest channel view while an older watch holds the REQ (review of #485)", async () => {
    let fold: VoicePresenceFold = { present: [], claims: new Map() };
    // The call holds the channel as it was Locked...
    const stopOld = watchChannelVoice(
      [relay.url],
      { ...channel, presenceStands: () => false },
      {},
    );
    // ...then the ledger reopens it and the sidebar watches the new view.
    const stopNew = watchChannelVoice(
      [relay.url],
      { ...channel },
      {
        onFold: (next) => {
          fold = next;
        },
      },
    );
    await live();
    relay.push(await presenceWrap({ status: "joined" }));
    await until(() => fold.present.length === 1);
    expect(fold.present[0].author).toBe(MEMBER);
    stopNew();
    stopOld();
  });
});

describe("the retained memory", () => {
  it("re-folds against the clock before seeding, so a dead call is not shown", async () => {
    // The memory is deliberately kept after the last watcher leaves, and the
    // decay interval leaves with it. Emitting the stored fold verbatim would
    // show an hours-old call — badges in the sidebar, names in the roster, and
    // channels popping out of collapsed groups — until the first decay tick.
    const stop = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    await live();
    relay.push(await presenceWrap({ status: "joined", identity: "PA-ghost" }));
    await until(() => voicePresenceOf(chatKey.pk).present.length === 1);
    stop();

    const realNow = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(realNow + VOICE_STALE_MS + 1_000);
    let seeded: VoicePresenceFold | undefined;
    const probe = watchChannelVoice([relay.url], channel, {
      onFold: (f) => {
        seeded ??= f;
      },
    });
    probe();
    expect(seeded?.present).toHaveLength(0);
  });
});

describe("CORD-07 §4 timing, over the wire", () => {
  it("shows a member whose clock runs behind, timed from arrival", async () => {
    // Stamped 2 minutes behind our clock, arriving now: the old stamp-based
    // staleness aged them out on arrival.
    const stop = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    await live();
    relay.push(
      await presenceWrap({
        status: "joined",
        identity: "PA-slow",
        ms: Date.now() - 120_000,
      }),
    );
    await until(() => voicePresenceOf(chatKey.pk).present.length === 1);
    stop();
  });

  it("drops a replay more than 5 minutes behind and one 60s ahead", async () => {
    const stop = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    await live();
    const other = generateSecretKey();
    relay.push(
      await presenceWrap({
        status: "joined",
        identity: "PA-replay",
        ms: Date.now() - 301_000,
      }),
    );
    relay.push(
      await presenceWrap({
        status: "joined",
        identity: "PA-future",
        sk: other,
        ms: Date.now() + 61_000,
      }),
    );
    // A third, in-window one proves the two above were read and refused.
    relay.push(
      await presenceWrap({
        status: "joined",
        identity: "PA-now",
        sk: generateSecretKey(),
      }),
    );
    await until(() => voicePresenceOf(chatKey.pk).present.length === 1);
    expect(voicePresenceOf(chatKey.pk).present[0].identity).toBe("PA-now");
    stop();
  });

  it("an equal-ms presence changes nothing, whatever its rumor id", async () => {
    const stop = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    await live();
    const ms = Date.now();
    relay.push(await presenceWrap({ status: "joined", identity: "PA-a", ms }));
    await until(() => voicePresenceOf(chatKey.pk).present.length === 1);
    // Several same-ms rivals: rumor ids are random, so at least one sorts
    // lower than the held one's. None may replace it.
    for (let i = 0; i < 6; i++) {
      relay.push(
        await presenceWrap({ status: "joined", identity: `PA-b${i}`, ms }),
      );
    }
    relay.push(
      await presenceWrap({
        status: "joined",
        identity: "PA-marker",
        sk: generateSecretKey(),
      }),
    );
    await until(() => voicePresenceOf(chatKey.pk).present.length === 2);
    const mine = voicePresenceOf(chatKey.pk).present.find(
      (p) => p.author === MEMBER,
    );
    expect(mine?.identity).toBe("PA-a");
    stop();
  });

  it("keeps an iroh member as in the call elsewhere, with muted/video", async () => {
    const stop = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    await live();
    relay.push(
      await presenceWrap({
        status: "joined",
        transportTags: [
          ["transport", "iroh"],
          ["endpoint", "AB".repeat(32)],
        ],
        extraTags: [["deafened"], ["video", "camera"]],
      }),
    );
    await until(
      () => (voicePresenceOf(chatKey.pk).elsewhere ?? []).length === 1,
    );
    const fold = voicePresenceOf(chatKey.pk);
    expect(fold.present).toHaveLength(0);
    expect(fold.elsewhere?.[0]).toMatchObject({
      author: MEMBER,
      transport: "iroh",
      endpoint: "ab".repeat(32),
      muted: true,
      deafened: true,
      video: ["camera"],
    });
    stop();
  });
});

describe("voice directives (CORD-07 §7), over the wire", () => {
  async function directiveWrap(
    tags: string[][],
    opts: { ms?: number; channelIdHex?: string } = {},
  ): Promise<NostrEvent> {
    const rumor = buildRumor({
      kind: KIND_VOICE_DIRECTIVE,
      content: "",
      tags: [
        ["channel", opts.channelIdHex ?? CHANNEL],
        ["epoch", "0"],
        ...tags,
      ],
      pubkey: MEMBER,
      ms: opts.ms ?? Date.now(),
    });
    const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, chatKey, signer);
    return wrapSeal(seal, chatKey, { ephemeral: true });
  }

  it("delivers a well-formed directive once; drops malformed, foreign and stale ones", async () => {
    const got: VoiceDirective[] = [];
    const stop = watchChannelVoice([relay.url], channel, {
      onDirective: (d) => got.push(d),
    });
    await live();
    const target = "c".repeat(64);
    relay.push(
      await directiveWrap([
        ["p", target],
        ["do", "mute"],
        ["do", "mute"],
      ]),
    );
    relay.push(
      await directiveWrap([
        ["p", target],
        ["do", "move"],
      ]),
    );
    relay.push(
      await directiveWrap(
        [
          ["p", target],
          ["do", "mute"],
        ],
        {
          channelIdHex: "f".repeat(64),
        },
      ),
    );
    relay.push(
      await directiveWrap(
        [
          ["p", target],
          ["do", "mute"],
        ],
        {
          ms: Date.now() - 301_000,
        },
      ),
    );
    const good = await directiveWrap([
      ["p", target],
      ["do", "deafen"],
    ]);
    relay.push(good);
    relay.push(good);
    await until(() => got.length >= 1);
    await new Promise((r) => setTimeout(r, 150));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ author: MEMBER, target, verb: "deafen" });
    // Directives are not presence: nobody appears in the call.
    expect(voicePresenceOf(chatKey.pk).present).toHaveLength(0);
    stop();
  });

  it("stamps a member's stay start on their first joined, and keeps it", async () => {
    const stop = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    await live();
    const ms = Date.now() - 2_000;
    relay.push(await presenceWrap({ status: "joined", identity: "PA-s", ms }));
    await until(() => voicePresenceOf(chatKey.pk).present.length === 1);
    expect(voicePresenceOf(chatKey.pk).present[0].since).toBe(ms);
    relay.push(
      await presenceWrap({
        status: "joined",
        identity: "PA-s",
        ms: ms + 1_000,
        extraTags: [["hand", "1"]],
      }),
    );
    await until(() => voicePresenceOf(chatKey.pk).present[0].hand);
    expect(voicePresenceOf(chatKey.pk).present[0].since).toBe(ms);
    stop();
  });
});

describe("the reconnect loop", () => {
  it("backs off a relay that ends the stream right after EOSE", async () => {
    // An ephemeral filter matches nothing stored, so EOSE arrives instantly and
    // always. Treating it as progress would reset the backoff every cycle and
    // pin this at one REQ per second per relay, for the session, silently.
    await relay.close();
    relay = await startMockRelay({ kind: "close-after-eose" });
    _configureEphemeralForTests({ retryBaseMs: 40, healthyRoundMs: 60_000 });

    const stop = watchChannelVoice([relay.url], channel, { onFold: () => {} });
    await until(() => relay.reqCount() > 0);
    await new Promise((r) => setTimeout(r, 1_200));
    stop();

    // Geometric from 40ms inside ~1.2s is ≈5 attempts; a defeated backoff would
    // be ≈30. The bound is loose on purpose — what is under test is that the
    // delay GROWS, not its exact value.
    expect(relay.reqCount()).toBeLessThan(12);
    expect(relay.reqCount()).toBeGreaterThan(1);
  });
});

describe("publishPresence", () => {
  it("publishes an EPHEMERAL wrap the relay is not asked to store", async () => {
    await publishPresence({
      relays: [relay.url],
      channel,
      pubkey: MEMBER,
      signer,
      status: "joined",
      identity: "PA-1",
      broker: "https://b.example",
    });
    const [wrap] = relay.accepted();
    expect(wrap).toBeDefined();
    // 21059, not 1059: relays MUST NOT store it (CORD-02 Appendix B).
    expect(wrap.kind).toBe(21059);
    expect(wrap.pubkey).toBe(chatKey.pk);
  });

  it("round-trips through a watcher as our own presence", async () => {
    let fold: VoicePresenceFold = { present: [], claims: new Map() };
    const stop = watchChannelVoice([relay.url], channel, {
      onFold: (next) => {
        fold = next;
      },
    });
    await live();

    await publishPresence({
      relays: [relay.url],
      channel,
      pubkey: MEMBER,
      signer,
      status: "joined",
      identity: "PA-self",
      broker: "https://b.example",
      hand: true,
    });
    // The mock accepts an EVENT but does not fan it out to open subscriptions
    // the way a real relay does, so the echo is replayed by hand — what is
    // under test is that our own heartbeat decodes as our own presence,
    // hand included.
    relay.push(relay.accepted()[0]);
    await until(() => fold.present.length === 1);
    expect(fold.present[0]).toMatchObject({
      author: MEMBER,
      identity: "PA-self",
      hand: true,
    });
    stop();
  });
});

describe("presence in a Locked window (CORD-03 §1)", () => {
  const writerSk = generateSecretKey();
  const writer = { pk: getPublicKey(writerSk), sk: writerSk, epoch: 1 };
  const lockedView = (stands: Channel["presenceStands"]): Channel => ({
    ...channel,
    writers: [{ epoch: 1, pk: writer.pk, live: true }],
    readQuiet: { live: true, spans: [] },
    presenceStands: stands,
  });

  it("announces nothing at the read address while the live window is Locked", async () => {
    await publishPresence({
      relays: [relay.url],
      channel: lockedView(() => true),
      pubkey: MEMBER,
      signer,
      status: "joined",
      identity: "PA-1",
    });
    await publishPresence({
      relays: [relay.url],
      channel: lockedView(() => true),
      pubkey: MEMBER,
      signer,
      status: "left",
    });
    expect(relay.accepted()).toEqual([]);
  });

  it("listens at the writer address and counts what its judge stands", async () => {
    let fold: VoicePresenceFold = { present: [], claims: new Map() };
    const seen: Array<string | undefined> = [];
    const stop = watchChannelVoice(
      [relay.url],
      lockedView((_author, _ms, at) => {
        seen.push(at?.writerAddress);
        return at?.writerAddress === writer.pk;
      }),
      {
        onFold: (next) => {
          fold = next;
        },
      },
    );
    await live();
    expect(_liveAddressesForTests(relay.url)).toContain(writer.pk);
    relay.push(await presenceWrap({ status: "joined", writer }));
    await until(() => fold.present.length === 1);
    expect(fold.present[0].author).toBe(MEMBER);
    expect(seen).toContain(writer.pk);
    stop();
  });

  it("drops writer-address presence its judge refuses, or with the wrong wepoch", async () => {
    let fold: VoicePresenceFold = { present: [], claims: new Map() };
    const stop = watchChannelVoice(
      [relay.url],
      lockedView((_a, _m, at) => at === undefined),
      {
        onFold: (next) => {
          fold = next;
        },
      },
    );
    await live();
    relay.push(await presenceWrap({ status: "joined", writer }));
    relay.push(
      await presenceWrap({ status: "joined", writer: { ...writer, epoch: 2 } }),
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(fold.present).toEqual([]);
    stop();
  });

  it("re-subscribes when a newer view locks the channel", async () => {
    const stopOpen = watchChannelVoice([relay.url], channel, {});
    await live();
    expect(_liveAddressesForTests(relay.url)).not.toContain(writer.pk);
    const stopLocked = watchChannelVoice(
      [relay.url],
      lockedView(() => true),
      {},
    );
    await until(() => _liveAddressesForTests(relay.url).includes(writer.pk));
    stopLocked();
    stopOpen();
  });
});
