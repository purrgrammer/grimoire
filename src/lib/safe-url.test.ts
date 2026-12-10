// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHttpUrl, resolveHttpUrl, safeHref, safeHttpUrl } from "./safe-url";

/**
 * URLs from events reach `window.open`, which — unlike React's `href` —
 * runs any scheme it is handed in grimoire's origin. Only http(s) may pass.
 */
const UNSAFE: Array<[string, string]> = [
  ["javascript", "javascript:void(0)"],
  ["mixed case", "JaVaScRiPt:void(0)"],
  ["leading space", " javascript:void(0)"],
  ["leading control char", "\u0001javascript:void(0)"],
  ["embedded tab", "java\tscript:void(0)"],
  ["embedded newline", "java\nscript:void(0)"],
  ["embedded CR", "java\rscript:void(0)"],
  ["data", "data:text/html,<p>x</p>"],
  ["vbscript", "vbscript:msgbox(1)"],
  ["percent-encoded scheme", "%6Aavascript:void(0)"],
  ["HTML entity scheme", "&#106;avascript:void(0)"],
  ["file", "file:///etc/passwd"],
  ["blob", "blob:https://example.com/0000"],
  ["ftp", "ftp://example.com/x"],
  ["relative path", "/foo/bar"],
  ["protocol-relative", "//evil.example/x"],
  ["bare host", "example.com"],
  ["empty", ""],
  ["whitespace", "   "],
];

describe("safeHttpUrl", () => {
  it.each(UNSAFE)("refuses %s", (_label, value) => {
    expect(safeHttpUrl(value)).toBeUndefined();
  });

  it("refuses non-strings", () => {
    expect(safeHttpUrl(undefined)).toBeUndefined();
    expect(safeHttpUrl(null)).toBeUndefined();
    expect(safeHttpUrl(42)).toBeUndefined();
    expect(
      safeHttpUrl({ toString: () => "https://a.example" }),
    ).toBeUndefined();
  });

  it("accepts http and https, normalised", () => {
    expect(safeHttpUrl("https://blossom.example")).toBe(
      "https://blossom.example/",
    );
    expect(safeHttpUrl("  HTTPS://Blossom.Example/x ")).toBe(
      "https://blossom.example/x",
    );
    expect(safeHttpUrl("http://localhost:3000/a?b=c#d")).toBe(
      "http://localhost:3000/a?b=c#d",
    );
  });
});

describe("openHttpUrl", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(UNSAFE)("does not open %s", (_label, value) => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    expect(openHttpUrl(value)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it("opens https in a new tab without an opener or referrer", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    expect(openHttpUrl("https://blossom.example/x")).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      "https://blossom.example/x",
      "_blank",
      "noopener,noreferrer",
    );
  });
});

describe("safeHref", () => {
  it.each(UNSAFE)("refuses %s", (_label, value) => {
    expect(safeHref(value)).toBeUndefined();
  });

  it("accepts http(s) by default, normalised", () => {
    expect(safeHref(" HTTPS://A.example/x ")).toBe("https://a.example/x");
  });

  it("accepts another scheme only when the caller lists it", () => {
    expect(safeHref("mailto:a@b.example")).toBeUndefined();
    expect(safeHref("mailto:a@b.example", ["mailto:"])).toBe(
      "mailto:a@b.example",
    );
    expect(safeHref("MAILTO:a@b.example", ["mailto:"])).toBe(
      "mailto:a@b.example",
    );
    expect(safeHref("nostr:npub1x", ["nostr:"])).toBe("nostr:npub1x");
    // A listed scheme does not open the door to others.
    expect(safeHref("data:text/html,x", ["mailto:"])).toBeUndefined();
    expect(safeHref("https://a.example/", ["mailto:"])).toBeUndefined();
  });
});

describe("resolveHttpUrl", () => {
  it("returns an absolute http(s) URL whatever the base", () => {
    expect(resolveHttpUrl("https://a.example/x", "data:,")).toBe(
      "https://a.example/x",
    );
  });

  it("resolves a relative URL against an http(s) base", () => {
    expect(resolveHttpUrl("img.png", "https://blog.example/p/1")).toBe(
      "https://blog.example/p/img.png",
    );
  });

  it.each([
    "data:text/html,<script>alert(1)</script>",
    "javascript:alert(1)//",
    "vbscript:msgbox(1)",
    "blob:https://a.example/0",
    "not a url",
  ])("refuses to resolve against the base %s", (base) => {
    for (const rel of ["#x", "?q", "img.png", "/abs"]) {
      expect(resolveHttpUrl(rel, base)).toBeUndefined();
    }
  });

  // Against a safe base the worst a hostile value can become is an http(s)
  // URL — an encoded "scheme" is just a path segment on the base's site.
  it.each(UNSAFE)("makes %s http(s) or drops it", (_l, value) => {
    const r = resolveHttpUrl(value, "https://blog.example/");
    if (r !== undefined) expect(new URL(r).protocol).toBe("https:");
  });

  it("drops a relative URL with no base", () => {
    expect(resolveHttpUrl("img.png", null)).toBeUndefined();
  });
});
