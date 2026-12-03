const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * "just now" / "5m ago" / "3h ago" within a day, else a short local date.
 *
 * Reads the clock, so it is not a pure render computation; it lives outside
 * the component for the same reason `formatTimestamp` in useLocale does —
 * the value is meant to be as fresh as the render that shows it. `now` is a
 * parameter for tests.
 */
export function formatPublishedAt(
  timestamp: number,
  now: number = Date.now(),
): string {
  const date = new Date(timestamp * 1000);
  const diff = now - date.getTime();
  if (diff < DAY_MS) {
    const hours = Math.floor(diff / HOUR_MS);
    if (hours === 0) {
      const minutes = Math.floor(diff / (60 * 1000));
      return minutes === 0 ? "just now" : `${minutes}m ago`;
    }
    return `${hours}h ago`;
  }
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
