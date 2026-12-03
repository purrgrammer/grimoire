import { describe, expect, it } from "vitest";
import {
  groupWindowTarget,
  lastGroupMessage,
  mergeGroupWindow,
} from "./message-window";
import { NIP29_READ_MAX_FUTURE_SECS } from "./unread";
import type { NostrEvent } from "@/types/nostr";

const NOW = 1_800_000_000;

function event(overrides: Partial<NostrEvent> = {}): NostrEvent {
  return {
    id: `e${overrides.created_at ?? 0}`,
    kind: 9,
    pubkey: "bb".repeat(32),
    created_at: NOW - 10,
    content: "hi",
    tags: [["h", "pizza"]],
    sig: "",
    ...overrides,
  } as NostrEvent;
}

describe("groupWindowTarget", () => {
  it("places a kind 9 in the group its h tag names", () => {
    expect(groupWindowTarget(event(), ["pizza", "pasta"])).toBe("pizza");
  });

  it("refuses kinds the REQ did not ask for", () => {
    // What a relay ignoring `kinds` sends: h-tagged, admin- or relay-signed.
    for (const kind of [9000, 9001, 9021, 7, 9321]) {
      expect(groupWindowTarget(event({ kind }), ["pizza"])).toBeUndefined();
    }
  });

  it("refuses a group this subscription did not ask for", () => {
    expect(groupWindowTarget(event(), ["pasta"])).toBeUndefined();
    expect(groupWindowTarget(event({ tags: [] }), ["pizza"])).toBeUndefined();
  });
});

describe("lastGroupMessage", () => {
  it("is the newest message of a newest-first window", () => {
    const window = [
      event({ created_at: NOW - 5 }),
      event({ created_at: NOW - 50 }),
    ];
    expect(lastGroupMessage(window, NOW)).toBe(window[0]);
  });

  it("skips messages dated past the unread count's own bound", () => {
    const window = [
      event({ created_at: NOW + NIP29_READ_MAX_FUTURE_SECS + 1 }),
      event({ created_at: NOW + NIP29_READ_MAX_FUTURE_SECS }),
      event({ created_at: NOW - 50 }),
    ];
    // Slight clock skew is tolerated; a year ahead is not.
    expect(lastGroupMessage(window, NOW)).toBe(window[1]);
  });

  it("has nothing to show when every message is from the future", () => {
    expect(
      lastGroupMessage([event({ created_at: NOW + 86_400 })], NOW),
    ).toBeUndefined();
    expect(lastGroupMessage([], NOW)).toBeUndefined();
    expect(lastGroupMessage(undefined, NOW)).toBeUndefined();
  });
});

describe("mergeGroupWindow", () => {
  it("keeps the window newest first and capped", () => {
    const merged = mergeGroupWindow(
      [event({ created_at: NOW - 30 })],
      [event({ created_at: NOW - 10 }), event({ created_at: NOW - 20 })],
      2,
    );
    expect(merged.map((e) => e.created_at)).toEqual([NOW - 10, NOW - 20]);
  });

  it("returns the same array when nothing is new", () => {
    const existing = [event({ created_at: NOW - 30 })];
    expect(mergeGroupWindow(existing, [...existing], 5)).toBe(existing);
  });
});
