import { describe, expect, it } from "vitest";

import { buildNicknameLookup, sanitizeNickname } from "./nickname-display";

const A = "aa".repeat(32);
const B = "bb".repeat(32);
const C = "cc".repeat(32);

describe("sanitizeNickname", () => {
  it("strips invisible format characters a name could reorder or disguise itself with", () => {
    // U+202E RIGHT-TO-LEFT OVERRIDE, U+200B ZERO WIDTH SPACE.
    expect(sanitizeNickname("ad‮min​")).toBe("admin");
  });

  it("collapses whitespace and trims", () => {
    expect(sanitizeNickname("  Lamp   lighter \t")).toBe("Lamp lighter");
  });
});

describe("buildNicknameLookup", () => {
  it("is null when the community sets none, so UserName stays untouched", () => {
    expect(buildNicknameLookup(undefined)).toBeNull();
    expect(buildNicknameLookup({ [A]: "​ " })).toBeNull();
  });

  it("tags every nickname with a key prefix, kept out of the text", () => {
    const lookup = buildNicknameLookup({ [C]: "Owl" })!;
    expect(lookup(C)).toEqual({
      text: "Owl",
      tag: "cccccccc",
      collides: false,
    });
  });

  it("reports members whose names read the same, with the same 8-hex tag", () => {
    const lookup = buildNicknameLookup({ [A]: "Mod", [B]: "mod", [C]: "Owl" })!;
    expect(lookup(A)).toEqual({ text: "Mod", tag: "aaaaaaaa", collides: true });
    expect(lookup(B)).toEqual({ text: "mod", tag: "bbbbbbbb", collides: true });
    expect(lookup(C)?.tag).toBe("cccccccc");
  });

  it("catches a collision hidden behind an invisible character", () => {
    const lookup = buildNicknameLookup({ [A]: "Mod", [B]: "M\u200Bod" })!;
    expect(lookup(B)?.collides).toBe(true);
  });

  it("can't be imitated by typing a tag, since the tag is never text (review of #480)", () => {
    const lookup = buildNicknameLookup({ [A]: "Mod", [C]: "Mod aaaa" })!;
    expect(lookup(C)).toEqual({
      text: "Mod aaaa",
      tag: "cccccccc",
      collides: false,
    });
  });

  it("treats names that render alike after normalization as the same (review of #480)", () => {
    const lookup = buildNicknameLookup({
      [A]: "Caf\u00e9",
      [B]: "Cafe\u0301",
    })!;
    expect(lookup(A)?.collides).toBe(true);
    expect(lookup(B)?.collides).toBe(true);
    const mod = buildNicknameLookup({ [A]: "Mod", [C]: "\uFF2D\uFF4F\uFF44" })!;
    expect(mod(C)?.collides).toBe(true);
  });
});
