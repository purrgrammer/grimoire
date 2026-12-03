import { describe, it, expect, vi, afterEach } from "vitest";
import {
  fetchInvoiceFromCallback,
  parseLnurlMetadata,
  resolveLightningAddress,
  validateZapSupport,
  type LnUrlPayResponse,
} from "./lnurl";

describe("validateZapSupport", () => {
  const validLnurlData: LnUrlPayResponse = {
    callback: "https://example.com/lnurl/callback",
    maxSendable: 100000000,
    minSendable: 1000,
    metadata: '[["text/plain","Zap me!"]]',
    tag: "payRequest",
    allowsNostr: true,
    nostrPubkey:
      "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d",
  };

  describe("valid zap support", () => {
    it("should pass validation for valid zap-enabled LNURL", () => {
      expect(() => validateZapSupport(validLnurlData)).not.toThrow();
    });

    it("should pass validation with commentAllowed field", () => {
      const withComment: LnUrlPayResponse = {
        ...validLnurlData,
        commentAllowed: 280,
      };
      expect(() => validateZapSupport(withComment)).not.toThrow();
    });
  });

  describe("allowsNostr validation", () => {
    it("should throw if allowsNostr is false", () => {
      const noZaps: LnUrlPayResponse = {
        ...validLnurlData,
        allowsNostr: false,
      };

      expect(() => validateZapSupport(noZaps)).toThrow(
        "This Lightning address does not support Nostr zaps",
      );
    });

    it("should throw if allowsNostr is missing", () => {
      const noFlag: LnUrlPayResponse = {
        ...validLnurlData,
        allowsNostr: undefined,
      };

      expect(() => validateZapSupport(noFlag)).toThrow(
        "This Lightning address does not support Nostr zaps",
      );
    });
  });

  describe("nostrPubkey validation", () => {
    it("should throw if nostrPubkey is missing", () => {
      const noPubkey: LnUrlPayResponse = {
        ...validLnurlData,
        nostrPubkey: undefined,
      };

      expect(() => validateZapSupport(noPubkey)).toThrow(
        "LNURL service missing nostrPubkey",
      );
    });

    it("should throw if nostrPubkey is invalid hex (too short)", () => {
      const shortPubkey: LnUrlPayResponse = {
        ...validLnurlData,
        nostrPubkey: "abc123",
      };

      expect(() => validateZapSupport(shortPubkey)).toThrow(
        "Invalid nostrPubkey format",
      );
    });

    it("should throw if nostrPubkey is invalid hex (too long)", () => {
      const longPubkey: LnUrlPayResponse = {
        ...validLnurlData,
        nostrPubkey:
          "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459dextra",
      };

      expect(() => validateZapSupport(longPubkey)).toThrow(
        "Invalid nostrPubkey format",
      );
    });

    it("should throw if nostrPubkey contains non-hex characters", () => {
      const invalidChars: LnUrlPayResponse = {
        ...validLnurlData,
        nostrPubkey:
          "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa45zz",
      };

      expect(() => validateZapSupport(invalidChars)).toThrow(
        "Invalid nostrPubkey format",
      );
    });

    it("should accept uppercase hex pubkey", () => {
      const uppercasePubkey: LnUrlPayResponse = {
        ...validLnurlData,
        nostrPubkey:
          "3BF0C63FCB93463407AF97A5E5EE64FA883D107EF9E558472C4EB9AAAEFA459D",
      };

      expect(() => validateZapSupport(uppercasePubkey)).not.toThrow();
    });

    it("should accept mixed case hex pubkey", () => {
      const mixedCasePubkey: LnUrlPayResponse = {
        ...validLnurlData,
        nostrPubkey:
          "3Bf0C63fcB93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459D",
      };

      expect(() => validateZapSupport(mixedCasePubkey)).not.toThrow();
    });
  });

  describe("edge cases", () => {
    it("should handle all optional fields as undefined", () => {
      const minimal: LnUrlPayResponse = {
        callback: "https://example.com/callback",
        maxSendable: 1000000,
        minSendable: 1000,
        metadata: '[["text/plain","Minimal"]]',
        tag: "payRequest",
        allowsNostr: true,
        nostrPubkey:
          "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d",
        commentAllowed: undefined,
      };

      expect(() => validateZapSupport(minimal)).not.toThrow();
    });
  });
});

describe("parseLnurlMetadata", () => {
  it("reads the description and identifier of a lightning address payment", () => {
    expect(
      parseLnurlMetadata(
        '[["text/plain","Payment to alice"],["text/identifier","alice@example.com"]]',
      ),
    ).toEqual({
      description: "Payment to alice",
      identifier: "alice@example.com",
    });
  });

  it("reads a description without an identifier", () => {
    expect(parseLnurlMetadata('[["text/plain","Zap me!"]]')).toEqual({
      description: "Zap me!",
      identifier: undefined,
    });
  });

  it("falls back to text/email for the identifier", () => {
    expect(parseLnurlMetadata('[["text/email","bob@example.com"]]')).toEqual({
      description: undefined,
      identifier: "bob@example.com",
    });
  });

  it("ignores images, long descriptions and unknown mime types", () => {
    expect(
      parseLnurlMetadata(
        JSON.stringify([
          ["image/png;base64", "iVBORw0KGgo="],
          ["text/long-desc", "a much longer text"],
          ["application/x-unknown", "?"],
          ["text/plain", "Coffee"],
        ]),
      ),
    ).toEqual({ description: "Coffee", identifier: undefined });
  });

  it("keeps the first entry of a repeated type", () => {
    expect(
      parseLnurlMetadata('[["text/plain","first"],["text/plain","second"]]')
        ?.description,
    ).toBe("first");
  });

  it("returns null for ordinary descriptions", () => {
    for (const plain of ["coffee", "", "  ", "[not json", "[1] beer", "42"]) {
      expect(parseLnurlMetadata(plain), plain).toBeNull();
    }
  });

  it("returns null for JSON that is not a metadata array", () => {
    for (const json of [
      "{}",
      "null",
      '"text/plain"',
      "[]",
      "[1,2,3]",
      '[["text/plain"]]',
      '[["text/plain",""]]',
      '[["text/plain","   "]]',
      '[{"text/plain":"x"}]',
      '[["image/png;base64","iVBORw0KGgo="]]',
      JSON.stringify({ kind: 9734, pubkey: "a".repeat(64) }),
    ]) {
      expect(parseLnurlMetadata(json), json).toBeNull();
    }
  });

  it("skips entries whose mime or content is not a string", () => {
    expect(
      parseLnurlMetadata(
        JSON.stringify([
          ["text/plain", { toString: "x" }],
          ["text/plain", 7],
          [null, "x"],
          ["text/identifier", ["a@b.c"]],
          ["text/plain", "ok"],
        ]),
      ),
    ).toEqual({ description: "ok", identifier: undefined });
  });

  it("does not present a non-address as an identifier", () => {
    expect(
      parseLnurlMetadata(
        '[["text/plain","x"],["text/identifier","<img src=x onerror=alert(1)>"]]',
      ),
    ).toEqual({ description: "x", identifier: undefined });
    expect(
      parseLnurlMetadata('[["text/identifier","not an address"]]'),
    ).toBeNull();
  });

  it("returns markup as inert text, untouched", () => {
    expect(
      parseLnurlMetadata('[["text/plain","<script>alert(1)</script>"]]')
        ?.description,
    ).toBe("<script>alert(1)</script>");
  });

  it("is not tripped by prototype-polluting keys", () => {
    expect(
      parseLnurlMetadata('[["__proto__","x"],["constructor","y"]]'),
    ).toBeNull();
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("refuses non-strings and oversized input without parsing it", () => {
    expect(parseLnurlMetadata(undefined)).toBeNull();
    expect(parseLnurlMetadata(null)).toBeNull();
    expect(parseLnurlMetadata([["text/plain", "x"]])).toBeNull();
    const huge = JSON.stringify([["text/plain", "x".repeat(200_001)]]);
    expect(parseLnurlMetadata(huge)).toBeNull();
  });

  it("caps the length of what it returns", () => {
    const long = JSON.stringify([["text/plain", "y".repeat(5000)]]);
    expect(parseLnurlMetadata(long)?.description).toHaveLength(640);
  });

  it("survives deeply nested input", () => {
    const deep = "[".repeat(50_000) + "]".repeat(50_000);
    expect(() => parseLnurlMetadata(deep)).not.toThrow();
    expect(parseLnurlMetadata(deep)).toBeNull();
  });
});

describe("lnurl fetch errors keep their cause", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function abortError(): Error {
    const err = new Error("The operation was aborted");
    err.name = "AbortError";
    return err;
  }

  it("resolveLightningAddress wraps a timeout with the AbortError as cause", async () => {
    const cause = abortError();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));
    const thrown = await resolveLightningAddress("alice@example.invalid").then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((thrown as Error).message).toBe(
      "Lightning address request timed out. Please try again.",
    );
    expect((thrown as Error).cause).toBe(cause);
  });

  it("resolveLightningAddress wraps a non-Error rejection as cause", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue("boom"));
    const thrown = await resolveLightningAddress("alice@example.invalid").then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((thrown as Error).message).toBe(
      "Failed to resolve Lightning address: boom",
    );
    expect((thrown as Error).cause).toBe("boom");
  });

  it("fetchInvoiceFromCallback wraps a timeout with the AbortError as cause", async () => {
    const cause = abortError();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));
    const thrown = await fetchInvoiceFromCallback(
      "https://example.invalid/cb",
      1000,
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((thrown as Error).message).toBe(
      "Invoice request timed out. Please try again.",
    );
    expect((thrown as Error).cause).toBe(cause);
  });
});
