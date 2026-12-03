import db from "@/services/db";
import { resolveLightningAddress, type LnUrlPayResponse } from "@/lib/lnurl";
import { useLiveQuery } from "dexie-react-hooks";
import { useAsyncResult } from "./useAsyncResult";

// Cache TTL: 24 hours (LNURL configs rarely change)
const CACHE_TTL = 24 * 60 * 60 * 1000;

/**
 * Hook to fetch and cache LNURL address resolution data
 * Similar to useNip05 but for Lightning addresses
 *
 * Benefits:
 * - Instant zap UI on subsequent zaps (no 10s network delay)
 * - Offline capability (show limits/amounts from cache)
 * - Reduced load on LNURL servers
 * - Better UX for frequently zapped users
 */
export function useLnurlCache(address: string | undefined) {
  // Cached data from Dexie, with its freshness judged inside the query (not
  // during render). `undefined` while the read is pending, `null` when the
  // cache has no entry — so a fresh cache entry is never refetched just
  // because the first read had not landed yet.
  const lookup = useLiveQuery(async () => {
    if (!address) return undefined;
    const entry = await db.lnurlCache.get(address);
    if (!entry) return null;
    return { entry, fresh: Date.now() - entry.fetchedAt < CACHE_TTL };
  }, [address]);
  const cached = lookup?.entry;

  // Fetch and cache LNURL data when the cache is known to be missing or
  // stale. Writing the entry refreshes `lookup`, which turns the fetch off.
  const needsFetch = lookup === null || (!!lookup && !lookup.fresh);
  const { loading: isLoading, error } = useAsyncResult(
    address && needsFetch ? address : null,
    async () => {
      try {
        const data: LnUrlPayResponse = await resolveLightningAddress(address!);
        await db.lnurlCache.put({
          address: address!,
          callback: data.callback,
          minSendable: data.minSendable,
          maxSendable: data.maxSendable,
          metadata: data.metadata,
          tag: data.tag,
          allowsNostr: data.allowsNostr,
          nostrPubkey: data.nostrPubkey,
          commentAllowed: data.commentAllowed,
          fetchedAt: Date.now(),
        });
      } catch (err) {
        console.error("Failed to resolve Lightning address:", err);
        throw err;
      }
    },
  );

  return {
    data: cached,
    isLoading,
    error,
    isCached: !!cached,
  };
}
