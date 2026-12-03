import { firstValueFrom, Observable, of, Subscription, timer } from "rxjs";
import { isEventValid } from "@/lib/event-validity";
import { catchError, take, takeUntil, tap, toArray } from "rxjs/operators";
import type { Filter, NostrEvent } from "nostr-tools";
import type {
  GroupRequestOptions,
  RelayPool,
  RelayReqOptions,
} from "applesauce-relay";
import { normalizeURL } from "applesauce-core/helpers";
import {
  blocked$,
  filterBlockedRelays,
  isRelayBlocked,
} from "@/services/blocked-relays";
import defaultPool from "@/services/relay-pool";
import defaultEventStore from "@/services/event-store";
import { LIVE_RECONNECT } from "./relay-reconnect";
import { createResumeCursor } from "./resume-cursor";

export type RequestEventsOptions = GroupRequestOptions & {
  pool?: RelayPool;
};

/**
 * Pull `timeout` out of the options and enforce it ourselves. applesauce accepts
 * a `timeout` but applies it upstream of its EVENT filter, where the synchronous
 * OPEN message disarms it — so passing it through would look like a bound while
 * being none. See REQUEST_TIMEOUT_MS.
 */
function splitTimeout(options?: RequestEventsOptions) {
  const { pool = defaultPool, timeout, ...rest } = options ?? {};
  return {
    pool,
    bound: timeout ?? REQUEST_TIMEOUT_MS,
    requestOptions: rest,
  };
}

/**
 * Hard ceiling on a one-shot request.
 *
 * This is enforced with `takeUntil`, not the `timeout` option: applesauce
 * applies `timeout({ first })` upstream of its EVENT filter, and a relay emits
 * an OPEN message the instant the REQ is written, which satisfies `first` and
 * disarms the timeout permanently. A relay that connects and then answers
 * `auth-required` sends no EVENT, EOSE, CLOSED or ERROR, so nothing else ever
 * completes the stream.
 */
const REQUEST_TIMEOUT_MS = 10_000;

/** Backoff before reopening a subscription the relay closed cleanly. */
const RESUBSCRIBE_DELAY_MS = 5_000;

/**
 * Connection retries for a one-shot read. Bounded, unlike a live stream's: the
 * caller is waiting on an answer and its own deadline ends the attempt.
 */
const ONE_SHOT_RECONNECT = 5;

/** Upper bound on the per-subscription dedupe set. */
const MAX_SEEN_IDS = 20_000;

/**
 * Fetch stored events and resolve once the relays are done.
 *
 * Use for one-shot lookups; use `pool.subscription()` with `{ eventStore }`
 * for anything that should keep streaming. Resolves with whatever arrived if
 * the relays never finish — see REQUEST_TIMEOUT_MS.
 */
export async function requestEvents(
  relays: string[],
  filters: Filter[],
  options?: RequestEventsOptions,
): Promise<NostrEvent[]> {
  const { pool, bound, requestOptions } = splitTimeout(options);

  // Nothing left to ask. The pool would drop these relays anyway, but an empty
  // group does not complete on its own: `relays$` is a BehaviorSubject that
  // never completes, so the request would sit until `bound` elapsed — a 10s
  // stall on every lookup whose only relays are blocked.
  const targets = filterBlockedRelays(relays);
  if (targets.length === 0) return [];

  // Collect as we go so a timeout still yields what did arrive.
  const collected: NostrEvent[] = [];

  return firstValueFrom(
    pool
      .request(targets, filters, {
        eventStore: defaultEventStore,
        ...requestOptions,
      })
      .pipe(
        takeUntil(timer(bound)),
        tap((event) => collected.push(event)),
        toArray(),
        catchError((error) => {
          console.warn("[relay] request did not complete cleanly:", error);
          return of(collected);
        }),
      ),
    { defaultValue: [] as NostrEvent[] },
  );
}

/**
 * Fetch a single event, or null if no relay had it.
 *
 * Returns on the first match rather than waiting for every relay to finish,
 * so a hit on a fast relay isn't held up by the slowest one.
 */
export async function requestEvent(
  relays: string[],
  filter: Filter,
  options?: RequestEventsOptions,
): Promise<NostrEvent | null> {
  const { pool, bound, requestOptions } = splitTimeout(options);

  // See requestEvents: an empty group never completes on its own.
  const targets = filterBlockedRelays(relays);
  if (targets.length === 0) return null;

  return firstValueFrom(
    pool
      .request(targets, [filter], {
        eventStore: defaultEventStore,
        ...requestOptions,
      })
      .pipe(
        takeUntil(timer(bound)),
        take(1),
        catchError((error) => {
          console.warn("[relay] event request failed:", error);
          return of(null);
        }),
      ),
    { defaultValue: null },
  );
}

/**
 * A read that came back empty without any relay confirming it was done.
 *
 * "No relay answered" and "there is nothing there" are different facts, and a
 * paginating caller that cannot tell them apart concludes the history has
 * ended — e.g. a NIP-29 relay that refuses `auth-required` without an AUTH
 * challenge looked exactly like the start of the group.
 */
export class IncompleteRelayReadError extends Error {
  readonly relays: Readonly<Record<string, RelayLoadResult>>;

  /** Relays that refused the read until we authenticate. */
  readonly authRequired: string[];

  constructor(relays: Readonly<Record<string, RelayLoadResult>>) {
    const authRequired = Object.entries(relays)
      .filter(([, result]) => result === "auth-required")
      .map(([url]) => url);
    super(
      authRequired.length > 0
        ? `Authentication required by ${authRequired.join(", ")}`
        : "No relay finished loading",
    );
    this.name = "IncompleteRelayReadError";
    this.relays = relays;
    this.authRequired = authRequired;
  }
}

/**
 * Throw if a page came back empty and no relay actually reached EOSE.
 * A page with events, or one any relay confirmed, is returned as-is.
 */
export function assertReadComplete(outcome: RequestOutcome): NostrEvent[] {
  const results = Object.values(outcome.relays);
  if (
    outcome.events.length === 0 &&
    results.length > 0 &&
    !results.includes("eose")
  ) {
    throw new IncompleteRelayReadError(outcome.relays);
  }
  return outcome.events;
}

export interface RequestOutcome {
  events: NostrEvent[];
  relays: Readonly<Record<string, RelayLoadResult>>;
}

/**
 * One-shot fetch that also says how each relay finished.
 *
 * Use where an empty result has to be told apart from an incomplete one —
 * pagination, mostly. Built on `streamWithEose`, so an `auth-required` refusal
 * (with or without a challenge) settles the relay at once instead of running
 * down the 10s bound, and blocked relays are dropped the same way.
 */
export function requestEventsWithOutcome(
  relays: string[],
  filters: Filter[],
  options?: {
    pool?: RelayPool;
    store?: typeof defaultEventStore | null;
    timeout?: number;
  },
): Promise<RequestOutcome> {
  return new Promise<RequestOutcome>((resolve) => {
    const events: NostrEvent[] = [];
    let latest: RelayLoadState = { status: "loading", relays: {} };
    // Holds the stream so `finish` can tear it down even when it settles
    // synchronously inside subscribe(): adding a teardown to an already
    // closed Subscription runs it at once.
    const sub = new Subscription();

    const finish = () => {
      if (sub.closed) return;
      sub.unsubscribe();
      resolve({ events, relays: latest.relays });
    };

    sub.add(
      streamWithEose(relays, filters, {
        pool: options?.pool,
        store: options?.store,
        eoseTimeout: options?.timeout ?? REQUEST_TIMEOUT_MS,
        // A one-shot never reopens; it is torn down as soon as it settles.
        resubscribe: false,
        reconnect: ONE_SHOT_RECONNECT,
        onStatus: (state) => {
          latest = state;
          if (!Object.values(state.relays).includes("pending")) finish();
        },
      }).subscribe({
        next: (event) => events.push(event),
        error: (error) => {
          console.warn("[relay] request did not complete cleanly:", error);
          finish();
        },
        complete: finish,
      }),
    );
  });
}

/** Per-relay result of the initial stored-event read. Live EOSE can repair a partial result. */
export type RelayLoadResult =
  "pending" | "eose" | "auth-required" | "timeout" | "closed" | "error";

export interface RelayLoadState {
  status: "loading" | "complete" | "partial";
  relays: Readonly<Record<string, RelayLoadResult>>;
}

/**
 * Stream events and signal end-of-stored-events, for callers that genuinely
 * need the boundary (WASM scroll programs, REQ state tracking).
 *
 * v6 dropped the virtual `"EOSE"` string from pool subscriptions, so this reads
 * the structured `pool.req()` messages instead. A relay counts as settled on
 * EOSE, CLOSED, ERROR or an auth wait — a refused REQ must not stall the batch.
 * A timeout backstop bounds relays that go silent. onStatus distinguishes a
 * real EOSE from these incomplete outcomes; onEose remains a loading gate.
 *
 * Unlike `pool.subscription()`, `pool.req()` does not deduplicate across
 * relays, so events are deduped by id here.
 */
export function streamWithEose(
  relays: string[],
  filters: Filter[],
  options?: {
    pool?: RelayPool;
    store?: typeof defaultEventStore | null;
    /** Legacy loading gate: settled does NOT necessarily mean a real EOSE. */
    onEose?: () => void;
    /** Reactive outcome, including auth waits, timeouts and late recovery. */
    onStatus?: (state: RelayLoadState) => void;
    /** Backstop for relays that connect but never EOSE. Default 15s. */
    eoseTimeout?: number;
    /**
     * Reopen after a clean CLOSED. Defaults to reopening after a delay.
     * Never pass `true`: applesauce turns that into `repeat({ delay: of(null) })`,
     * a synchronous loop — measured at >20k REQ frames per second against a
     * relay that CLOSEs after EOSE.
     */
    resubscribe?: RelayReqOptions["resubscribe"];
    /**
     * Retry connection errors. Defaults to retrying for as long as the stream
     * is subscribed (`LIVE_RECONNECT`); a re-issued REQ resumes from where
     * that relay had got to rather than replaying its stored events.
     */
    reconnect?: RelayReqOptions["reconnect"];
  },
): Observable<NostrEvent> {
  const {
    pool = defaultPool,
    store = defaultEventStore,
    onEose,
    onStatus,
    eoseTimeout = 15_000,
    resubscribe = { delay: RESUBSCRIBE_DELAY_MS },
    reconnect = LIVE_RECONNECT,
  } = options ?? {};

  // Blocked relays are dropped by the pool before a socket is opened, so they
  // can never settle. They must come out of the tracked targets too, or EOSE
  // waits for the full backstop — delaying chat rendering for 15s.
  // `message.from` is the relay's normalized URL, so normalize (and dedupe)
  // targets so each relay has exactly one outcome.
  const targets = [...new Set(filterBlockedRelays(relays).map(normalizeURL))];

  return new Observable<NostrEvent>((subscriber) => {
    if (targets.length === 0) {
      onStatus?.({ status: "complete", relays: {} });
      onEose?.();
      subscriber.complete();
      return;
    }

    const results = new Map<string, RelayLoadResult>(
      targets.map((url) => [url, "pending"]),
    );
    // Scoped to this subscription on purpose: deduping against the shared
    // EventStore would drop events it already holds from another source, and
    // those would never reach the caller.
    const seen = new Set<string>();
    let eoseEmitted = false;
    // One per relay: each resumes from what IT delivered, so a relay that was
    // away for an hour is not asked to start where a healthy one has got to.
    const cursors = new Map(
      targets.map((url) => [url, createResumeCursor(filters)]),
    );

    let eoseTimer: ReturnType<typeof setTimeout> | undefined;
    let lastStatus = "";

    const emitEose = () => {
      if (eoseEmitted) return;
      eoseEmitted = true;
      onEose?.();
    };

    const report = () => {
      const values = [...results.values()];
      const pending = values.includes("pending");
      const partial = values.some(
        (value) => value !== "pending" && value !== "eose",
      );
      const state: RelayLoadState = {
        status: partial ? "partial" : pending ? "loading" : "complete",
        relays: Object.fromEntries(results),
      };
      const key = JSON.stringify(state);
      if (key !== lastStatus) {
        lastStatus = key;
        onStatus?.(state);
      }
      if (!pending) {
        clearTimeout(eoseTimer);
        eoseTimer = undefined;
        emitEose();
      } else if (eoseTimer === undefined) {
        eoseTimer = setTimeout(() => {
          eoseTimer = undefined;
          for (const [url, result] of results) {
            if (result === "pending") results.set(url, "timeout");
          }
          report();
        }, eoseTimeout);
      }
    };
    report();

    // req() swallows AuthRequiredError while waiting for authenticated$.
    // The pool's status stream exposes the missing signal even if the relay
    // never sends an AUTH challenge. Do not opt out of waitForAuth: that would
    // tear down the read and prevent late authentication from repairing it.
    //
    // `authRequiredForRead` is sticky: applesauce clears it only when the
    // socket resets, not when AUTH succeeds. An authenticated relay is not
    // blocking reads, so a later REQ on the same connection must wait for its
    // real EOSE instead of releasing the chat gate at once as "auth-required".
    const authSub = pool.status$.subscribe((statuses) => {
      let changed = false;
      for (const [url, result] of results) {
        const status = statuses[url];
        if (!status || result === "eose") continue;
        const blocked = status.authRequiredForRead && !status.authenticated;
        if (blocked && result !== "auth-required") {
          results.set(url, "auth-required");
          changed = true;
        } else if (!blocked && result === "auth-required") {
          results.set(url, "pending");
          changed = true;
        }
      }
      if (changed) report();
    });

    // Filtering at subscribe time only covers relays already blocked. A cold
    // load opens subscriptions BEFORE the kind-10006 event arrives over the
    // network, and pruning then closes the socket by unsubscribing it — which
    // drops the in-flight REQ without an EOSE, CLOSED, ERROR or complete, so
    // that relay can never settle and EOSE waits out the full backstop. Chat is
    // gated on EOSE, so that is a blank conversation for 15 seconds on every
    // reload. A relay that can no longer answer must leave the tracked results.
    const blockedSub = blocked$.subscribe(() => {
      let dropped = false;
      for (const url of [...results.keys()]) {
        if (!isRelayBlocked(url)) continue;
        results.delete(url);
        dropped = true;
      }
      if (dropped) report();
    });

    const sub = pool
      .req(targets, (relay) => cursors.get(relay.url)?.filters ?? filters, {
        resubscribe,
        reconnect,
      })
      .subscribe({
        next: (message) => {
          switch (message.type) {
            case "EVENT": {
              cursors.get(message.from)?.seen(message.event);
              // Mirrors what pool.subscription({ eventStore }) did via
              // mapEventsToStore: add every copy, emit the instance the store
              // retained, and drop what the store rejects.
              let event = message.event;

              // Verified here, not only by the store: a caller may pass
              // `store: null` (a scroll run keeps its events out of the
              // shared store), and the catch below emits the relay's copy
              // when `add()` throws. Neither may be a way for an unsigned
              // event to reach a subscriber. The store's own check reuses
              // this verdict, so nothing is verified twice.
              if (!isEventValid(event)) break;

              if (store) {
                let retained: NostrEvent | null;
                try {
                  // Every relay's copy is added, not just the first: each
                  // carries its own seen-relay symbol and add() merges them
                  // onto the retained event. Deduping first would leave events
                  // looking like they came from one relay, thinning the relay
                  // hints built from getSeenRelays().
                  retained = store.add(event);
                } catch (error) {
                  console.error("[relay] failed to store event:", error);
                  retained = event;
                }

                // null means the store refused it (e.g. expired). Upstream
                // filtered these out, so don't emit them.
                if (retained === null) break;
                event = retained;
              }

              // Emit once per event; pool.req() delivers one copy per relay,
              // unlike pool.subscription().
              if (seen.has(event.id)) break;
              seen.add(event.id);
              // Bounded so a long-lived stream can't grow without limit. Sets
              // keep insertion order, so this evicts the oldest id.
              if (seen.size > MAX_SEEN_IDS) {
                seen.delete(seen.values().next().value as string);
              }
              subscriber.next(event);
              break;
            }
            case "EOSE":
            case "CLOSED":
            case "ERROR":
              if (message.type === "EOSE") cursors.get(message.from)?.eose();
              // This outcome describes the initial history read. A relay may
              // close its live tail AFTER a real EOSE without invalidating it.
              if (
                results.has(message.from) &&
                results.get(message.from) !== "eose"
              ) {
                results.set(
                  message.from,
                  message.type === "EOSE"
                    ? "eose"
                    : message.type === "ERROR"
                      ? "error"
                      : "closed",
                );
                report();
              }
              break;
            default:
              break;
          }
        },
        error: (error) => {
          clearTimeout(eoseTimer);
          subscriber.error(error);
        },
        complete: () => {
          for (const [url, result] of results) {
            if (result === "pending") results.set(url, "closed");
          }
          report();
          subscriber.complete();
        },
      });

    return () => {
      clearTimeout(eoseTimer);
      blockedSub.unsubscribe();
      authSub.unsubscribe();
      sub.unsubscribe();
    };
  });
}
