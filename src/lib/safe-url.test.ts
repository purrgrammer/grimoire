// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHttpUrl, safeHttpUrl } from "./safe-url";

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
