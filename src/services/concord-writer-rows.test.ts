/**
 * CORD-03 §1 in the store: a rumor that came to a restricted Channel's writer
 * address keeps the address it came to, and the raw scans that don't judge by
 * the Writers ledger (unread badges, notifications, presence) never count it:
 * a held post is "never counted as unread, notified, previewed or taken as a
 * sign of membership".
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { NostrEvent } from "nostr-tools";

import { bytesToHex, random32 } from "@/lib/concord/derive";
import { KIND_MESSAGE } from "@/lib/concord/kinds";
import type { OpenedEvent } from "@/lib/concord/stream";
import db from "@/services/db";

import {
  _resetPendingWrapsForTests,
  channelRumorsSince,
  channelUnreadSummary,
  observedAuthors,
  parkPendingWraps,
  peekPendingWraps,
  readChannelRumor,
  writeChatRumors,
  writeFoldedControl,
} from "./concord-rumor-store";
import { foldScope, onWireScope } from "@/lib/concord/wire-bus";
import type { FoldedControl } from "@/lib/concord/control";

const COMMUNITY = bytesToHex(random32());
const CHANNEL = bytesToHex(random32());
const WRITER = "ab".repeat(32);
const NOW = 1_800_000_000;

let n = 0;
function post(
  author: string,
  createdAt: number,
  tags: string[][] = [],
  writerAddress?: string,
): OpenedEvent & { channel: string } {
  n++;
  return {
    rumorId: n.toString(16).padStart(64, "0"),
    author,
    kind: KIND_MESSAGE,
    content: `post ${n}`,
    tags: [["channel", CHANNEL], ["epoch", "0"], ...tags],
    createdAt,
    ms: createdAt * 1000,
    channel: CHANNEL,
    ...(writerAddress ? { writerAddress } : {}),
  };
}

beforeEach(async () => {
  await db.concordRumors.clear();
  await db.concordPendingWraps.clear();
  _resetPendingWrapsForTests();
});

describe("writer-address rows (CORD-03 §1)", () => {
  it("keep the writer address they were opened at", async () => {
    const p = post("aa".repeat(32), NOW - 60, [["wepoch", "1"]], WRITER);
    await writeChatRumors(COMMUNITY, [p], NOW);
    const back = await readChannelRumor(COMMUNITY, CHANNEL, p.rumorId);
    expect(back?.writerAddress).toBe(WRITER);
  });

  it("never badge, but still clear with the stamp", async () => {
    const read = post("aa".repeat(32), NOW - 120);
    const atWriter = post("bb".repeat(32), NOW - 60, [["wepoch", "1"]], WRITER);
    await writeChatRumors(COMMUNITY, [read, atWriter], NOW);
    const summary = await channelUnreadSummary(COMMUNITY, CHANNEL, {
      after: 0,
      nowSecs: NOW,
      maxFutureSecs: 60,
    });
    expect(summary.count).toBe(1);
    expect(summary.latest).toBe(NOW - 60);
  });

  it("never notify", async () => {
    const atWriter = post("bb".repeat(32), NOW - 60, [["wepoch", "1"]], WRITER);
    await writeChatRumors(COMMUNITY, [atWriter], NOW);
    const rows = await channelRumorsSince(COMMUNITY, CHANNEL, {
      after: 0,
      nowSecs: NOW,
      maxFutureSecs: 60,
    });
    expect(rows).toEqual([]);
  });

  it("are no sign of presence", async () => {
    const leaver = "cc".repeat(32);
    await writeChatRumors(
      COMMUNITY,
      [post(leaver, NOW - 60, [["wepoch", "1"]], WRITER)],
      NOW,
    );
    expect((await observedAuthors(COMMUNITY)).has(leaver)).toBe(false);
  });

  it("park with their signature, which a writer address is gated by", async () => {
    const wrap = {
      id: "01".repeat(32),
      pubkey: WRITER,
      kind: 1059,
      created_at: NOW,
      content: "x",
      tags: [["p", "02".repeat(32)]],
      sig: "03".repeat(64),
    } as NostrEvent;
    expect(await parkPendingWraps([wrap])).toBe(true);
    const [back] = await peekPendingWraps([WRITER]);
    expect(back.sig).toBe(wrap.sig);
  });
});

describe("take-back doorbell (CORD-03 §1)", () => {
  const fold = (writers: FoldedControl["writers"]): FoldedControl => ({
    roster: { roles: [], grants: [] },
    ownerHex: "aa".repeat(32),
    channels: new Map(),
    banned: new Set(),
    bannedAt: new Map(),
    pins: new Map(),
    inviteLinks: new Map(),
    heads: new Map(),
    incomplete: [],
    rolesV2: true,
    writers,
  });

  it("rings a ledger-keeping community's timelines when its fold is written", async () => {
    let rings = 0;
    const off = onWireScope(foldScope(COMMUNITY), () => rings++);
    const settle = () => new Promise((r) => setTimeout(r, 100));
    await writeFoldedControl(COMMUNITY, 0n, fold(new Map()));
    await settle();
    expect(rings).toBe(0);
    await writeFoldedControl(
      COMMUNITY,
      0n,
      fold(new Map([[CHANNEL, { windows: [], openWindows: [] }]])),
    );
    await settle();
    expect(rings).toBe(1);
    off();
  });
});
