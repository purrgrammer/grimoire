import { describe, it, expect } from "vitest";
import {
  buildSpellDisplayFilter,
  decodeSpell,
  tryDecodeSpell,
} from "./spell-conversion";
import type { SpellEvent } from "@/types/spell";

function spellEvent(tags: string[][]): SpellEvent {
  return {
    id: "test-id",
    pubkey: "test-pubkey",
    created_at: 1234567890,
    kind: 777,
    tags,
    content: "Test spell",
    sig: "test-sig",
  } as SpellEvent;
}

describe("tryDecodeSpell", () => {
  it("returns the decoded spell", () => {
    const event = spellEvent([
      ["cmd", "REQ"],
      ["k", "1"],
    ]);
    const result = tryDecodeSpell(event);
    expect(result).toEqual({ ok: true, spell: decodeSpell(event) });
  });

  it("returns the decode error message instead of throwing", () => {
    const result = tryDecodeSpell(spellEvent([["cmd", "DELETE"]]));
    expect(result).toEqual({
      ok: false,
      error: "Invalid spell command type: DELETE",
    });
  });
});

describe("buildSpellDisplayFilter", () => {
  it("shows relative since/until from the tags", () => {
    const event = spellEvent([
      ["cmd", "REQ"],
      ["k", "1"],
      ["since", "7d"],
      ["until", "now"],
    ]);
    const spell = decodeSpell(event);
    expect(buildSpellDisplayFilter(spell, event)).toEqual({
      ...spell.filter,
      since: "7d",
      until: "now",
    });
  });

  it("keeps absolute timestamps from the decoded filter", () => {
    const event = spellEvent([
      ["cmd", "REQ"],
      ["k", "1"],
      ["since", "1700000000"],
    ]);
    const spell = decodeSpell(event);
    const display = buildSpellDisplayFilter(spell, event);
    expect(display.since).toBe(1700000000);
    expect(display).not.toHaveProperty("until");
  });

  it("does not mutate the decoded filter", () => {
    const event = spellEvent([
      ["cmd", "REQ"],
      ["k", "1"],
      ["since", "7d"],
    ]);
    const spell = decodeSpell(event);
    buildSpellDisplayFilter(spell, event);
    expect(spell.filter.since).toBeUndefined();
  });
});
