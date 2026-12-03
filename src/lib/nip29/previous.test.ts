import { describe, it, expect } from "vitest";
import {
  isPreviousRejection,
  pickPreviousRefs,
  previousTags,
  PREVIOUS_REF_COUNT,
} from "./previous";
import type { NostrEvent } from "@/types/nostr";

const ME = "aa".repeat(32);
const OTHER = "bb".repeat(32);
const NOW = 1_800_000_000;

function event(n: number, overrides: Partial<NostrEvent> = {}): NostrEvent {
  return {
    id: n.toString(16).padStart(8, "0").padEnd(64, "f"),
    kind: 9,
    pubkey: OTHER,
    created_at: NOW - 1000 + n,
    content: "",
    tags: [["h", "g"]],
    sig: "",
    ...overrides,
  } as NostrEvent;
}

describe("pickPreviousRefs", () => {
  it("takes the first 8 characters of the newest events, newest first", () => {
    const refs = pickPreviousRefs(
      [event(1), event(5), event(3), event(2)],
      ME,
      NOW,
    );
    expect(refs).toEqual(["00000005", "00000003", "00000002"]);
    expect(refs).toHaveLength(PREVIOUS_REF_COUNT);
  });

  it("excludes the sender's own events", () => {
    const refs = pickPreviousRefs(
      [event(1), event(2), event(3, { pubkey: ME }), event(4, { pubkey: ME })],
      ME,
      NOW,
    );
    expect(refs).toEqual(["00000002", "00000001"]);
  });

  it("references nothing when only the sender has written", () => {
    expect(pickPreviousRefs([event(1, { pubkey: ME })], ME, NOW)).toEqual([]);
    expect(pickPreviousRefs([], ME, NOW)).toEqual([]);
  });

  it("skips events dated in the future", () => {
    const refs = pickPreviousRefs(
      [event(1), event(2, { created_at: NOW + 3600 })],
      ME,
      NOW,
    );
    expect(refs).toEqual(["00000001"]);
  });

  it("only looks at the last 50 events seen", () => {
    // 50 of the sender's own newer events push everyone else's out of the
    // window the NIP allows references from.
    const mine = Array.from({ length: 50 }, (_, i) =>
      event(100 + i, { pubkey: ME }),
    );
    expect(pickPreviousRefs([event(1), ...mine], ME, NOW)).toEqual([]);
  });

  it("does not reorder the caller's array", () => {
    const events = [event(1), event(3), event(2)];
    pickPreviousRefs(events, ME, NOW);
    expect(events.map((e) => e.id.slice(0, 8))).toEqual([
      "00000001",
      "00000003",
      "00000002",
    ]);
  });
});

describe("previousTags", () => {
  it("puts every reference in ONE tag — relays read only the first", () => {
    expect(previousTags(["eb96c864", "2db75638", "b5d1065f"])).toEqual([
      ["previous", "eb96c864", "2db75638", "b5d1065f"],
    ]);
  });

  it("emits no tag at all without references", () => {
    expect(previousTags([])).toEqual([]);
  });
});

describe("isPreviousRejection", () => {
  it("recognises what relay29 and pyramid answer", () => {
    expect(
      isPreviousRejection(
        new Error(
          "Failed to publish to any relay. Errors: wss://r/: previous id 'eb96c864' wasn't found in this relay",
        ),
      ),
    ).toBe(true);
    expect(
      isPreviousRejection("previous id 'eb96c864' wasn't found in this group"),
    ).toBe(true);
  });

  it("leaves other refusals alone", () => {
    expect(isPreviousRejection(new Error("blocked: unknown member"))).toBe(
      false,
    );
    expect(isPreviousRejection(new Error("auth-required: need auth"))).toBe(
      false,
    );
  });
});
