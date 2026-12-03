/**
 * Blossom retrieval fallback (BUD-03 "Client Retrieval Implementation").
 *
 * A Blossom URL names its content: the sha256 is in the path, so when the host
 * that was linked stops serving the blob, the same bytes can be asked for at
 * `<server>/<sha256>` on any other server. BUD-03 says to look in the event
 * author's kind 10063 list first.
 *
 * Everything here is pure or dependency-injected — no singletons — so the
 * bounds can be tested without a network. `src/services/blossom-fallback.ts`
 * wires the real one.
 *
 * Every input is hostile: the URL comes from event content and the server list
 * from a relay. So the bounds are part of the contract, not tuning:
 *
 * - only http(s) blob-addressed URLs are ever probed
 * - at most {@link MAX_CANDIDATES} servers per blob, one at a time
 * - at most {@link MAX_CONCURRENT_PROBES} HEAD requests in flight app-wide
 * - each HEAD is abandoned after {@link PROBE_TIMEOUT_MS}
 * - a blob is resolved once: concurrent callers share the in-flight promise,
 *   and both a hit and a miss are remembered
 * - a server that fails at the network level is left alone for a while
 */

import { getHashFromURL } from "blossom-client-sdk/helpers/url";

/** Servers tried for one blob, across every list consulted. */
export const MAX_CANDIDATES = 6;
/** HEAD requests in flight at once, across every blob. */
export const MAX_CONCURRENT_PROBES = 4;
/** How long one HEAD may take. */
export const PROBE_TIMEOUT_MS = 5_000;
/** How long "not found anywhere" is believed before asking again. */
export const NEGATIVE_TTL_MS = 5 * 60_000;
/** How long an unreachable server is skipped. */
export const SERVER_BACKOFF_MS = 5 * 60_000;
/** Remembered blobs. Oldest are dropped first. */
export const MAX_CACHE_ENTRIES = 500;

/** Extensions are echoed into the candidate URL, so keep them boring. */
const EXTENSION_RE = /\.([0-9a-z]{1,8})$/i;

export interface BlobAddress {
  /** Lowercase hex. */
  sha256: string;
  /** Without the dot, as written in the URL. */
  extension?: string;
  /** Origin of the URL the blob was linked at. */
  origin: string;
}

/**
 * Read the blob address out of a URL, or `null` when it is not one.
 *
 * Per BUD-03 the hash is the LAST 64-hex run in the URL, which also recovers
 * hashes from some non-Blossom CDNs. Anything that is not http(s) — `blob:`,
 * `data:`, a decrypted object URL — is not an address.
 */
export function parseBlobUrl(url: string): BlobAddress | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;

  const sha256 = getHashFromURL(parsed);
  if (!sha256) return null;

  const extension = EXTENSION_RE.exec(parsed.pathname)?.[1];
  return {
    sha256: sha256.toLowerCase(),
    ...(extension ? { extension } : {}),
    origin: parsed.origin,
  };
}

/** Origin of a server-list entry, or `null` when it is not an http(s) URL. */
function serverOrigin(server: string): string | null {
  try {
    const parsed = new URL(server);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    // No credentials in a URL we are about to request.
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * The URLs worth probing for a blob, in list order.
 *
 * Deduped by origin, never the origin that just failed, and capped — a list
 * with a thousand `server` tags costs the same as one with six.
 */
export function buildFallbackCandidates(
  address: BlobAddress,
  servers: readonly string[],
  max: number = MAX_CANDIDATES,
): string[] {
  const seen = new Set<string>([address.origin]);
  const candidates: string[] = [];

  for (const server of servers) {
    if (candidates.length >= max) break;
    const origin = serverOrigin(server);
    if (!origin || seen.has(origin)) continue;
    seen.add(origin);
    candidates.push(
      address.extension
        ? `${origin}/${address.sha256}.${address.extension}`
        : `${origin}/${address.sha256}`,
    );
  }

  return candidates;
}

export interface BlobFallbackDeps {
  /** Blossom servers of a pubkey (kind 10063), most trusted first. */
  getServers: (pubkey: string) => Promise<string[]>;
  fetch: typeof fetch;
  now?: () => number;
}

export interface BlobFallbackResolver {
  /**
   * A working URL for the blob `url` points at, or `null`.
   *
   * `pubkeys` are whose server lists to consult, in order — the event author
   * first. Resolves `null` at once for anything that is not a blob URL.
   */
  resolve: (
    url: string,
    pubkeys: readonly (string | undefined)[],
  ) => Promise<string | null>;
}

type CacheEntry =
  | { state: "pending"; promise: Promise<string | null> }
  | { state: "found"; url: string }
  | { state: "missing"; until: number };

export function createBlobFallbackResolver(
  deps: BlobFallbackDeps,
): BlobFallbackResolver {
  const now = deps.now ?? Date.now;
  const cache = new Map<string, CacheEntry>();
  const serverBackoff = new Map<string, number>();

  // A small semaphore: every HEAD in the app goes through it.
  let active = 0;
  const waiting: (() => void)[] = [];
  async function withSlot<T>(task: () => Promise<T>): Promise<T> {
    if (active >= MAX_CONCURRENT_PROBES) {
      await new Promise<void>((release) => waiting.push(release));
    }
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  }

  function remember(key: string, entry: CacheEntry) {
    cache.delete(key);
    cache.set(key, entry);
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  async function probe(candidate: string): Promise<boolean> {
    const origin = new URL(candidate).origin;
    const backoffUntil = serverBackoff.get(origin);
    if (backoffUntil !== undefined) {
      if (backoffUntil > now()) return false;
      serverBackoff.delete(origin);
    }

    return withSlot(async () => {
      try {
        const response = await deps.fetch(candidate, {
          method: "HEAD",
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
          // Nothing about the reader goes to a server an author picked.
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        if (!response.ok) return false;
        // A host that answers every path with its landing page is not
        // serving the blob.
        const type = response.headers.get("content-type") ?? "";
        return !type.toLowerCase().startsWith("text/html");
      } catch {
        // Unreachable, CORS-less or too slow: stop asking it for a while, or
        // one dead server costs a timeout per broken image in the feed.
        serverBackoff.set(origin, now() + SERVER_BACKOFF_MS);
        return false;
      }
    });
  }

  async function search(
    address: BlobAddress,
    pubkeys: readonly string[],
  ): Promise<string | null> {
    const seen = new Set<string>();
    let budget = MAX_CANDIDATES;

    // Lists are consulted lazily: when the author's first server has the
    // blob, nobody else's list is fetched at all.
    for (const pubkey of pubkeys) {
      if (budget <= 0) break;
      let servers: string[];
      try {
        servers = await deps.getServers(pubkey);
      } catch {
        continue;
      }
      const candidates = buildFallbackCandidates(
        address,
        servers,
        MAX_CANDIDATES,
      ).filter((candidate) => !seen.has(candidate));

      for (const candidate of candidates) {
        if (budget <= 0) break;
        seen.add(candidate);
        budget--;
        if (await probe(candidate)) return candidate;
      }
    }
    return null;
  }

  function resolve(
    url: string,
    pubkeys: readonly (string | undefined)[],
  ): Promise<string | null> {
    const address = parseBlobUrl(url);
    if (!address) return Promise.resolve(null);

    const owners = [...new Set(pubkeys.filter((p): p is string => Boolean(p)))];
    if (owners.length === 0) return Promise.resolve(null);

    const key = [
      address.origin,
      address.sha256,
      address.extension ?? "",
      ...owners,
    ].join("|");

    const cached = cache.get(key);
    if (cached?.state === "pending") return cached.promise;
    if (cached?.state === "found") return Promise.resolve(cached.url);
    if (cached?.state === "missing" && cached.until > now()) {
      return Promise.resolve(null);
    }

    const promise = search(address, owners)
      .catch(() => null)
      .then((found) => {
        remember(
          key,
          found
            ? { state: "found", url: found }
            : { state: "missing", until: now() + NEGATIVE_TTL_MS },
        );
        return found;
      });
    remember(key, { state: "pending", promise });
    return promise;
  }

  return { resolve };
}
