import { useState, useEffect, useMemo } from "react";
import { streamWithEose } from "@/lib/relay-subscription";
import type { NostrEvent, Filter } from "nostr-tools";
import { useEventStore, use$ } from "applesauce-react/hooks";
import { useStableValue, useStableArray } from "./useStable";

interface UseLiveTimelineOptions {
  limit?: number;
  stream?: boolean;
}

interface UseLiveTimelineReturn {
  events: NostrEvent[];
  loading: boolean;
  error: Error | null;
  eoseReceived: boolean;
}

/**
 * Hook that combines REQ streaming (like useReqTimeline) with EventStore reactivity (like useTimeline).
 * - Subscribes to relays using streamWithEose (populating the EventStore).
 * - Returns a memoized observable from eventStore using eventStore.timeline(filter).
 * @param id - Unique identifier for this timeline (for debugging/logging)
 * @param filters - Nostr filter object
 * @param relays - Array of relay URLs
 * @param options - Additional options like limit and stream
 * @returns Object containing events array (from store, sorted), loading state, and error
 */
export function useLiveTimeline(
  id: string,
  filters: Filter | Filter[],
  relays: string[],
  options: UseLiveTimelineOptions = { limit: 1000 },
): UseLiveTimelineReturn {
  const eventStore = useEventStore();
  const { limit, stream = false } = options;

  // Stabilize filters and relays to prevent unnecessary re-renders
  const stableFilters = useStableValue(filters);
  const stableRelays = useStableArray(relays);

  // One subscription per (id, filters, relays, limit, stream). Its status is
  // stored against the run, so a new query starts loading, error-free and
  // pre-EOSE instead of inheriting the previous query's state for a frame.
  const run = useMemo(
    () => ({
      id,
      filters: stableFilters,
      relays: stableRelays,
      limit,
      stream,
    }),
    [id, stableFilters, stableRelays, limit, stream],
  );
  type RunStatus = { loading: boolean; error: Error | null; eose: boolean };
  const [status, setStatus] = useState<{
    run: typeof run;
    status: RunStatus;
  } | null>(null);
  const current: RunStatus =
    status?.run === run
      ? status.status
      : { loading: run.relays.length > 0, error: null, eose: false };
  const { loading, error, eose: eoseReceived } = current;

  // 1. Subscription Effect - Fetch data and feed EventStore
  useEffect(() => {
    if (run.relays.length === 0) return;

    const update = (patch: Partial<RunStatus>) =>
      setStatus((prev) => ({
        run,
        status: {
          ...(prev?.run === run
            ? prev.status
            : { loading: true, error: null, eose: false }),
          ...patch,
        },
      }));

    // Normalize filters to array
    const filterArray = Array.isArray(run.filters)
      ? run.filters
      : [run.filters];

    // Add limit to filters if specified
    const filtersWithLimit = filterArray.map((f) => ({
      ...f,
      limit: run.limit || f.limit,
    }));

    const observable = streamWithEose(run.relays, filtersWithLimit, {
      onEose: () => {
        // Only stop loading at EOSE if not streaming
        update(run.stream ? { eose: true } : { eose: true, loading: false });
      },
    });

    // Events are added to the EventStore by streamWithEose; the timeline query
    // below picks them up.
    const subscription = observable.subscribe(
      () => {},
      (err: Error) => {
        console.error("LiveTimeline: Error", err);
        update({ error: err, loading: false });
      },
      () => {
        // Only set loading to false if not streaming
        if (!run.stream) update({ loading: false });
      },
    );

    return () => {
      subscription.unsubscribe();
    };
  }, [run, eventStore]);

  // 2. Observable Effect - Read from EventStore
  const timelineEvents = use$(() => {
    // eventStore.timeline returns an Observable that emits sorted array of events matching filter
    // It updates whenever relevant events are added/removed from store
    return eventStore.timeline(filters);
  }, [stableFilters]);

  return {
    events: timelineEvents || [],
    loading,
    error,
    eoseReceived,
  };
}
