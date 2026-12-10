/**
 * URLs that came from an event, a relay, a profile or a napplet are hostile
 * until parsed. React refuses a `javascript:` URL in `href`, but nothing
 * guards `window.open`: an unvalidated scheme there runs in grimoire's
 * origin, next to the account store in localStorage.
 */

/**
 * Accept only absolute http(s) URLs. `new URL()` lowercases the scheme and
 * strips the whitespace and tab/newline characters a browser would, so
 * spelling variants of another scheme resolve to that scheme and are
 * refused; percent-encoding and HTML entities leave no valid scheme at all,
 * and relative paths have no base to resolve against.
 */
export function safeHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Open an untrusted URL in a new tab, if and only if it is http(s).
 *
 * Goes through `window.open`, so the Android shell's override still routes
 * grimoire links in-app and hands the rest to the system browser. Returns
 * whether anything was opened; an unsafe URL is ignored.
 */
export function openHttpUrl(value: unknown): boolean {
  const url = safeHttpUrl(value);
  if (!url) return false;
  // eslint-disable-next-line no-restricted-properties -- the checked sink
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}
