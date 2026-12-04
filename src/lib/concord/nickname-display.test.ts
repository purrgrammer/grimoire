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

  it("suffixes every member whose name reads the same as another's", () => {
    const lookup = buildNicknameLookup({ [A]: "Mod", [B]: "mod", [C]: "Owl" })!;
    expect(lookup(A)).toEqual({ text: "Mod (aaaa)", collides: true });
    expect(lookup(B)).toEqual({ text: "mod (bbbb)", collides: true });
    expect(lookup(C)).toEqual({ text: "Owl", collides: false });
  });

  it("catches a collision hidden behind an invisible character", () => {
    const lookup = buildNicknameLookup({ [A]: "Mod", [B]: "M​od" })!;
    expect(lookup(B)?.collides).toBe(true);
  });

  it("suffixes a name typed to imitate another member's suffix (review of #480)", () => {
    const lookup = buildNicknameLookup({
      [A]: "Mod",
      [B]: "Mod",
      [C]: "Mod (aaaa)",
    })!;
    expect(lookup(A)?.text).toBe("Mod (aaaa)");
    expect(lookup(C)?.text).toBe("Mod (aaaa) (cccc)");
  });

  it("treats names that render alike after normalization as the same (review of #480)", () => {
    const lookup = buildNicknameLookup({
      [A]: "Caf\u00e9",
      [B]: "Cafe\u0301",
      [C]: "\uFF2D\uFF4F\uFF44",
    })!;
    expect(lookup(A)?.collides).toBe(true);
    expect(lookup(B)?.collides).toBe(true);
    const mod = buildNicknameLookup({ [A]: "Mod", [C]: "\uFF2D\uFF4F\uFF44" })!;
    expect(mod(C)?.collides).toBe(true);
  });
});
