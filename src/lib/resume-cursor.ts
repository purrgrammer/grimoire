import { defer, merge, NEVER, of, type Observable } from "rxjs";
import type { Filter } from "nostr-tools";

/**
 * How far behind the newest event a resumed REQ reaches back, in seconds.
 *
 * `created_at` is the author's clock, not the relay's arrival time: an event
 * can reach a relay minutes after the time it claims. The overlap re-asks for
 * that window so a late arrival is not skipped; whatever it re-delivers is
 * dropped by the caller's id dedupe.
 */
export const RESUME_OVERLAP_SECONDS = 10 * 60;

/**
 * Kinds whose `created_at` says nothing about when they were published.
 *
 * NIP-59 gift wraps (and their ephemeral variant) carry a timestamp
 * deliberately randomized into the past, so a brand-new wrap can be older than
 * anything already seen. A `since` cursor would hide exactly the messages that
 * arrived during the gap.
 */
const BACKDATED_KINDS: ReadonlySet<number> = new Set([1059, 21059]);

/** Whether moving `since` forward can only ever skip events already offered. */
function canResume(filter: Filter): boolean {
  // A closed window is a question about the past; replay it as asked.
  if (filter.until !== undefined) return false;
  // No kinds means every kind, wraps included.
  if (!filter.kinds) return false;
  return !filter.kinds.some((kind) => BACKDATED_KINDS.has(kind));
}

/**
 * The filters to send when a REQ is re-issued after its relay already reached
 * EOSE and delivered events up to `newest`.
 *
 * `since` only ever moves forward and `limit` is left alone, so the resumed
 * REQ asks for a subset of what the original would return: it can cost the
 * relay less than a replay, never more.
 */
export function resumeFilters(
  filters: Filter[],
  newest: number | undefined,
  nowSeconds: number,
): Filter[] {
  if (newest === undefined) return filters;
  // A relay may hand over an event stamped in the future. Resuming from there
  // would skip everything published between now and then.
  const since = Math.min(newest, nowSeconds) - RESUME_OVERLAP_SECONDS;
  if (since <= 0) return filters;

  return filters.map((filter) =>
    canResume(filter) && (filter.since ?? 0) < since
      ? { ...filter, since }
      : filter,
  );
}

export interface ResumeCursor {
  /**
   * Filter input for `relay.req()` / `relay.subscription()`.
   *
   * applesauce subscribes to its filter input once per REQ it sends — the
   * first one, a reconnect, a resubscribe after CLOSED, a retry after AUTH — so
   * a deferred source is evaluated at each of those moments and the re-issued
   * REQ picks up wherever this relay had got to.
   */
  filters: Observable<Filter[]>;
  /** Record an event this relay delivered. */
  seen: (event: { created_at: number }) => void;
  /** Record that this relay finished its stored events. */
  eose: () => void;
}

/**
 * Tracks how far ONE relay has delivered ONE subscription, so a REQ re-issued
 * on that relay asks only for what came after.
 *
 * Per relay on purpose: a cursor shared across relays would let a healthy
 * relay advance it past events that only the reconnecting relay holds.
 *
 * Nothing moves until the relay has reached EOSE once. Before that the stored
 * events are still arriving, in whatever order the relay chose, and resuming
 * from the newest of a half-delivered page would drop the rest of it.
 */
export function createResumeCursor(
  filters: Filter[],
  now: () => number = Date.now,
): ResumeCursor {
  let newest: number | undefined;
  let complete = false;

  return {
    // merge(…, NEVER): applesauce closes the REQ when its filter input
    // completes, and a live subscription must outlast the single emission.
    filters: defer(() =>
      merge(
        of(
          complete
            ? resumeFilters(filters, newest, Math.floor(now() / 1000))
            : filters,
        ),
        NEVER,
      ),
    ),
    seen: (event) => {
      if (newest === undefined || event.created_at > newest) {
        newest = event.created_at;
      }
    },
    eose: () => {
      complete = true;
    },
  };
}
