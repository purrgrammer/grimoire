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
  return safeHref(value);
}

const HTTP_SCHEMES: readonly string[] = ["https:", "http:"];

/**
 * The `href` for a link built from event, profile or tag data: the parsed
 * URL when its scheme is in `schemes` (http(s) by default), else undefined —
 * which React renders as an anchor with no `href`, i.e. plain text.
 *
 * React only refuses `javascript:`; `data:`, `vbscript:`, `file:`, `blob:`
 * and the rest reach the DOM untouched. Pass `schemes` only where a link is
 * meant to hand off to another app (`mailto:`, `lightning:`), lowercase and
 * with the trailing colon, the way `URL.protocol` reports them.
 */
export function safeHref(
  value: unknown,
  schemes: readonly string[] = HTTP_SCHEMES,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    if (!schemes.includes(url.protocol)) return undefined;
    return url.href;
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

/**
 * Resolve a possibly relative URL from event content against the event's
 * own base (an article's `r` tag), keeping only an http(s) result. The base
 * is event data too: an opaque one such as `data:` would otherwise turn a
 * `#fragment` or `?query` into a `data:` URL.
 */
export function resolveHttpUrl(
  value: unknown,
  base: unknown,
): string | undefined {
  const absolute = safeHref(value);
  if (absolute) return absolute;
  if (typeof value !== "string" || !value.trim()) return undefined;
  const safeBase = safeHref(base);
  if (!safeBase) return undefined;
  try {
    return safeHref(new URL(value.trim(), safeBase).href);
  } catch {
    return undefined;
  }
}
