/**
 * The app's Blossom retrieval fallback — see `src/lib/blossom-fallback.ts` for
 * the rules and the bounds. This file only supplies the two things that need
 * singletons: whose server lists to read, and how.
 */

import {
  createBlobFallbackResolver,
  NEGATIVE_TTL_MS,
} from "@/lib/blossom-fallback";
import accountManager from "./accounts";
import eventStore from "./event-store";
import {
  USER_SERVER_LIST_KIND,
  fetchUserServers,
  getServersFromEvent,
} from "./blossom";

/**
 * One lookup per pubkey at a time, and an answer is kept for a while — a feed
 * of broken images from one author must not issue a kind 10063 read per image,
 * least of all when the author has no list and every read runs to its timeout.
 */
const serverLists = new Map<
  string,
  { servers: Promise<string[]>; until: number }
>();

function getServers(pubkey: string): Promise<string[]> {
  // The store is authoritative when it already holds the list.
  const stored = eventStore.getReplaceable(USER_SERVER_LIST_KIND, pubkey, "");
  if (stored) return Promise.resolve(getServersFromEvent(stored));

  const cached = serverLists.get(pubkey);
  if (cached && cached.until > Date.now()) return cached.servers;

  const servers = fetchUserServers(pubkey);
  serverLists.set(pubkey, { servers, until: Date.now() + NEGATIVE_TTL_MS });
  return servers;
}

const resolver = createBlobFallbackResolver({
  getServers,
  fetch: (input, init) => fetch(input, init),
});

/**
 * Find another home for a blob whose URL failed to load, or `null`.
 *
 * BUD-03: the event author's servers first. The active account's own list is
 * consulted after it — those are servers the reader chose, and where a blob
 * they mirrored would be.
 */
export function resolveBlobFallback(
  url: string,
  author?: string,
): Promise<string | null> {
  return resolver.resolve(url, [author, accountManager.active?.pubkey]);
}
