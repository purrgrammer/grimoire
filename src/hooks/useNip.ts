import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import db from "@/services/db";
import { getNipUrl } from "@/constants/nips";

interface UseNipResult {
  content: string | null;
  loading: boolean;
  error: Error | null;
}

export function useNip(nipId: string): UseNipResult {
  // Live query that reactively updates when the NIP is cached. `undefined`
  // while the cache is being read, `null` once it is known not to hold it — so
  // a NIP that is already cached is never fetched just because the first read
  // had not landed yet.
  const cached = useLiveQuery(
    () => db.nips.get(nipId).then((nip) => nip ?? null),
    [nipId],
  );
  // A failed fetch, stored against the NIP it was for.
  const [failed, setFailed] = useState<{ nipId: string; error: Error } | null>(
    null,
  );

  useEffect(() => {
    // Still reading the cache, or already cached: nothing to fetch.
    if (cached !== null) return;

    let cancelled = false;

    async function fetchNip() {
      try {
        // Fetch from GitHub
        const url = getNipUrl(nipId);
        const response = await fetch(url);

        if (!response.ok) {
          throw new Error(
            `Failed to fetch NIP-${nipId}: ${response.statusText}`,
          );
        }

        const markdown = await response.text();

        // Cache the result (live query will auto-update)
        await db.nips.put({
          id: nipId,
          content: markdown,
          fetchedAt: Date.now(),
        });
      } catch (err) {
        if (!cancelled) {
          setFailed({
            nipId,
            error: err instanceof Error ? err : new Error("Unknown error"),
          });
        }
      }
    }

    fetchNip();

    return () => {
      cancelled = true;
    };
  }, [nipId, cached]);

  const error = failed?.nipId === nipId ? failed.error : null;
  return {
    content: cached?.content ?? null,
    loading: !cached && !error,
    error,
  };
}
