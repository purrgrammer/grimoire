import { describe, expect, it } from "vitest";
import { getOrderTitle, getPremium } from "./nip69-helpers";
import type { NostrEvent } from "@/types/nostr";

const order = (tags: string[][]): NostrEvent => ({
  id: "id",
  pubkey: "pk",
  created_at: 1,
  kind: 38383,
  tags,
  content: "",
  sig: "sig",
});

describe("getOrderTitle", () => {
  it("fiat and sats", () => {
    expect(
      getOrderTitle(
        order([
          ["k", "sell"],
          ["fa", "100"],
          ["f", "USD"],
          ["amt", "50000"],
        ]),
      ),
    ).toBe("SELL 100 USD (50000 sats)");
  });

  it("fiat range at market price", () => {
    expect(
      getOrderTitle(
        order([
          ["k", "buy"],
          ["fa", "10", "20"],
          ["f", "EUR"],
          ["premium", "2"],
        ]),
      ),
    ).toBe("BUY 10 - 20 EUR (Premium 2%)");
  });

  it("sats with no fiat prints the sats, not an empty amount", () => {
    // Was "BUY  sats (Premium undefined%)".
    expect(
      getOrderTitle(
        order([
          ["k", "buy"],
          ["amt", "1000"],
        ]),
      ),
    ).toBe("BUY 1000 sats");
  });

  it("never prints undefined", () => {
    // Was "BUY  undefined (Premium undefined%)".
    expect(getOrderTitle(order([["k", "buy"]]))).toBe("BUY");
    expect(
      getOrderTitle(
        order([
          ["k", "buy"],
          ["fa", "10"],
        ]),
      ),
    ).toBe("BUY 10");
  });

  it("formats sats with the given formatter", () => {
    expect(
      getOrderTitle(
        order([
          ["k", "buy"],
          ["amt", "50000"],
        ]),
        (n) => n.toLocaleString("en-US"),
      ),
    ).toBe("BUY 50,000 sats");
  });

  it("no k tag gives no title", () => {
    expect(getOrderTitle(order([["fa", "10"]]))).toBeUndefined();
  });
});

describe("getPremium", () => {
  it("keeps a fractional premium", () => {
    // Was 1 (parseInt).
    expect(getPremium(order([["premium", "1.5"]]))).toBe(1.5);
    expect(getPremium(order([["premium", "-0.25"]]))).toBe(-0.25);
  });
});
