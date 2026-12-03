import { describe, expect, it } from "vitest";
import { formatPublishedAt } from "./published-at";

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const ago = (ms: number) => Math.floor((NOW - ms) / 1000);

describe("formatPublishedAt", () => {
  it("says just now under a minute", () => {
    expect(formatPublishedAt(ago(30_000), NOW)).toBe("just now");
  });

  it("counts minutes under an hour", () => {
    expect(formatPublishedAt(ago(5 * 60_000), NOW)).toBe("5m ago");
  });

  it("counts hours under a day", () => {
    expect(formatPublishedAt(ago(3 * 3_600_000), NOW)).toBe("3h ago");
  });

  it("falls back to a local date after a day", () => {
    const ts = ago(3 * 86_400_000);
    expect(formatPublishedAt(ts, NOW)).toBe(
      new Date(ts * 1000).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
    );
  });
});
