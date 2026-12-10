import {
  combineLatest,
  defer,
  EMPTY,
  firstValueFrom,
  Observable,
  of,
  repeat,
  Subscription,
  timer,
} from "rxjs";
import { isEventValid } from "@/lib/event-validity";
import { catchError, take, takeUntil, tap, toArray } from "rxjs/operators";
import type { Filter, NostrEvent } from "nostr-tools";
import {
  AuthHandlerError,
  AuthRequiredError,
  AuthTimeoutError,
} from "applesauce-relay";
import type {
  GroupRequestOptions,
  RelayPool,
  RelaySubscriptionOptions,
} from "applesauce-relay";
import { normalizeURL } from "applesauce-core/helpers";
import {
  blocked$,
  filterBlockedRelays,
  isRelayBlocked,
} from "@/services/blocked-relays";
import defaultPool from "@/services/relay-pool";
import defaultEventStore from "@/services/event-store";
import {
  authRequiredForRead$,
  canAuthenticate,
} from "@/services/relay-auth-required";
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

/**
 * How long a one-shot waits on a relay that challenged and answered with an
 * empty EOSE, for an authentication already under way (an auto-auth relay, a
 * local signer) to land and the REQ to be re-issued. A prompt nobody answers
 * still settles as "auth-required" after this.
 */
const ONE_SHOT_AUTH_GRACE_MS = 3_000;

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
    /** See `streamWithEose`. Capped at half of `timeout`. */
    authGraceMs?: number;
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
        authGraceMs: Math.min(
          options?.authGraceMs ?? ONE_SHOT_AUTH_GRACE_MS,
          (options?.timeout ?? REQUEST_TIMEOUT_MS) / 2,
        ),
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
 * Pool subscriptions do not emit `"EOSE"` (gone since v6), so this opens one
 * `relay.subscription()` per relay, which does. A relay counts as settled on
 * EOSE, CLOSED, an error or an auth wait — a refused REQ must not stall the batch.
 * An empty EOSE from a relay holding an unanswered NIP-42 challenge counts as
 * an auth wait, not an EOSE, and its REQ is re-issued once it authenticates.
 * A timeout backstop bounds relays that go silent. onStatus distinguishes a
 * real EOSE from these incomplete outcomes; onEose remains a loading gate.
 *
 * Per-relay streams do not deduplicate across relays, so events are deduped by
 * id here.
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
     * Reopen after a clean CLOSED, after `delay` ms, or `false` never to.
     * Defaults to reopening after a delay. There is deliberately no `true`:
     * applesauce turns that into `repeat({ delay: of(null) })`, a synchronous
     * loop — measured at >20k REQ frames per second against a relay that
     * CLOSEs after EOSE.
     */
    resubscribe?: false | { delay: number };
    /**
     * Retry connection errors. Defaults to retrying for as long as the stream
     * is subscribed (`LIVE_RECONNECT`); a re-issued REQ resumes from where
     * that relay had got to rather than replaying its stored events.
     */
    reconnect?: RelaySubscriptionOptions["reconnect"];
    /**
     * How long a relay that challenged and answered with an empty EOSE stays
     * "pending" before it is settled "auth-required", in case the
     * authentication already under way repairs it first. Default 0: a live
     * stream reports at once and repairs itself reactively.
     */
    authGraceMs?: number;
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
    authGraceMs = 0,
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

    // Events each relay has delivered on its current REQ.
    const delivered = new Map<string, number>();
    // Whether the relay was authenticated when its current REQ was issued.
    const authedAtReq = new Map<string, boolean>();
    // Relays whose REQ was answered by a bare EOSE while a NIP-42 challenge
    // stood unanswered. NIP-42 lets a relay withhold events from an
    // unauthenticated client without saying so (no CLOSED), so "empty" is not
    // established until it is asked again after AUTH.
    const gatedEmpty = new Set<string>();
    // `authGraceMs` timers, per gated relay.
    const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const clearGate = (url: string) => {
      gatedEmpty.delete(url);
      clearTimeout(graceTimers.get(url));
      graceTimers.delete(url);
    };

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

    // The relays the pool will actually open: `group()` applies the blocklist
    // (already reflected in `targets`) and registers each `Relay`.
    const relays = pool.group(targets).relays;

    // A relay that refused the REQ with `auth-required` is not going to EOSE
    // until someone authenticates, and applesauce now holds the read inside its
    // auth phase without telling us. Settle it as "auth-required" from the
    // relay-wide refusal flag (relay-auth-required.ts) so the gate does not
    // run out the backstop. Do not opt out of waitForAuth: that would tear
    // down the read and prevent late authentication from repairing it.
    //
    // The flag is sticky until the socket resets, not cleared on AUTH. An
    // authenticated relay is not blocking reads, so a later REQ on the same
    // connection must wait for its real EOSE instead of releasing the chat
    // gate at once as "auth-required".
    //
    // A relay that challenged and answered with a bare EOSE (see `gatedEmpty`)
    // never set that flag, so authenticating it is the only way to learn what
    // it holds: its REQ is re-issued then.
    const authSub = new Subscription();
    for (const relay of relays) {
      // A reconnect re-sends the REQ inside applesauce, on a socket that has
      // not authenticated yet; what was true when the stream started is not.
      authSub.add(
        relay.connected$.subscribe((connected) => {
          if (!connected) authedAtReq.set(relay.url, false);
        }),
      );
      authSub.add(
        combineLatest([
          authRequiredForRead$(relay),
          relay.authenticated$,
        ]).subscribe(([refused, authenticated]) => {
          const result = results.get(relay.url);
          if (result === undefined || result === "eose") return;
          if (authenticated && gatedEmpty.has(relay.url)) {
            // Covers a relay still inside its grace window ("pending") too.
            clearGate(relay.url);
            results.set(relay.url, "pending");
            report();
            start(relay);
            return;
          }
          const blocked = refused && !authenticated;
          if (blocked && result !== "auth-required") {
            results.set(relay.url, "auth-required");
            report();
          } else if (!blocked && result === "auth-required") {
            results.set(relay.url, "pending");
            report();
          }
        }),
      );
    }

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

    const settle = (url: string, result: RelayLoadResult) => {
      // This outcome describes the initial history read. A relay may close
      // its live tail AFTER a real EOSE without invalidating it.
      if (!results.has(url) || results.get(url) === "eose") return;
      results.set(url, result);
      report();
    };

    const handleEvent = (url: string, incoming: NostrEvent) => {
      // Mirrors what pool.subscription({ eventStore }) did via
      // mapEventsToStore: add every copy, emit the instance the store
      // retained, and drop what the store rejects.
      let event = incoming;

      // Verified here, not only by the store: a caller may pass `store: null`
      // (a scroll run keeps its events out of the shared store), and the catch
      // below emits the relay's copy when `add()` throws. Neither may be a way
      // for an unsigned event to reach a subscriber. The store's own check
      // reuses this verdict, so nothing is verified twice.
      if (!isEventValid(event)) return;

      // Only after the check: a forged event stamped in the future must not
      // move this relay's resume point past events it has yet to deliver.
      cursors.get(url)?.seen(incoming);
      delivered.set(url, (delivered.get(url) ?? 0) + 1);

      if (store) {
        let retained: NostrEvent | null;
        try {
          // Every relay's copy is added, not just the first: each carries its
          // own seen-relay symbol and add() merges them onto the retained
          // event. Deduping first would leave events looking like they came
          // from one relay, thinning the relay hints built from
          // getSeenRelays().
          retained = store.add(event);
        } catch (error) {
          console.error("[relay] failed to store event:", error);
          retained = event;
        }

        // null means the store refused it (e.g. expired). Upstream filtered
        // these out, so don't emit them.
        if (retained === null) return;
        event = retained;
      }

      // Emit once per event; each relay delivers its own copy.
      if (seen.has(event.id)) return;
      seen.add(event.id);
      // Bounded so a long-lived stream can't grow without limit. Sets keep
      // insertion order, so this evicts the oldest id.
      if (seen.size > MAX_SEEN_IDS) {
        seen.delete(seen.values().next().value as string);
      }
      subscriber.next(event);
    };

    // One stream per relay. v7's `pool.req()` is a raw REQ with no auth wait,
    // reconnect or resubscribe; `Relay.subscription()` carries that policy and
    // still reports EOSE per relay. Resubscribing is done here rather than by
    // applesauce so a clean CLOSED is visible: it settles the relay as
    // "closed" before the REQ is reopened, as v6's CLOSED message did.
    let open = relays.length;
    const sub = new Subscription();
    const finished = () => {
      open--;
      if (open > 0) return;
      for (const [url, result] of results) {
        if (result === "pending") results.set(url, "closed");
      }
      report();
      subscriber.complete();
    };
    if (open === 0) {
      open = 1;
      finished();
    }

    const streams = new Map<string, Subscription>();
    const start = (relay: (typeof relays)[number]) => {
      const url = relay.url;
      const previous = streams.get(url);
      if (previous) {
        sub.remove(previous);
        previous.unsubscribe();
      }
      const stream = defer(() => {
        // Counted per REQ: whether THIS answer was empty is what matters.
        delivered.set(url, 0);
        // What the relay could see when it judged this REQ. Approximate (a
        // REQ queued behind the connect is judged a little later), and only
        // ever errs towards re-asking.
        authedAtReq.set(url, relay.authenticated);
        return relay.subscription(() => cursors.get(url)?.filters ?? filters, {
          reconnect,
          resubscribe: false,
          // v6 waited for authentication indefinitely; v7 gives up after
          // 30s. Late authentication must still be able to repair a read.
          authTimeout: false,
        });
      }).pipe(
        repeat({
          delay: () => {
            clearGate(url);
            settle(url, "closed");
            return resubscribe ? timer(resubscribe.delay) : EMPTY;
          },
        }),
      );

      const subscription = stream.subscribe({
        next: (response) => {
          if (response === "EOSE") {
            if (
              delivered.get(url) === 0 &&
              relay.challenge !== null &&
              !authedAtReq.get(url) &&
              canAuthenticate(url)
            ) {
              // Challenged, unauthenticated and empty: the relay may be
              // withholding everything until we AUTH, and nothing in a bare
              // EOSE says otherwise. Reported as the refusal it may be, and
              // not recorded as delivery, so the retry after AUTH asks for
              // the full window. Only when this client could authenticate:
              // without a signer (or with the relay set to "never") nothing
              // can repair the read, and a permanent "authentication
              // required" on every empty result would be worse than the
              // old answer.
              gatedEmpty.add(url);
              if (relay.authenticated) {
                // The AUTH landed after the relay judged this REQ but before
                // its EOSE reached us: `authenticated$` has already changed,
                // so nothing else will re-issue it.
                clearGate(url);
                start(relay);
                return;
              }
              if (authGraceMs > 0) {
                // A one-shot would otherwise settle before the auth manager
                // has finished signing the challenge that arrived with it.
                clearTimeout(graceTimers.get(url));
                graceTimers.set(
                  url,
                  setTimeout(() => {
                    graceTimers.delete(url);
                    if (gatedEmpty.has(url)) settle(url, "auth-required");
                  }, authGraceMs),
                );
              } else {
                settle(url, "auth-required");
              }
              return;
            }
            cursors.get(url)?.eose();
            settle(url, "eose");
          } else {
            handleEvent(url, response);
          }
        },
        error: (error: unknown) => {
          // A prefixed CLOSED (`error:`, `blocked:`, …) or a connection that
          // ran out of retries. An auth phase that ended without access is
          // reported as what it is.
          settle(
            url,
            error instanceof AuthRequiredError ||
              error instanceof AuthTimeoutError ||
              error instanceof AuthHandlerError
              ? "auth-required"
              : "error",
          );
          clearGate(url);
          finished();
        },
        complete: () => {
          clearGate(url);
          finished();
        },
      });
      streams.set(url, subscription);
      sub.add(subscription);
    };
    for (const relay of relays) start(relay);

    return () => {
      clearTimeout(eoseTimer);
      for (const timer of graceTimers.values()) clearTimeout(timer);
      blockedSub.unsubscribe();
      authSub.unsubscribe();
      sub.unsubscribe();
    };
  });
}
