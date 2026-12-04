/**
 * CORD-03 §1 "Held posts": "past a Community's 16 MiB, the Channel holding
 * the most gives up its furthest first, so one Channel's flood never empties
 * another."
 */

import { beforeEach, describe, expect, it } from "vitest";

import {
  resetHeldBudget,
  communityHeldKeep,
  estimatedWrapBytes,
  foldTimeline,
  HELD_CHANNEL_BYTES,
  HELD_COMMUNITY_BYTES,
  type ChatModeration,
  type OpenedChat,
} from "./chat";

beforeEach(() => resetHeldBudget());

const MiB = 1024 * 1024;

describe("the Community's held budget", () => {
  it("keeps everything under 16 MiB", () => {
    const keep = communityHeldKeep(
      new Map([
        ["a", [MiB, MiB]],
        ["b", [MiB]],
      ]),
    );
    expect(Object.fromEntries(keep)).toEqual({ a: 2, b: 1 });
  });

  it("takes from the Channel holding the most, furthest first", () => {
    const keep = communityHeldKeep(
      new Map([
        ["a", [3, 3, 3]],
        ["b", [2, 2]],
        ["c", [1]],
      ]),
      10,
    );
    // 14 > 10: a gives up one (11), then a and b hold 6 and 4... a again (8).
    expect(Object.fromEntries(keep)).toEqual({ a: 1, b: 2, c: 1 });
  });

  it("never empties a small Channel to spare a flooded one", () => {
    const flood = Array.from({ length: 100 }, () => 1);
    const keep = communityHeldKeep(
      new Map([
        ["flood", flood],
        ["quiet", [1, 1]],
      ]),
      50,
    );
    expect(keep.get("quiet")).toBe(2);
    expect(keep.get("flood")).toBe(48);
  });
});

describe("folding five full Channels", () => {
  const nowSecs = Math.floor(Date.now() / 1000);
  const community = "11".repeat(32);
  // ~45 KB per post: 90 posts from two authors fill a Channel's 4 MiB.
  const body = "x".repeat(45_000);
  const posts = (channel: string): OpenedChat[] =>
    Array.from({ length: 90 }, (_, i) => ({
      rumorId: `${channel}-${i.toString().padStart(3, "0")}`,
      author: (i % 2 ? "a" : "b").repeat(64),
      kind: 9,
      content: body,
      tags: [],
      ms: (nowSecs - 60 - i) * 1000,
      createdAt: nowSecs - 60 - i,
      channelIdHex: channel,
      epoch: 0n,
    }));
  const moderation = (channel: string): ChatModeration => ({
    banned: new Set(),
    canDelete: () => false,
    canSetTimer: () => false,
    judgeWrite: () => "held",
    reviewsHeld: true,
    self: "ff".repeat(32),
    heldScope: { communityIdHex: community, channelIdHex: channel },
  });

  it("holds no more than 16 MiB across the Community", () => {
    const channels = ["c1", "c2", "c3", "c4", "c5"];
    const per = estimatedWrapBytes({ content: body, tags: [] });
    const heldBy = new Map<string, number>();
    // Every Channel folds again as the reader comes back to it: each judges
    // the budget over what the others last held.
    for (let round = 0; round < 2; round++) {
      for (const ch of channels) {
        const folded = foldTimeline(posts(ch), moderation(ch), nowSecs);
        heldBy.set(
          ch,
          [...folded.collapsed.values()].filter((r) => r === "held").length,
        );
      }
    }
    // Each Channel alone keeps up to 4 MiB.
    expect(heldBy.get("c1")! * per).toBeLessThanOrEqual(HELD_CHANNEL_BYTES);
    // Together they stay within 16 MiB, shared evenly: no Channel emptied.
    const total = [...heldBy.values()].reduce((n, c) => n + c, 0) * per;
    expect(total).toBeLessThanOrEqual(HELD_COMMUNITY_BYTES);
    const counts = [...heldBy.values()];
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    expect(Math.min(...counts)).toBeGreaterThan(0);
  });
});

describe("folds that review nothing (review of the first cut)", () => {
  it("leaves the budget to what managers' folds recorded", () => {
    const nowSecs = Math.floor(Date.now() / 1000);
    const community = "22".repeat(32);
    const body = "y".repeat(45_000);
    const posts = (channel: string): OpenedChat[] =>
      Array.from({ length: 90 }, (_, i) => ({
        rumorId: `${channel}-${i.toString().padStart(3, "0")}`,
        author: (i % 2 ? "a" : "b").repeat(64),
        kind: 9,
        content: body,
        tags: [],
        ms: (nowSecs - 60 - i) * 1000,
        createdAt: nowSecs - 60 - i,
        channelIdHex: channel,
        epoch: 0n,
      }));
    const moderation = (channel: string, reviews: boolean): ChatModeration => ({
      banned: new Set(),
      canDelete: () => false,
      canSetTimer: () => false,
      judgeWrite: () => "held",
      ...(reviews ? { reviewsHeld: true, self: "ff".repeat(32) } : {}),
      heldScope: { communityIdHex: community, channelIdHex: channel },
    });
    const channels = ["c1", "c2", "c3", "c4", "c5"];
    const heldIn = (ch: string, reviews: boolean) =>
      [
        ...foldTimeline(
          posts(ch),
          moderation(ch, reviews),
          nowSecs,
        ).collapsed.values(),
      ].filter((r) => r === "held").length;
    for (let round = 0; round < 2; round++) {
      for (const ch of channels) heldIn(ch, true);
    }
    const before = heldIn("c1", true);
    // A search folds every Channel with no reader: nothing it holds is kept,
    // and it must not erase what the manager's folds hold.
    for (const ch of channels) heldIn(ch, false);
    expect(heldIn("c1", true)).toBe(before);
  });
});

describe("the budget belongs to its reader (review of #489)", () => {
  it("doesn't judge one account's Channel by what another account's folds held", () => {
    const nowSecs = Math.floor(Date.now() / 1000);
    const community = "33".repeat(32);
    const body = "z".repeat(45_000);
    const posts = (channel: string): OpenedChat[] =>
      Array.from({ length: 90 }, (_, i) => ({
        rumorId: `${channel}-${i.toString().padStart(3, "0")}`,
        author: (i % 2 ? "a" : "b").repeat(64),
        kind: 9,
        content: body,
        tags: [],
        ms: (nowSecs - 60 - i) * 1000,
        createdAt: nowSecs - 60 - i,
        channelIdHex: channel,
        epoch: 0n,
      }));
    const moderation = (channel: string, self: string): ChatModeration => ({
      banned: new Set(),
      canDelete: () => false,
      canSetTimer: () => false,
      judgeWrite: () => "held",
      reviewsHeld: true,
      self,
      heldScope: { communityIdHex: community, channelIdHex: channel },
    });
    const heldIn = (ch: string, self: string) =>
      [
        ...foldTimeline(
          posts(ch),
          moderation(ch, self),
          nowSecs,
        ).collapsed.values(),
      ].filter((r) => r === "held").length;
    // Account A reads five full Channels: its budget is spent.
    for (const ch of ["c1", "c2", "c3", "c4", "c5"])
      heldIn(ch, "aa".repeat(32));
    const alone = heldIn("c6", "bb".repeat(32));
    resetHeldBudget();
    // Account B, reading one Channel, keeps what a fresh session keeps.
    expect(alone).toBe(heldIn("c6", "bb".repeat(32)));
  });
});
