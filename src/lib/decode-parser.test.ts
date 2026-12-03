import { describe, it, expect } from "vitest";
import { decodeNostr } from "./decode-parser";

describe("decodeNostr", () => {
  it("keeps the nip19 decode error as the cause", () => {
    let thrown: unknown;
    try {
      decodeNostr("npub1notvalid");
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);
    const err = thrown as Error;
    expect(err.message).toMatch(/^Failed to decode: /);
    expect(err.cause).toBeInstanceOf(Error);
    expect(err.message).toBe(
      `Failed to decode: ${(err.cause as Error).message}`,
    );
  });
});
