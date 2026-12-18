/**
 * `getScrupleTip` caches the decoded tip on the event object, with
 * applesauce's per-event cache. The same tip renders in a feed row, a compact
 * row and embeds; the token's BLAKE3 checksum must run once per event, and
 * the cached answer must be exactly the uncached one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Blake3 from "@noble/hashes/blake3.js";

const hashes = vi.hoisted(() => ({ calls: 0 }));

vi.mock("@noble/hashes/blake3.js", async (importOriginal) => {
  const real = await importOriginal<typeof Blake3>();
  const counted = Object.assign((...args: Parameters<typeof real.blake3>) => {
    hashes.calls++;
    return real.blake3(...args);
  }, real.blake3);
  return { ...real, blake3: counted };
});

import { getScrupleTip, parseScrupleTip } from "./scruple-tip";
import { buildTip } from "@/test/scruple-tip-fixtures";

beforeEach(() => {
  hashes.calls = 0;
});

describe("getScrupleTip", () => {
  it.each([
    ["valid", () => buildTip({ amounts: [1500n, 2500n] })],
    ["invalid", () => buildTip({ scash: "scashAAAAA" })],
  ])("equals the uncached result: %s", (_label, make) => {
    const event = make();
    const fresh = parseScrupleTip(make());
    expect(getScrupleTip(event)).toEqual(fresh);
    expect(getScrupleTip(event)).toEqual(fresh);
  });

  it("decodes an event once, however many times it is shown", () => {
    const event = buildTip();
    hashes.calls = 0;
    const first = getScrupleTip(event);
    const once = hashes.calls;
    expect(once).toBeGreaterThan(0);
    expect(getScrupleTip(event)).toBe(first);
    expect(getScrupleTip(event)).toBe(first);
    expect(hashes.calls).toBe(once);
  });

  it("does not throw on an event it cannot cache on", () => {
    const frozen = Object.freeze(buildTip());
    expect(getScrupleTip(frozen)).toEqual(parseScrupleTip(frozen));
  });
});
