import { describe, it, expect } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  type NostrEvent,
} from "nostr-tools/pure";
import { getEventValidity, isEventValid } from "./event-validity";

/**
 * A signed event as a relay would deliver it: parsed from JSON, so it carries
 * none of the symbols `finalizeEvent` leaves on the object it signed — in
 * particular not nostr-tools' "already verified" memo, which a spread copy
 * WOULD carry along with the tampered field.
 */
function signed(overrides: Partial<NostrEvent> = {}): NostrEvent {
  const event = finalizeEvent(
    { kind: 1, created_at: 1_700_000_000, tags: [], content: "hello" },
    generateSecretKey(),
  );
  return { ...JSON.parse(JSON.stringify(event)), ...overrides };
}

describe("getEventValidity", () => {
  it("accepts a correctly signed event", () => {
    expect(getEventValidity(signed())).toEqual({ valid: true });
  });

  it("rejects altered content: the id no longer matches", () => {
    expect(getEventValidity(signed({ content: "forged" }))).toEqual({
      valid: false,
      reason: "id",
    });
  });

  it("rejects an event re-attributed to another pubkey", () => {
    const victim = signed();
    expect(getEventValidity(signed({ pubkey: victim.pubkey }))).toEqual({
      valid: false,
      reason: "id",
    });
  });

  it("rejects a matching id with a signature from someone else", () => {
    const other = signed({ content: "other" });
    expect(getEventValidity(signed({ sig: other.sig }))).toEqual({
      valid: false,
      reason: "signature",
    });
  });

  it.each([
    ["non-hex sig", { sig: "z".repeat(128) }],
    ["short sig", { sig: "ab" }],
    ["uppercase id", { id: "A".repeat(64) }],
    ["non-hex pubkey", { pubkey: "nope" }],
    ["non-string tag value", { tags: [["e", 1]] as unknown as string[][] }],
    ["non-string sig", { sig: 5 as unknown as string }],
  ])("reports %s as malformed instead of throwing", (_name, overrides) => {
    expect(getEventValidity(signed(overrides))).toEqual({
      valid: false,
      reason: "malformed",
    });
  });

  it("computes the verdict once per event object", () => {
    const other = signed({ content: "other" });
    const bad = signed({ sig: other.sig });

    // A failed verdict is a fresh object each time it is COMPUTED, so getting
    // the same one back means the second call did no work.
    expect(getEventValidity(bad)).toBe(getEventValidity(bad));
    expect(isEventValid(bad)).toBe(false);
  });
});
