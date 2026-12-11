/**
 * CORD-03 §1 restricted Channels, read end to end: a Writers ledger folded by
 * the library, the writer address it names fetched from a (mock) relay and
 * opened, and each post judged by the ledger.
 *
 * Everything is minted by hand from the spec (`src/test/concord-roles-v2.ts`)
 * with throwaway keys; the only relay is `startMockRelay`.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { finalizeEvent } from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools";
import { RelayPool } from "applesauce-relay";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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
  estimatedWrapBytes,
  foldTimeline,
  HELD_CHANNEL_BYTES,
  openChatBatch,
  writerContextOf,
  type WriterContext,
} from "./chat";
import {
  bytesToHex,
  hexToBytes,
  random32,
  writerGroupKey,
  type GroupKey,
} from "./derive";
import { KIND_MESSAGE, KIND_SEAL_ENCRYPTED } from "./kinds";
import { _resetRolesV2ForTests, writerRouting } from "./roles-v2";
import {
  buildRumor,
  channelBindingTags,
  sealRumor,
  wrapSeal,
  type OpenedEvent,
} from "./stream";
import type { Channel, Community } from "./types";
import { buildWireSpec } from "./wire-spec";
import { inQuietSpan, writerCertificateId } from "./writers";
import { ConcordAdapter } from "@/lib/chat/adapters/concord-adapter";
import { syncChannel } from "@/services/concord-channel-sync";
import {
  channelRumorsSince,
  observedAuthors,
  channelUnreadSummary,
  writeChatRumors,
  writeOpened,
} from "@/services/concord-rumor-store";
import { presenceJudgesOf, rowJudgesOf } from "@/services/concord-writer-judge";
import { communityUnread } from "@/services/concord-reads";
import { controlWriteTouches } from "@/services/concord-channel-resolve";
import db from "@/services/db";
import Dexie, { type ObservabilitySet } from "dexie";
import accountManager from "@/services/accounts";
import type { Conversation } from "@/types/chat";
import { writerDeparturesOf } from "@/services/concord-members";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import {
  actor,
  EVERYONE_DEFAULTS,
  v2Community,
  writersChain,
  type Actor,
  type V2Community,
} from "@/test/concord-roles-v2";

beforeAll(async () => {
  const c = v2Community();
  await prepareControlFold(openControlEditions(base(c, random32())), c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
  _resetChatDecodeForTests();
});

const MIN = 60_000;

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

function communityOf(c: V2Community, relays: string[] = []): Community {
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

interface Restricted {
  c: V2Community;
  community: Community;
  channel: Channel;
  ch: Uint8Array;
  writer: GroupKey;
  certifier: Actor;
  /** When the writer window began (ms). */
  at: number;
}

/** A public Channel restricted 30 minutes ago at writer epoch 1. */
function restricted(relays: string[] = []): Restricted & {
  folded: ReturnType<typeof foldControlState>;
} {
  const c = v2Community();
  const ch = random32();
  const writer = writerGroupKey(random32(), ch, 1);
  const certifier = actor();
  const at = (Math.floor(Date.now() / 1000) - 30 * 60) * 1000;
  const events = [
    ...base(c, ch),
    ...writersChain(c, ch, [
      {
        at,
        epoch: 1,
        writer: writer.pk,
        root: 0,
        by: c.owner.pk,
        certifier: certifier.pk,
      },
    ]),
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
  return { c, community, channel, ch, writer, certifier, at, folded };
}

function cert(r: Restricted, author: string): string {
  return bytesToHex(
    schnorr.sign(
      hexToBytes(
        writerCertificateId(
          r.c.cidHex,
          bytesToHex(r.ch),
          1,
          author,
          r.certifier.pk,
        ),
      ),
      r.certifier.sk,
    ),
  );
}

/**
 * A chat wrap: the author's encrypted seal under the read key, wrapped either
 * at the read address or at the writer address (signed by the writer key,
 * still encrypted under the read key).
 */
async function wrap(
  r: Restricted,
  author: Actor,
  ms: number,
  opts: { writer?: boolean; tags?: string[][]; content?: string } = {},
): Promise<NostrEvent> {
  const read = r.channel.streams[0].group as GroupKey;
  const rumor = buildRumor({
    kind: KIND_MESSAGE,
    content: opts.content ?? "hello",
    tags: [...channelBindingTags(r.channel.idHex, 0n), ...(opts.tags ?? [])],
    pubkey: author.pk,
    ms,
  });
  const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, read, {
    signEvent: async (t) => finalizeEvent(t, author.sk),
  });
  const signer = opts.writer
    ? ({ pk: r.writer.pk, sk: r.writer.sk, convKey: read.convKey } as GroupKey)
    : read;
  return wrapSeal(seal, signer);
}

function fold(r: ReturnType<typeof restricted>, opened: OpenedEvent[]) {
  return foldTimeline(
    opened.map((ev) => ({
      ...ev,
      channelIdHex: r.channel.idHex,
      epoch: 0n,
    })),
    chatModerationOf(
      r.folded,
      r.c.cid,
      r.channel.idHex,
      undefined,
      undefined,
      writerContextOf(r.community),
    ),
  );
}

describe("restricted Channel read (CORD-03 §1)", () => {
  it("lists the writer address the ledger names", () => {
    const r = restricted();
    expect(r.channel.writers).toEqual([
      { epoch: 1, pk: r.writer.pk, live: true },
    ]);
  });

  it("opens a writer-address post and stands it on its certificate", async () => {
    const r = restricted();
    const alice = actor();
    const bob = actor();
    const now = Date.now();
    const wraps = [
      // A writer, certified.
      await wrap(r, alice, now - 5 * MIN, {
        writer: true,
        tags: [
          ["wepoch", "1"],
          ["wcert", cert(r, alice.pk)],
        ],
        content: "certified",
      }),
      // A leaked writer key, no certificate.
      await wrap(r, bob, now - 4 * MIN, {
        writer: true,
        tags: [["wepoch", "1"]],
        content: "uncertified",
      }),
      // The read address, inside the window, past the grace.
      await wrap(r, bob, now - 3 * MIN, { content: "read address" }),
      // The read address before the Channel was restricted.
      await wrap(r, bob, r.at - 5 * MIN, { content: "before" }),
      // The owner, at the read address: always stands.
      await wrap(r, r.c.owner, now - 2 * MIN, { content: "owner" }),
    ];
    const opened = await openChatBatch(wraps, r.channel);
    expect(opened.map((o) => o.content).sort()).toEqual(
      ["before", "certified", "owner", "read address", "uncertified"].sort(),
    );
    const shown = fold(r, opened).messages.map((m) => m.content);
    expect(shown).toEqual(["before", "certified", "owner"]);
  });

  it("refuses a writer-address wrap with the wrong wepoch, none, or a forged signature", async () => {
    const r = restricted();
    const alice = actor();
    const now = Date.now();
    const good = [
      ["wepoch", "1"],
      ["wcert", cert(r, alice.pk)],
    ];
    const wrongEpoch = await wrap(r, alice, now - MIN, {
      writer: true,
      tags: [
        ["wepoch", "2"],
        ["wcert", cert(r, alice.pk)],
      ],
    });
    const none = await wrap(r, alice, now - MIN, {
      writer: true,
      tags: [["wcert", cert(r, alice.pk)]],
    });
    const forged = {
      ...(await wrap(r, alice, now - MIN, { writer: true, tags: good })),
    };
    forged.sig = "00".repeat(64);
    // A reader-key wrap that claims the writer address.
    const claimed = await wrap(r, alice, now - MIN, { tags: good });
    const opened = await openChatBatch(
      [wrongEpoch, none, forged, { ...claimed, pubkey: r.writer.pk }],
      r.channel,
    );
    expect(opened).toEqual([]);
  });

  it("still opens the genuine wrap after a copy with a bad signature", async () => {
    // Review of #483: the signature isn't part of the wrap id, so a failure
    // remembered by id would shut the genuine copy out for the session.
    const r = restricted();
    const alice = actor();
    const w = await wrap(r, alice, Date.now() - MIN, {
      writer: true,
      tags: [
        ["wepoch", "1"],
        ["wcert", cert(r, alice.pk)],
      ],
    });
    const mangled: NostrEvent = { ...w, sig: "" };
    expect(await openChatBatch([mangled], r.channel)).toEqual([]);
    const opened = await openChatBatch([w], r.channel);
    expect(opened).toHaveLength(1);
    expect(opened[0].writerAddress).toBe(r.writer.pk);
  });

  it("judges the same from a fold read back from storage", async () => {
    const r = restricted();
    // Dexie stores the fold by structured clone; the library state beside it
    // doesn't survive, the Writers projection must.
    const cached = structuredClone(r.folded);
    expect(writerRouting(cached, r.channel.idHex)).toEqual({ locked: false });
    const channel = channelsView(r.community, cached).find(
      (x) => x.idHex === r.channel.idHex,
    )!;
    expect(channel.writers).toEqual(r.channel.writers);
    const bob = actor();
    const opened = await openChatBatch(
      [await wrap(r, bob, Date.now() - MIN, { content: "read address" })],
      channel,
    );
    expect(fold({ ...r, folded: cached }, opened).messages).toEqual([]);
  });

  it("listens to the live writer address on the wire", () => {
    const r = restricted(["wss://relay.example"]);
    const spec = buildWireSpec({
      channels: [
        {
          relays: r.community.relays,
          channel: r.channel,
          communityIdHex: r.c.cidHex,
        },
      ],
      control: [],
    });
    expect(spec.channelByPk.get(r.writer.pk)).toBe(r.channel);
    expect(JSON.stringify(spec.subs)).toContain(r.writer.pk);
  });
});

describe("restricted Channel sync over a relay (CORD-03 §1, §3)", () => {
  let relay: MockRelay | undefined;
  let pool: RelayPool | undefined;

  afterAll(async () => {
    pool?.close?.();
    await relay?.close();
  });

  it("fetches the writer address and stores what opens there", async () => {
    const probe = restricted();
    const alice = actor();
    const posted = await wrap(probe, alice, Date.now() - MIN, {
      writer: true,
      tags: [
        ["wepoch", "1"],
        ["wcert", cert(probe, alice.pk)],
      ],
      content: "from the writer address",
    });
    relay = await startMockRelay({ kind: "paged", events: [posted] });
    pool = new RelayPool();
    const result = await syncChannel(
      { ...probe.community, relays: [relay.url] },
      probe.channel,
      { pool },
    );
    expect(result.fresh.map((ev) => ev.content)).toEqual([
      "from the writer address",
    ]);
  });
});

describe("held posts, departures and take-backs (CORD-03 §1)", () => {
  function foldAs(
    r: ReturnType<typeof restricted>,
    opened: OpenedEvent[],
    extra: Partial<WriterContext> = {},
  ) {
    return foldTimeline(
      opened.map((ev) => ({ ...ev, channelIdHex: r.channel.idHex, epoch: 0n })),
      chatModerationOf(
        r.folded,
        r.c.cid,
        r.channel.idHex,
        undefined,
        undefined,
        { ...writerContextOf(r.community), ...extra },
      ),
    );
  }

  async function heldPost(r: Restricted, who: Actor, ms: number) {
    const [ev] = await openChatBatch(
      [await wrap(r, who, ms, { content: `held ${ms}` })],
      r.channel,
    );
    return ev;
  }

  it("flags a held message for the owner, and shows nothing to anyone else", async () => {
    const r = restricted();
    const bob = actor();
    const ev = await heldPost(r, bob, Date.now() - MIN);
    const owner = foldAs(r, [ev], { self: r.c.owner.pk });
    expect(owner.messages.map((m) => m.rumorId)).toEqual([ev.rumorId]);
    expect(owner.collapsed.get(ev.rumorId)).toBe("held");
    expect(foldAs(r, [ev], { self: actor().pk }).messages).toEqual([]);
  });

  it("keeps the reader's own posts", async () => {
    const r = restricted();
    const bob = actor();
    const ev = await heldPost(r, bob, Date.now() - MIN);
    const mine = foldAs(r, [ev], { self: bob.pk });
    expect(mine.messages.map((m) => m.rumorId)).toEqual([ev.rumorId]);
    expect(mine.collapsed.has(ev.rumorId)).toBe(false);
  });

  it("flags at most 50 held messages from one author, nearest to now first", async () => {
    const r = restricted();
    const bob = actor();
    const now = Date.now();
    const evs = [];
    for (let i = 0; i < 52; i++)
      evs.push(await heldPost(r, bob, now - (i + 1) * 1000));
    const owner = foldAs(r, evs, { self: r.c.owner.pk });
    expect(owner.messages).toHaveLength(50);
    expect(owner.messages.map((m) => m.ms)).not.toContain(now - 52_000);
  });

  it("takes back a kicked writer's posts from the Kick, by the Guestbook's own gates", async () => {
    const r = restricted();
    const alice = actor();
    const now = Date.now();
    const certified = (ms: number, content: string) =>
      wrap(r, alice, ms, {
        writer: true,
        tags: [
          ["wepoch", "1"],
          ["wcert", cert(r, alice.pk)],
        ],
        content,
      });
    const opened = await openChatBatch(
      [
        await certified(now - 10 * MIN, "before"),
        await certified(now - MIN, "after"),
      ],
      r.channel,
    );
    // The owner kicks Alice five minutes ago; she rejoins at once.
    const kick: OpenedEvent = {
      rumorId: "01".repeat(32),
      author: r.c.owner.pk,
      kind: 3309,
      content: "",
      tags: [["p", alice.pk]],
      ms: now - 5 * MIN,
      createdAt: Math.floor((now - 5 * MIN) / 1000),
    };
    const join: OpenedEvent = {
      rumorId: "02".repeat(32),
      author: alice.pk,
      kind: 3306,
      content: "join",
      tags: [],
      ms: now - 4 * MIN,
      createdAt: Math.floor((now - 4 * MIN) / 1000),
    };
    const departures = writerDeparturesOf(r.community, r.folded, [kick, join]);
    expect(departures.get(alice.pk)?.[0].kicks).toEqual([now - 5 * MIN]);
    expect(foldAs(r, opened).messages.map((m) => m.content)).toEqual([
      "before",
      "after",
    ]);
    expect(
      foldAs(r, opened, { departures }).messages.map((m) => m.content),
    ).toEqual(["before"]);
  });

  it("previews no reply target a departure holds (review of #484)", async () => {
    const r = restricted();
    const alice = actor();
    const now = Date.now();
    const [after] = await openChatBatch(
      [
        await wrap(r, alice, now - MIN, {
          writer: true,
          tags: [
            ["wepoch", "1"],
            ["wcert", cert(r, alice.pk)],
          ],
          content: "after",
        }),
      ],
      r.channel,
    );
    await writeChatRumors(r.c.cidHex, [{ ...after, channel: r.channel.idHex }]);
    const plane = (ev: OpenedEvent) => ({
      ...ev,
      wrapId: ev.rumorId,
      streamPk: "aa".repeat(32),
      sealKind: KIND_SEAL_ENCRYPTED,
      seal: {} as NostrEvent,
    });
    await writeOpened(
      r.c.cidHex,
      [
        plane({
          rumorId: "03".repeat(32),
          author: r.c.owner.pk,
          kind: 3309,
          content: "",
          tags: [["p", alice.pk]],
          ms: now - 5 * MIN,
          createdAt: Math.floor((now - 5 * MIN) / 1000),
        }),
        plane({
          rumorId: "04".repeat(32),
          author: alice.pk,
          kind: 3306,
          content: "join",
          tags: [],
          ms: now - 4 * MIN,
          createdAt: Math.floor((now - 4 * MIN) / 1000),
        }),
      ],
      "guestbook",
    );
    const adapter = new ConcordAdapter();
    (adapter as unknown as { resolve: () => Promise<unknown> }).resolve =
      async () => ({
        community: r.community,
        channel: r.channel,
        folded: r.folded,
      });
    const conversation = {
      id: `${r.c.cidHex}:${r.channel.idHex}`,
    } as Conversation;
    expect(
      await adapter.loadReplyMessage(conversation, { id: after.rumorId }),
    ).toBeNull();
  });
});

// ── Locked Channels (B3) ─────────────────────────────────────────────────────

/** A public Channel Locked 30 minutes ago at writer epoch 1. */
function locked(
  relays: string[] = [],
  top: (i: number) => Record<string, unknown> = () => ({}),
  extra: Array<Record<string, unknown> & { at: number }> = [],
) {
  const c = v2Community();
  const ch = random32();
  const writer = writerGroupKey(random32(), ch, 1);
  const certifier = actor();
  const at = (Math.floor(Date.now() / 1000) - 30 * 60) * 1000;
  const events = [
    ...base(c, ch),
    ...writersChain(
      c,
      ch,
      [
        {
          at,
          epoch: 1,
          writer: writer.pk,
          root: 0,
          by: c.owner.pk,
          certifier: certifier.pk,
          locked: true,
        },
        ...extra,
      ],
      c.owner,
      top,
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
  return { c, community, channel, ch, writer, certifier, at, folded };
}

describe("Locked Channel read (CORD-03 §1)", () => {
  it("folds the live window Locked and its read address quiet from ten minutes in", () => {
    const r = locked();
    expect(writerRouting(r.folded, r.channel.idHex)).toEqual({ locked: true });
    expect(r.channel.readQuiet).toEqual({
      live: true,
      spans: [{ from: r.at + 10 * MIN }],
    });
  });

  it("subscribes the writer address, never the Locked read address", () => {
    const r = locked(["wss://relay.example"]);
    const spec = buildWireSpec({
      channels: [
        {
          relays: r.community.relays,
          channel: r.channel,
          communityIdHex: r.c.cidHex,
        },
      ],
      control: [],
    });
    const subs = JSON.stringify(spec.subs);
    expect(subs).toContain(r.writer.pk);
    expect(subs).not.toContain(r.channel.current.group.pk);
    // What it pages by date still opens there.
    expect(spec.channelByPk.get(r.channel.current.group.pk)).toBe(r.channel);
  });

  it("drops a read-address post inside the quiet span for every reader, but the owner's", async () => {
    const r = locked();
    const member = actor();
    const quiet = Date.now() - 5 * MIN;
    const opened = await openChatBatch(
      [
        await wrap(r, member, quiet, { content: "backdated into the lock" }),
        await wrap(r, r.c.owner, quiet + 1, { content: "owner's notice" }),
      ],
      r.channel,
    );
    expect(opened).toHaveLength(2);
    const t = foldTimeline(
      opened.map((ev) => ({ ...ev, channelIdHex: r.channel.idHex, epoch: 0n })),
      {
        ...chatModerationOf(
          r.folded,
          r.c.cid,
          r.channel.idHex,
          undefined,
          undefined,
          { ...writerContextOf(r.community), self: r.c.owner.pk },
        ),
      },
    );
    // Not even flagged for the owner, who manages it: "unflagged".
    expect(t.messages.map((m) => m.content)).toEqual(["owner's notice"]);
    expect(t.collapsed.size).toBe(0);
  });

  it("counts voice presence at the Locked read address only as the ledger judges it", () => {
    const r = locked();
    const stands = r.channel.presenceStands!;
    expect(stands).toBeDefined();
    // Inside the move's ten minutes: the owner stands; a member only with
    // CONNECT (the test Roster's @everyone holds it).
    expect(stands(r.c.owner.pk, r.at + 5 * MIN)).toBe(true);
    // Past them, the read address is quiet: no presence counts, the owner's
    // included ("except a post").
    expect(stands(actor().pk, Date.now())).toBe(false);
    expect(stands(r.c.owner.pk, Date.now())).toBe(false);
  });

  it("projects a well-formed seal from the head, and none that breaks its bounds", () => {
    const sealAt = (Math.floor(Date.now() / 1000) - 5 * 60) * 1000;
    const run = (Math.floor(Date.now() / 1000) - 30 * 60) * 1000;
    const withSeal = (until: number) =>
      locked(
        [],
        (i) =>
          i === 1
            ? { seal: { page: null, read: 0, until, run, count: 0 } }
            : {},
        [{ at: sealAt, sealed: 0 }],
      );
    const r = withSeal(run + 10 * MIN);
    expect(r.folded.writers?.get(r.channel.idHex)?.seal).toEqual({
      page: null,
      read: 0,
      until: run + 10 * MIN,
      run,
      count: 0,
    });
    const bad = withSeal(run + 10 * MIN + 1);
    expect(bad.folded.writers?.get(bad.channel.idHex)?.seal).toBeUndefined();
    // The malformed seal breaks nothing else.
    expect(bad.channel.readQuiet?.live).toBe(true);
  });
});

/** A wrap re-dated to `ms`, as a client publishing then would date it. */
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

describe("Locked Channel sync over a relay (CORD-03 §1)", () => {
  let relay: MockRelay | undefined;
  let pool: RelayPool | undefined;

  afterAll(async () => {
    pool?.close?.();
    await relay?.close();
  });

  it("pages the read address by date only below its quiet span", async () => {
    const r = locked();
    const member = actor();
    const sk = r.channel.streams[0].group.sk!;
    const before = redated(
      await wrap(r, member, r.at - 5 * MIN, { content: "before the lock" }),
      r.at - 5 * MIN,
      sk,
    );
    const inside = redated(
      await wrap(r, member, Date.now() - 5 * MIN, {
        content: "inside the quiet span",
      }),
      Date.now() - 5 * MIN,
      sk,
    );
    relay = await startMockRelay({ kind: "paged", events: [before, inside] });
    pool = new RelayPool();
    const result = await syncChannel(
      { ...r.community, relays: [relay.url] },
      r.channel,
      { pool },
    );
    expect(result.fresh.map((ev) => ev.content)).toEqual(["before the lock"]);
  });
});

describe("a sealed Locked run past the ledger's cap (review of #485)", () => {
  it("stays quiet over its retired windows", async () => {
    const c = v2Community();
    const ch = random32();
    const certifier = actor();
    const T0 = (Math.floor(Date.now() / 1000) - 4 * 3600) * 1000;
    const w = [1, 2, 3].map((e) => writerGroupKey(random32(), ch, e));
    const entries: Array<Record<string, unknown> & { at: number }> = [
      1, 2, 3,
    ].map((epoch, i) => ({
      at: T0 + i * 60 * MIN,
      epoch,
      writer: w[i].pk,
      root: 0,
      by: c.owner.pk,
      certifier: certifier.pk,
      locked: true,
    }));
    // 63 stops push epochs 1 and 2 past the 64-entry cap into `retired`.
    for (let i = 0; i < 63; i++) {
      entries.push({ at: T0 + 121 * MIN + i, stop: actor().pk });
    }
    const seal = {
      page: null,
      read: 0,
      until: T0 + 10 * MIN,
      run: T0,
      count: 0,
    };
    const retiredFor = (n: number) => [
      ...(n > 64 ? [[1, w[0].pk, T0, T0 + 60 * MIN, certifier.pk]] : []),
      ...(n > 65
        ? [[2, w[1].pk, T0 + 60 * MIN, T0 + 120 * MIN, certifier.pk]]
        : []),
    ];
    const events = [
      ...base(c, ch),
      ...writersChain(c, ch, entries, c.owner, (i) => {
        const n = i + 1;
        const retired = retiredFor(n);
        return {
          ledger: entries.slice(Math.max(0, n - 64), n),
          ...(retired.length ? { retired } : {}),
          seal,
        };
      }),
    ];
    const community = communityOf(c);
    await prepareControlFold(openControlEditions(events), c.cid);
    const folded = foldControlState(
      openControlEditions(events),
      c.cid,
      c.owner.pk,
      undefined,
      undefined,
      true,
      community,
    );
    const view = folded.writers!.get(bytesToHex(ch))!;
    // The retired windows read as retired, and keep no `locked` flag.
    expect(
      view.windows.map((x) => [x.epoch, x.retired === true, x.locked === true]),
    ).toEqual([
      [1, true, false],
      [2, true, false],
      [3, false, true],
    ]);
    // "over the seal's own run … which holds even once the run's early
    // entries retire".
    expect(inQuietSpan(view, T0 + 90 * MIN)).toBe(true);
    expect(inQuietSpan(view, T0 + 30 * MIN)).toBe(true);
    expect(inQuietSpan(view, T0 + 5 * MIN)).toBe(false);
  });
});

describe("the Writers ledger stamp a presence watch keys on (review of #485)", () => {
  it("moves when the ledger reopens a Locked Channel, and the judge with it", () => {
    const lockedNow = locked();
    const reopened = locked([], () => ({}), [
      { at: (Math.floor(Date.now() / 1000) - 60) * 1000, open: true },
    ]);
    expect(lockedNow.channel.writersStamp).toBeDefined();
    expect(reopened.channel.writersStamp).not.toBe(
      lockedNow.channel.writersStamp,
    );
    // Reopened: the read address takes presence again.
    expect(reopened.channel.readQuiet?.live).toBe(false);
    expect(reopened.channel.presenceStands!(actor().pk, Date.now())).toBe(true);
    expect(lockedNow.channel.presenceStands!(actor().pk, Date.now())).toBe(
      false,
    );
  });
});

// ── Badges, notifications and byte caps (B3b) ───────────────────────────────

describe("unread and notify by the Writers ledger (CORD-03 §1 Held posts)", () => {
  it("counts a certified writer post and not a read-address post the ledger holds", async () => {
    const r = restricted();
    const alice = actor();
    const bob = actor();
    const opened = await openChatBatch(
      [
        await wrap(r, alice, Date.now() - 2 * MIN, {
          writer: true,
          tags: [
            ["wepoch", "1"],
            ["wcert", cert(r, alice.pk)],
          ],
          content: "certified",
        }),
        await wrap(r, bob, Date.now() - MIN, {
          content: "held at the read address",
        }),
      ],
      r.channel,
    );
    expect(opened).toHaveLength(2);
    await writeChatRumors(
      r.c.cidHex,
      opened.map((ev) => ({ ...ev, channel: ev.channelIdHex })),
    );
    const stands = rowJudgesOf(r.community, r.folded, [], actor().pk).get(
      r.channel.idHex,
    );
    expect(stands).toBeDefined();
    const nowSecs = Math.floor(Date.now() / 1000);
    const summary = await channelUnreadSummary(r.c.cidHex, r.channel.idHex, {
      after: 0,
      nowSecs,
      maxFutureSecs: 60,
      stands: stands!,
    });
    expect(summary.count).toBe(1);
    const rows = await channelRumorsSince(r.c.cidHex, r.channel.idHex, {
      after: 0,
      nowSecs,
      maxFutureSecs: 60,
      stands: stands!,
    });
    expect(rows.map((row) => row.content)).toEqual(["certified"]);
    // Without a judge, as before: the writer row never counts, the read row does.
    const unjudged = await channelUnreadSummary(r.c.cidHex, r.channel.idHex, {
      after: 0,
      nowSecs,
      maxFutureSecs: 60,
    });
    expect(unjudged.count).toBe(1);
    expect(
      (
        await channelRumorsSince(r.c.cidHex, r.channel.idHex, {
          after: 0,
          nowSecs,
          maxFutureSecs: 60,
        })
      ).map((row) => row.content),
    ).toEqual(["held at the read address"]);
  });

  it("takes no held post as a sign of presence, and at a writer address only what stands", async () => {
    const r = restricted();
    const alice = actor();
    const bob = actor();
    const carol = actor();
    const opened = await openChatBatch(
      [
        await wrap(r, alice, Date.now() - 2 * MIN, {
          writer: true,
          tags: [
            ["wepoch", "1"],
            ["wcert", cert(r, alice.pk)],
          ],
          content: "certified",
        }),
        await wrap(r, bob, Date.now() - MIN, {
          content: "held at the read address",
        }),
      ],
      r.channel,
    );
    await writeChatRumors(
      r.c.cidHex,
      opened.map((ev) => ({ ...ev, channel: ev.channelIdHex })),
    );
    const judges = presenceJudgesOf(r.community, r.folded, []);
    const seen = await observedAuthors(r.c.cidHex, judges);
    expect(seen.has(alice.pk)).toBe(true);
    expect(seen.has(bob.pk)).toBe(false);
    // An uncertified delete at a writer address is judged by the Roster
    // ("roster"), which stands for a badge, but is no presence there.
    const judge = judges.get(r.channel.idHex)!;
    expect(
      judge({
        id: "d".repeat(64),
        communityId: r.c.cidHex,
        kind: 5,
        channel: r.channel.idHex,
        created_at: Math.floor(Date.now() / 1000) - 30,
        pubkey: carol.pk,
        content: "",
        tags: [
          ...channelBindingTags(r.channel.idHex, 0n),
          ["wepoch", "1"],
          ["e", "e".repeat(64)],
        ],
      }),
    ).toBe(false);
  });

  it("keeps no judge for a Channel without a ledger, and never throws on a bad row", () => {
    const r = restricted();
    const judges = rowJudgesOf(r.community, r.folded, [], undefined);
    expect([...judges.keys()]).toEqual([r.channel.idHex]);
    const stands = judges.get(r.channel.idHex)!;
    expect(
      stands({
        id: "zz",
        communityId: r.c.cidHex,
        pubkey: "not hex",
        kind: 9,
        created_at: Number.NaN,
        content: "",
        tags: [["wepoch", "x"]],
      } as never),
    ).toBe(false);
  });
});

describe("held posts' byte cap (CORD-03 §1: 4 MiB of them)", () => {
  it("estimates a wrap no smaller than the real one", async () => {
    const r = restricted();
    // 20k, not more: a wrap around a larger post serializes past the 65,536-byte
    // event cap (CORD-02 Appendix B), and `wrapSeal` refuses to mint it.
    for (const size of [1, 500, 5_000, 20_000]) {
      const w = await wrap(r, actor(), Date.now() - MIN, {
        content: "x".repeat(size),
      });
      const real = JSON.stringify(w).length;
      const est = estimatedWrapBytes({
        content: "x".repeat(size),
        tags: w.tags,
      });
      expect(est).toBeGreaterThanOrEqual(real * 0.95);
      expect(est).toBeLessThanOrEqual(real * 1.25 + 600);
    }
  });

  it("flags held messages only up to 4 MiB, nearest to now first", () => {
    const now = Math.floor(Date.now() / 1000);
    const big = "y".repeat(150_000);
    const evs = Array.from({ length: 40 }, (_, i) => ({
      rumorId: i.toString(16).padStart(64, "0"),
      author: i.toString(16).padStart(64, "a"),
      kind: 9,
      content: big,
      tags: [],
      ms: (now - 60 - i) * 1000,
      createdAt: now - 60 - i,
      channelIdHex: "00".repeat(32),
      epoch: 0n,
    }));
    const t = foldTimeline(
      evs,
      {
        banned: new Set(),
        canDelete: () => false,
        judgeWrite: () => "held",
        reviewsHeld: true,
      },
      now,
    );
    const shown = t.messages.length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(40);
    expect(shown * estimatedWrapBytes(evs[0])).toBeLessThanOrEqual(
      HELD_CHANNEL_BYTES,
    );
    // The nearest to now stay.
    expect(t.messages.map((m) => m.rumorId)).toContain(evs[0].rumorId);
    expect(t.messages.map((m) => m.rumorId)).not.toContain(evs[39].rumorId);
  });
});

describe("reply previews by the Writers ledger (B3b)", () => {
  it("previews no read-address post the ledger holds, and a certified writer post", async () => {
    const r = restricted();
    const alice = actor();
    const bob = actor();
    const opened = await openChatBatch(
      [
        await wrap(r, alice, Date.now() - 2 * MIN, {
          writer: true,
          tags: [
            ["wepoch", "1"],
            ["wcert", cert(r, alice.pk)],
          ],
          content: "certified",
        }),
        await wrap(r, bob, Date.now() - MIN, { content: "held" }),
      ],
      r.channel,
    );
    await writeChatRumors(
      r.c.cidHex,
      opened.map((ev) => ({ ...ev, channel: ev.channelIdHex })),
    );
    const adapter = new ConcordAdapter();
    (adapter as unknown as { resolve: () => Promise<unknown> }).resolve =
      async () => ({
        community: r.community,
        channel: r.channel,
        folded: r.folded,
      });
    const conversation = {
      id: `${r.c.cidHex}:${r.channel.idHex}`,
    } as Conversation;
    const byContent = (c: string) => opened.find((ev) => ev.content === c)!;
    expect(
      await adapter.loadReplyMessage(conversation, {
        id: byContent("held").rumorId,
      }),
    ).toBeNull();
    expect(
      (
        await adapter.loadReplyMessage(conversation, {
          id: byContent("certified").rumorId,
        })
      )?.content,
    ).toBe("certified");
  });
});

describe("review of #486", () => {
  it("never drops a nearer held post for the byte cap while keeping a farther one", () => {
    const now = Math.floor(Date.now() / 1000);
    const big = "y".repeat(150_000);
    const mk = (i: number, ageSecs: number, content: string) => ({
      rumorId: i.toString(16).padStart(64, "0"),
      author: i.toString(16).padStart(64, "a"),
      kind: 9,
      content,
      tags: [],
      ms: (now - ageSecs) * 1000,
      createdAt: now - ageSecs,
      channelIdHex: "00".repeat(32),
      epoch: 0n,
    });
    const near = Array.from({ length: 16 }, (_, i) => mk(i, 60 + i, big));
    const far = mk(99, 86_400, "small and a day old");
    const t = foldTimeline(
      [...near, far],
      {
        banned: new Set(),
        canDelete: () => false,
        judgeWrite: () => "held",
        reviewsHeld: true,
      },
      now,
    );
    const kept = new Set(t.messages.map((m) => m.rumorId));
    expect(kept.has(far.rumorId)).toBe(false);
    const nearKept = near.filter((e) => kept.has(e.rumorId)).length;
    expect(nearKept).toBeGreaterThan(0);
    // Kept are exactly the nearest ones.
    expect(near.slice(0, nearKept).every((e) => kept.has(e.rumorId))).toBe(
      true,
    );
  });

  it("moves the Writers stamp on a stop, which moves no address", () => {
    const c = v2Community();
    const ch = random32();
    const writer = writerGroupKey(random32(), ch, 1);
    const certifier = actor();
    const at = (Math.floor(Date.now() / 1000) - 30 * 60) * 1000;
    const entries: Array<Record<string, unknown> & { at: number }> = [
      {
        at,
        epoch: 1,
        writer: writer.pk,
        root: 0,
        by: c.owner.pk,
        certifier: certifier.pk,
      },
    ];
    const view = (es: typeof entries) => {
      const community = communityOf(c);
      const folded = foldControlState(
        openControlEditions([...base(c, ch), ...writersChain(c, ch, es)]),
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
    };
    const before = view(entries);
    const after = view([...entries, { at: at + 5 * MIN, stop: actor().pk }]);
    expect(after.writers).toEqual(before.writers);
    expect(after.writersStamp).not.toBe(before.writersStamp);
  });

  it("previews the reader's own held post, which its timeline keeps", async () => {
    const r = restricted();
    const bob = actor();
    const [held] = await openChatBatch(
      [await wrap(r, bob, Date.now() - MIN, { content: "mine, held" })],
      r.channel,
    );
    await writeChatRumors(r.c.cidHex, [{ ...held, channel: r.channel.idHex }]);
    const adapter = new ConcordAdapter();
    (adapter as unknown as { resolve: () => Promise<unknown> }).resolve =
      async () => ({
        community: r.community,
        channel: r.channel,
        folded: r.folded,
      });
    const conversation = {
      id: `${r.c.cidHex}:${r.channel.idHex}`,
    } as Conversation;
    const spy = vi.spyOn(accountManager.active$, "value", "get");
    try {
      spy.mockReturnValue(undefined);
      expect(
        await adapter.loadReplyMessage(conversation, { id: held.rumorId }),
      ).toBeNull();
      spy.mockReturnValue({
        pubkey: bob.pk,
      } as unknown as typeof accountManager.active$.value);
      expect(
        (await adapter.loadReplyMessage(conversation, { id: held.rumorId }))
          ?.content,
      ).toBe("mine, held");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("other communities' unread totals follow the ledger (review of #486)", () => {
  it("counts a community's total by its Channels' Writers ledger judges", async () => {
    const r = restricted();
    const alice = actor();
    const bob = actor();
    const opened = await openChatBatch(
      [
        await wrap(r, alice, Date.now() - 3 * MIN, {
          writer: true,
          tags: [
            ["wepoch", "1"],
            ["wcert", cert(r, alice.pk)],
          ],
          content: "certified",
        }),
        await wrap(r, bob, Date.now() - 2 * MIN, { content: "held one" }),
        await wrap(r, bob, Date.now() - MIN, { content: "held two" }),
      ],
      r.channel,
    );
    await writeChatRumors(
      r.c.cidHex,
      opened.map((ev) => ({ ...ev, channel: ev.channelIdHex })),
    );
    const reader = actor().pk;
    const judges = rowJudgesOf(r.community, r.folded, [], reader);
    const nowSecs = Math.floor(Date.now() / 1000);
    const judged = await communityUnread(
      reader,
      r.c.cidHex,
      [r.channel.idHex],
      nowSecs,
      new Set(),
      judges,
    );
    expect(judged.count).toBe(1);
  });

  it("tells a control write from a chat write", async () => {
    const r = restricted();
    const seen: boolean[] = [];
    const onWrite = (parts: ObservabilitySet) => {
      seen.push(controlWriteTouches(parts, [r.c.cidHex]));
    };
    Dexie.on("storagemutated", onWrite);
    try {
      const opened = await openChatBatch(
        [await wrap(r, actor(), Date.now() - MIN, { content: "chat" })],
        r.channel,
      );
      await writeChatRumors(
        r.c.cidHex,
        opened.map((ev) => ({ ...ev, channel: ev.channelIdHex })),
      );
      await new Promise((res) => setTimeout(res, 20));
      expect(seen.some(Boolean)).toBe(false);
      await db.concordRumors.put({
        id: "c0".repeat(32),
        communityId: r.c.cidHex,
        kind: 3308,
        created_at: Math.floor(Date.now() / 1000),
        pubkey: r.c.owner.pk,
        content: "{}",
        tags: [],
      });
      await new Promise((res) => setTimeout(res, 20));
      expect(seen.some(Boolean)).toBe(true);
    } finally {
      Dexie.on("storagemutated").unsubscribe(onWrite);
    }
  });
});
