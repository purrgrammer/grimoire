/**
 * CORD-03 §1 "Sealed history", read end to end: a Locked run's seal on the
 * Writers ledger, its pages (kind 3321) served by a mock relay, and the
 * timeline below `until` holding exactly what the chain names.
 *
 * Uses only the reader's public surface (`syncChannel`, `foldTimeline`,
 * `chatModerationOf`, `writerContextOf`), so these run against a build without
 * a seal-page reader too, and fail there: by date, a backdated wrap below
 * `until` comes through. Everything is minted from the spec with throwaway
 * keys (`src/test/concord-roles-v2.ts`); the only relay is `startMockRelay`.
 */

import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools";
import { RelayPool } from "applesauce-relay";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} from "./control";
import { channelsView } from "./channels";
import {
  _resetChatDecodeForTests,
  chatModerationOf,
  foldTimeline,
  writerContextOf,
  type OpenedChat,
} from "./chat";
import { bytesToHex, random32, writerGroupKey, type GroupKey } from "./derive";
import { KIND_MESSAGE, KIND_SEAL_ENCRYPTED } from "./kinds";
import { _resetRolesV2ForTests } from "./roles-v2";
import {
  buildRumor,
  channelBindingTags,
  sealRumor,
  wrapSeal,
  type OpenedEvent,
} from "./stream";
import type { Channel, Community } from "./types";
import { syncChannel } from "@/services/concord-channel-sync";
import { queryChannelRumors } from "@/services/concord-rumor-store";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import {
  actor,
  EVERYONE_DEFAULTS,
  v2Community,
  writersChain,
  type Actor,
  type V2Community,
} from "@/test/concord-roles-v2";

const MIN = 60_000;
const KIND_SEAL_PAGE = 3321;

beforeAll(async () => {
  const c = v2Community();
  await prepareControlFold(openControlEditions(base(c, random32())), c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
  _resetChatDecodeForTests();
});

let relay: MockRelay | undefined;
let pool: RelayPool | undefined;
afterEach(async () => {
  pool?.close?.();
  await relay?.close();
  relay = undefined;
  pool = undefined;
});

function base(c: V2Community, channel: Uint8Array): OpenedEvent[] {
  return [
    c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    }).event,
    c.edition({
      vsk: "2",
      eid: channel,
      content: { name: "announcements", private: false },
      by: c.owner,
    }).event,
  ];
}

function communityOf(c: V2Community, relays: string[]): Community {
  return {
    id: c.cid,
    idHex: c.cidHex,
    owner: c.owner.pk,
    ownerSalt: random32(),
    root: c.root,
    rootEpoch: 0n,
    heldRoots: [{ epoch: 0n, key: c.root }],
    privateChannels: [],
    relays,
    name: "Test",
  };
}

/** A Channel's keys before its ledger exists: the read plane at root 0. */
function plane(c: V2Community, ch: Uint8Array): Channel {
  const community = communityOf(c, []);
  const folded = foldControlState(
    openControlEditions(base(c, ch)),
    c.cid,
    c.owner.pk,
    undefined,
    undefined,
    true,
    community,
  );
  return channelsView(community, folded).find(
    (x) => x.idHex === bytesToHex(ch),
  )!;
}

/** A read-address chat wrap by `author`, dated `ms` (rumor and wrap). */
async function chat(
  channel: Channel,
  author: Actor,
  ms: number,
  content: string,
  signer: GroupKey = channel.streams[0].group as GroupKey,
): Promise<NostrEvent> {
  const read = channel.streams[0].group as GroupKey;
  const rumor = buildRumor({
    kind: KIND_MESSAGE,
    content,
    tags: channelBindingTags(channel.idHex, 0n),
    pubkey: author.pk,
    ms,
  });
  const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, read, {
    signEvent: async (t) => finalizeEvent(t, author.sk),
  });
  return redated(wrapSeal(seal, signer), ms, signer.sk);
}

/** A seal page (kind 3321) listing `ids`, riding the read plane. */
async function page(
  channel: Channel,
  sealer: Actor,
  until: number,
  body: {
    ids: string[];
    range: [number, number];
    next: [string, number] | null;
  },
  opts: { kind?: number; channelIdHex?: string; signer?: GroupKey } = {},
): Promise<NostrEvent> {
  const read = channel.streams[0].group as GroupKey;
  const rumor = buildRumor({
    kind: opts.kind ?? KIND_SEAL_PAGE,
    content: JSON.stringify({ ...body, ids: body.ids.join("") }),
    tags: [
      ...channelBindingTags(opts.channelIdHex ?? channel.idHex, 0n),
      ["p", getPublicKey(generateSecretKey())],
    ],
    pubkey: sealer.pk,
    // "dated one millisecond below where the seal reaches"
    ms: until - 1,
  });
  const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, read, {
    signEvent: async (t) => finalizeEvent(t, sealer.sk),
  });
  const signer = opts.signer ?? read;
  return redated(wrapSeal(seal, signer), until - 1, signer.sk);
}

function redated(ev: NostrEvent, ms: number, sk: Uint8Array): NostrEvent {
  return finalizeEvent(
    {
      kind: ev.kind,
      content: ev.content,
      tags: ev.tags,
      created_at: Math.floor(ms / 1000),
    },
    sk,
  );
}

/**
 * A Channel Locked 30 minutes ago, sealed up to `run + 10 min` with `seal`
 * pointing at `first` (or none).
 */
function sealedLocked(
  c: V2Community,
  ch: Uint8Array,
  run: number,
  first: { page: string | null; count: number },
  relays: string[],
) {
  const writer = writerGroupKey(random32(), ch, 1);
  const certifier = actor();
  const until = run + 10 * MIN;
  const seal = { page: first.page, read: 0, until, run, count: first.count };
  const events = [
    ...base(c, ch),
    ...writersChain(
      c,
      ch,
      [
        {
          at: run,
          epoch: 1,
          writer: writer.pk,
          root: 0,
          by: c.owner.pk,
          certifier: certifier.pk,
          locked: true,
        },
        { at: until + MIN, sealed: first.count },
      ],
      c.owner,
      (i) => (i === 1 ? { seal } : {}),
    ),
  ];
  const community = communityOf(c, relays);
  const folded = foldControlState(
    openControlEditions(events),
    c.cid,
    c.owner.pk,
    undefined,
    undefined,
    true,
    community,
  );
  const channel = channelsView(community, folded).find(
    (x) => x.idHex === bytesToHex(ch),
  )!;
  return { community, folded, channel, until };
}

async function shown(
  c: V2Community,
  r: ReturnType<typeof sealedLocked>,
): Promise<string[]> {
  const rows = await queryChannelRumors(c.cidHex, r.channel.idHex, {
    limit: 500,
  });
  const opened: OpenedChat[] = rows.map((row) => ({
    ...row,
    channelIdHex: r.channel.idHex,
    epoch: 0n,
  }));
  return foldTimeline(
    opened,
    chatModerationOf(
      r.folded,
      c.cid,
      r.channel.idHex,
      undefined,
      undefined,
      writerContextOf(r.community),
    ),
  ).messages.map((m) => m.content);
}

/** Thirty minutes ago, on a whole second. */
const runStart = () => (Math.floor(Date.now() / 1000) - 30 * 60) * 1000;

describe("sealed history (CORD-03 §1)", () => {
  it("stands below `until` only what the seal chain names, a page at a time", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const member = actor();
    const intruder = actor();
    const run = runStart();
    const until = run + 10 * MIN;

    // History before the lock, two pages of it, and a backdated wrap a
    // read-key holder dated into it later.
    const old = await chat(keys, member, run - 120 * MIN, "old");
    const recent = await chat(keys, member, run - 5 * MIN, "recent");
    const late = await chat(
      keys,
      member,
      run + 3 * MIN,
      "in the first ten minutes",
    );
    const forged = await chat(keys, intruder, run - 4 * MIN, "backdated");
    const page2 = await page(keys, c.owner, until, {
      ids: [old.id],
      range: [run - 120 * MIN, run - 120 * MIN],
      next: null,
    });
    const page1 = await page(keys, c.owner, until, {
      ids: [late.id, recent.id],
      range: [run - 5 * MIN, run + 3 * MIN],
      next: [page2.id, 0],
    });

    relay = await startMockRelay({
      kind: "paged",
      events: [old, recent, late, forged, page1, page2],
    });
    pool = new RelayPool();
    const r = sealedLocked(c, ch, run, { page: page1.id, count: 3 }, [
      relay.url,
    ]);
    expect(r.channel.readQuiet?.live).toBe(true);

    // First read: the read address by date down to the seal's second, and the
    // first page.
    await syncChannel(r.community, r.channel, { pool });
    expect(await shown(c, r)).toEqual(["recent", "in the first ten minutes"]);

    // Scrolling past the first page's range opens the next one.
    await syncChannel(r.community, r.channel, {
      pool,
      until: Math.floor((run - 5 * MIN) / 1000) - 1,
    });
    expect(await shown(c, r)).toEqual([
      "old",
      "recent",
      "in the first ten minutes",
    ]);
  });

  it("sets aside a backdated wrap a read by date brings from the seal's own second", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const until = run + 10 * MIN;
    // Dated in the seal's last second, just below `until`: relay filters date
    // in whole seconds, so a read by date meets it.
    const edge = await chat(keys, actor(), until - 1, "edge");
    const first = await page(keys, c.owner, until, {
      ids: [],
      range: [run, run],
      next: null,
    });
    relay = await startMockRelay({ kind: "paged", events: [edge, first] });
    pool = new RelayPool();
    const r = sealedLocked(c, ch, run, { page: first.id, count: 0 }, [
      relay.url,
    ]);
    await syncChannel(r.community, r.channel, { pool });
    expect(await shown(c, r)).toEqual([]);
  });

  it("hides history below `until` when the first page is never served", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const before = await chat(keys, actor(), run - 5 * MIN, "before");
    relay = await startMockRelay({ kind: "paged", events: [before] });
    pool = new RelayPool();
    const r = sealedLocked(c, ch, run, { page: "ab".repeat(32), count: 1 }, [
      relay.url,
    ]);
    await syncChannel(r.community, r.channel, {
      pool,
      until: Math.floor(run / 1000),
    });
    expect(await shown(c, r)).toEqual([]);
  });

  it("refuses a page signed by a member who can't vouch, or riding another key", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const until = run + 10 * MIN;
    const msg = await chat(keys, actor(), run - 5 * MIN, "listed");
    const body = {
      ids: [msg.id],
      range: [run - 5 * MIN, run - 5 * MIN] as [number, number],
      next: null,
    };
    const stranger = actor();
    const strangerKey = {
      ...keys.streams[0].group,
      sk: stranger.sk,
      pk: stranger.pk,
    } as GroupKey;
    for (const bad of [
      // Signed by a member holding no MANAGE_CHANNELS.
      await page(keys, actor(), until, body),
      // Wrapped by a key that isn't the plane's.
      await page(keys, c.owner, until, body, { signer: strangerKey }),
      // Not a seal page.
      await page(keys, c.owner, until, body, { kind: KIND_MESSAGE }),
      // Bound to another Channel.
      await page(keys, c.owner, until, body, {
        channelIdHex: bytesToHex(random32()),
      }),
    ]) {
      relay = await startMockRelay({ kind: "paged", events: [msg, bad] });
      pool = new RelayPool();
      const r = sealedLocked(c, ch, run, { page: bad.id, count: 1 }, [
        relay.url,
      ]);
      await syncChannel(r.community, r.channel, {
        pool,
        until: Math.floor(run / 1000),
      });
      expect(await shown(c, r)).toEqual([]);
      pool.close?.();
      await relay.close();
      relay = undefined;
      pool = undefined;
    }
  });

  it("refuses a listed id a relay serves for a wrap it doesn't hash to", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const until = run + 10 * MIN;
    const genuine = await chat(keys, actor(), run - 5 * MIN, "genuine");
    const forged = await chat(keys, actor(), run - 4 * MIN, "forged");
    const first = await page(keys, c.owner, until, {
      ids: [genuine.id],
      range: [run - 5 * MIN, run - 5 * MIN],
      next: null,
    });
    // The relay answers the listed id with someone else's wrap.
    relay = await startMockRelay({
      kind: "paged",
      events: [{ ...forged, id: genuine.id }, first],
    });
    pool = new RelayPool();
    const r = sealedLocked(c, ch, run, { page: first.id, count: 1 }, [
      relay.url,
    ]);
    await syncChannel(r.community, r.channel, { pool });
    expect(await shown(c, r)).toEqual([]);
  });

  it("follows a chain page by page to its end, and stops there", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const until = run + 10 * MIN;
    const a = await chat(keys, actor(), run - 90 * MIN, "a");
    const b = await chat(keys, actor(), run - 60 * MIN, "b");
    const p3 = await page(keys, c.owner, until, {
      ids: [a.id],
      range: [run - 90 * MIN, run - 90 * MIN],
      next: null,
    });
    // A page whose ids no relay serves any more: the walk goes on past it.
    const p2 = await page(keys, c.owner, until, {
      ids: ["cd".repeat(32)],
      range: [run - 70 * MIN, run - 70 * MIN],
      next: [p3.id, 0],
    });
    const p1 = await page(keys, c.owner, until, {
      ids: [b.id],
      range: [run - 60 * MIN, run - 60 * MIN],
      next: [p2.id, 0],
    });
    relay = await startMockRelay({ kind: "paged", events: [a, b, p1, p2, p3] });
    pool = new RelayPool();
    const r = sealedLocked(c, ch, run, { page: p1.id, count: 3 }, [relay.url]);
    await syncChannel(r.community, r.channel, { pool });
    expect(await shown(c, r)).toEqual(["b"]);
    for (let i = 0; i < 3; i++) {
      await syncChannel(r.community, r.channel, {
        pool,
        until: Math.floor((run - 95 * MIN) / 1000),
      });
    }
    expect(await shown(c, r)).toEqual(["a", "b"]);
  });
});

describe("sealed history paging, review of the first cut", () => {
  it("opens the next page from the oldest row's own second, as the viewer asks", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const until = run + 10 * MIN;
    const old = await chat(keys, actor(), run - 120 * MIN, "old");
    const recent = await chat(keys, actor(), run - 5 * MIN, "recent");
    const p2 = await page(keys, c.owner, until, {
      ids: [old.id],
      range: [run - 120 * MIN, run - 120 * MIN],
      next: null,
    });
    const p1 = await page(keys, c.owner, until, {
      ids: [recent.id],
      range: [run - 5 * MIN, run - 5 * MIN],
      next: [p2.id, 0],
    });
    relay = await startMockRelay({
      kind: "paged",
      events: [old, recent, p1, p2],
    });
    pool = new RelayPool();
    const r = sealedLocked(c, ch, run, { page: p1.id, count: 2 }, [relay.url]);
    await syncChannel(r.community, r.channel, { pool });
    expect(await shown(c, r)).toEqual(["recent"]);
    // ChatViewer's `before` is the oldest row's created_at, in seconds.
    await syncChannel(r.community, r.channel, {
      pool,
      until: Math.floor((run - 5 * MIN) / 1000),
    });
    expect(await shown(c, r)).toEqual(["old", "recent"]);
  });

  it("goes on past a page that adds nothing older than the reader holds", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const until = run + 10 * MIN;
    const a = await chat(keys, actor(), run - 90 * MIN, "a");
    const p2 = await page(keys, c.owner, until, {
      ids: [a.id],
      range: [run - 90 * MIN, run - 90 * MIN],
      next: null,
    });
    // The second seal's page: its one id is no longer served.
    const p1 = await page(keys, c.owner, until, {
      ids: ["cd".repeat(32)],
      range: [run + MIN, run + MIN],
      next: [p2.id, 0],
    });
    relay = await startMockRelay({ kind: "paged", events: [a, p1, p2] });
    pool = new RelayPool();
    const r = sealedLocked(c, ch, run, { page: p1.id, count: 2 }, [relay.url]);
    await syncChannel(r.community, r.channel, { pool });
    // The reader scrolls from a row above the page's range: still reaches it.
    await syncChannel(r.community, r.channel, {
      pool,
      until: Math.floor((run + 5 * MIN) / 1000),
    });
    expect(await shown(c, r)).toEqual(["a"]);
  });

  it("doesn't take a page as missing while a relay hasn't answered", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const until = run + 10 * MIN;
    const a = await chat(keys, actor(), run - 5 * MIN, "a");
    const p1 = await page(keys, c.owner, until, {
      ids: [a.id],
      range: [run - 5 * MIN, run - 5 * MIN],
      next: null,
    });
    const empty = await startMockRelay({ kind: "paged", events: [] });
    const gated = await startMockRelay({ kind: "auth-required" });
    relay = await startMockRelay({ kind: "paged", events: [a, p1] });
    pool = new RelayPool();
    try {
      const r = sealedLocked(c, ch, run, { page: p1.id, count: 1 }, [
        empty.url,
        gated.url,
      ]);
      await syncChannel(r.community, r.channel, { pool });
      expect(await shown(c, r)).toEqual([]);
      // The relay that holds it answers on the next read.
      await syncChannel({ ...r.community, relays: [relay.url] }, r.channel, {
        pool,
      });
      expect(await shown(c, r)).toEqual(["a"]);
    } finally {
      await empty.close();
      await gated.close();
    }
  });
});

describe("sealed history paging, second review", () => {
  it("goes on past a page that names only reactions below the reader's oldest row", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const until = run + 10 * MIN;
    const a = await chat(keys, actor(), run - 90 * MIN, "a");
    const recent = await chat(keys, actor(), run - 5 * MIN, "recent");
    // A reaction, dated below `recent`: a seal lists what stands, reactions
    // included, but it is no timeline row.
    const read = keys.streams[0].group as GroupKey;
    const reactor = actor();
    const reaction = redated(
      wrapSeal(
        await sealRumor(
          buildRumor({
            kind: 7,
            content: "+",
            tags: [
              ...channelBindingTags(keys.idHex, 0n),
              ["e", "ee".repeat(32)],
            ],
            pubkey: reactor.pk,
            ms: run - 30 * MIN,
          }),
          KIND_SEAL_ENCRYPTED,
          read,
          { signEvent: async (t) => finalizeEvent(t, reactor.sk) },
        ),
        read,
      ),
      run - 30 * MIN,
      read.sk,
    );
    const p2 = await page(keys, c.owner, until, {
      ids: [a.id],
      range: [run - 90 * MIN, run - 90 * MIN],
      next: null,
    });
    const p1 = await page(keys, c.owner, until, {
      ids: [recent.id, reaction.id],
      range: [run - 30 * MIN, run - 5 * MIN],
      next: [p2.id, 0],
    });
    relay = await startMockRelay({
      kind: "paged",
      events: [a, recent, reaction, p1, p2],
    });
    pool = new RelayPool();
    const r = sealedLocked(c, ch, run, { page: p1.id, count: 3 }, [relay.url]);
    await syncChannel(r.community, r.channel, { pool });
    await syncChannel(r.community, r.channel, {
      pool,
      until: Math.floor((run - 5 * MIN) / 1000),
    });
    expect(await shown(c, r)).toEqual(["a", "recent"]);
  });
});

describe("sealed history paging, a relay that refuses a page's ids", () => {
  it("goes on past a page whose listed fetch every relay CLOSEs", async () => {
    const c = v2Community();
    const ch = random32();
    const keys = plane(c, ch);
    const run = runStart();
    const until = run + 10 * MIN;
    const a = await chat(keys, actor(), run - 90 * MIN, "a");
    const p2 = await page(keys, c.owner, until, {
      ids: [a.id],
      range: [run - 90 * MIN, run - 90 * MIN],
      next: null,
    });
    const p1 = await page(keys, c.owner, until, {
      ids: ["cd".repeat(32), "ce".repeat(32)],
      range: [run - 5 * MIN, run - 4 * MIN],
      next: [p2.id, 0],
    });
    relay = await startMockRelay({
      kind: "paged",
      events: [a, p1, p2],
      maxIds: 1,
    });
    pool = new RelayPool();
    const r = sealedLocked(c, ch, run, { page: p1.id, count: 3 }, [relay.url]);
    for (let i = 0; i < 2; i++) {
      await syncChannel(r.community, r.channel, { pool });
    }
    expect(await shown(c, r)).toEqual(["a"]);
  });
});
