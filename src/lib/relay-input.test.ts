import { describe, expect, it } from "vitest";
import { parseRelayInput } from "./relay-input";
import { normalizeRelayURL } from "./relay-url";

describe("parseRelayInput", () => {
  it("ignores blank input", () => {
    expect(parseRelayInput("")).toBeNull();
    expect(parseRelayInput("   ")).toBeNull();
  });

  it("adds wss:// when no scheme is given", () => {
    expect(parseRelayInput(" relay.example.com ")).toEqual({
      ok: true,
      url: normalizeRelayURL("wss://relay.example.com"),
    });
  });

  it("keeps an explicit ws:// scheme", () => {
    expect(parseRelayInput("ws://localhost:7777")).toEqual({
      ok: true,
      url: normalizeRelayURL("ws://localhost:7777"),
    });
  });

  it("rejects an unparseable URL", () => {
    expect(parseRelayInput("relay.example.com:notaport")).toEqual({
      ok: false,
      error: "Invalid relay URL",
    });
  });
});
