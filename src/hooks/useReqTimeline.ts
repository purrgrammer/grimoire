import { useState, useEffect, useMemo } from "react";
import { streamWithEose } from "@/lib/relay-subscription";
import type { NostrEvent, Filter } from "nostr-tools";
import { useEventStore } from "applesauce-react/hooks";
import { isNostrEvent } from "@/lib/type-guards";
import { useStableValue, useStableArray } from "./useStable";

interface UseReqTimelineOptions {
  limit?: number;
  stream?: boolean;
}

interface UseReqTimelineReturn {
  events: NostrEvent[];
  loading: boolean;
  error: Error | null;
  eoseReceived: boolean;
}

/**
 * Hook for REQ command - queries ONLY specified relays
 * Stores results in memory (not EventStore) and returns them sorted by created_at
 * @param id - Unique identifier for this timeline (for caching)
 * @param filters - Nostr filter object
 * @param relays - Array of relay URLs (ONLY these relays will be queried)
 * @param options - Additional options like limit and stream (keep connection open after EOSE)
 * @returns Object containing events array (sorted newest first), loading state, and error
 */
interface RunState {
  loading: boolean;
  error: Error | null;
  eoseReceived: boolean;
  eventsMap: Map<string, NostrEvent>;
}

/** Shared and never mutated (updates copy it), so an idle run is stable. */
const NO_EVENTS: Map<string, NostrEvent> = new Map();

function initialRunState(hasRelays: boolean): RunState {
  return {
    loading: hasRelays,
    error: null,
    eoseReceived: false,
    eventsMap: NO_EVENTS,
  };
}

export function useReqTimeline(
  id: string,
  filters: Filter | Filter[],
  relays: string[],
  options: UseReqTimelineOptions = { limit: 50 },
): UseReqTimelineReturn {
  const eventStore = useEventStore();
  const { limit, stream = false } = options;

  // Stabilize filters and relays to prevent unnecessary re-renders
  const stableFilters = useStableValue(filters);
  const stableRelays = useStableArray(relays);

  // One REQ per (id, filters, relays, limit, stream). Everything it produces
  // — events included — is stored against the run, so a new query never
  // renders the previous query's events (or its EOSE/error) for a frame.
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
  const [state, setState] = useState<{ run: typeof run } & RunState>({
    run,
    ...initialRunState(run.relays.length > 0),
  });
  const current: RunState =
    state.run === run ? state : initialRunState(run.relays.length > 0);
  const { loading, error, eoseReceived, eventsMap } = current;

  // Sort events by created_at (newest first) and deduplicate by ID
  const events = useMemo(() => {
    return Array.from(eventsMap.values()).sort(
      (a, b) => b.created_at - a.created_at,
    );
  }, [eventsMap]);

  useEffect(() => {
    if (run.relays.length === 0) return;

    const update = (patch: (prev: RunState) => Partial<RunState>) =>
      setState((prev) => {
        const base = prev.run === run ? prev : initialRunState(true);
        return { ...base, ...patch(base), run };
      });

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
        update(() =>
          run.stream
            ? { eoseReceived: true }
            : { eoseReceived: true, loading: false },
        );
      },
    });

    const subscription = observable.subscribe(
      (response) => {
        if (isNostrEvent(response)) {
          update((prev) => {
            const next = new Map(prev.eventsMap);
            next.set(response.id, response);
            return { eventsMap: next };
          });
        }
      },
      (err: Error) => {
        console.error("REQ: Error", err);
        update(() => ({ error: err, loading: false }));
      },
      () => {
        // Only set loading to false if not streaming
        if (!run.stream) update(() => ({ loading: false }));
      },
    );

    return () => {
      subscription.unsubscribe();
    };
  }, [run, eventStore]);

  return {
    events: events || [],
    loading,
    error,
    eoseReceived,
  };
}
