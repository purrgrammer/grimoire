import { useState, useEffect, useMemo } from "react";
import type { NostrEvent, Filter } from "nostr-tools";
import { useEventStore, use$ } from "applesauce-react/hooks";
import { createTimelineLoader } from "@/services/loaders";
import pool from "@/services/relay-pool";
import { FALLBACK_RELAYS } from "@/services/loaders";
import { useStableValue, useStableArray } from "./useStable";

interface UseTimelineOptions {
  limit?: number;
}

interface UseTimelineReturn {
  events: NostrEvent[];
  loading: boolean;
  error: Error | null;
}

/**
 * Hook for subscribing to a timeline of events from relays
 * Uses applesauce loaders for efficient event loading and caching
 * @param id - Unique identifier for this timeline (for caching)
 * @param filters - Nostr filter object
 * @param relays - Array of relay URLs
 * @param options - Additional options like limit
 * @returns Object containing events array, loading state, and error
 */
export function useTimeline(
  id: string,
  filters: Filter | Filter[],
  relays: string[],
  options: UseTimelineOptions = { limit: 20 },
): UseTimelineReturn {
  const { limit } = options;
  const eventStore = useEventStore();

  // Stabilize filters and relays to prevent unnecessary re-renders
  const stableFilters = useStableValue(filters);
  const stableRelays = useStableArray(relays);

  // One load per (id, relays, filters, limit). Its outcome is stored against
  // the run that produced it, so a new query starts out loading with no error
  // instead of inheriting the previous query's settled state for a frame.
  const run = useMemo(
    () => ({ id, relays: stableRelays, filters: stableFilters, limit }),
    [id, stableRelays, stableFilters, limit],
  );
  const [outcome, setOutcome] = useState<{
    run: typeof run;
    error: Error | null;
  } | null>(null);
  const settled = outcome?.run === run ? outcome : null;
  const loading = run.relays.length > 0 && !settled;
  const error = settled?.error ?? null;

  // Load events into store
  useEffect(() => {
    if (run.relays.length === 0) return;

    const loader = createTimelineLoader(
      pool,
      run.relays.concat(FALLBACK_RELAYS),
      run.filters,
      {
        eventStore,
        limit: run.limit,
      },
    );

    const subscription = loader().subscribe({
      error: (err: Error) => {
        console.error("Timeline error:", err);
        setOutcome({ run, error: err });
      },
      complete: () => {
        setOutcome({ run, error: null });
      },
    });

    return () => subscription.unsubscribe();
  }, [run, eventStore]);

  // Watch store for matching events.
  //
  // Keyed on the filters too, not `id` alone. Every caller today derives `id`
  // from whatever the filter is built from, so the two move together — but that
  // is a convention, not a guarantee, and a caller that held `id` steady while
  // changing the filter would keep observing the old timeline while the effect
  // above loaded events for the new one: fresh events in the store, stale set
  // on screen.
  const timeline = use$(() => {
    return eventStore.timeline(stableFilters, false);
  }, [id, stableFilters, eventStore]);

  const hasItems = timeline ? timeline.length > 0 : false;
  return {
    events: timeline || [],
    loading: hasItems ? false : loading,
    error,
  };
}
