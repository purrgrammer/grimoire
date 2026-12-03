/**
 * Keeps relay connections honest across sleep, network loss and relay
 * restarts, for every subscription on a pool at once.
 *
 * applesauce reconnects a socket whose close it is TOLD about. Three things
 * that happen to a real machine never tell it:
 *
 * - **A half-open socket.** After the laptop sleeps, the peer is gone but no
 *   close frame ever arrived. The WebSocket reports OPEN, the relay shows as
 *   connected, the REQ window says LIVE, and nothing arrives again. Only
 *   asking the relay something and hearing nothing reveals it, so connected
 *   relays that have gone quiet are probed, and one that stays silent has its
 *   socket aborted — which is an ordinary unclean close to everything above.
 * - **A relay that hangs up politely.** See `resumable-websocket.ts`.
 * - **A long outage.** The stock backoff reaches five minutes, and it does not
 *   know the network just came back; a wake signal cuts the wait short.
 *
 * This is transport, deliberately: it sits under `Relay`, so `pool.req`,
 * `pool.subscription`, the loaders and per-relay subscriptions all recover
 * without knowing it exists. Nothing here re-sends a REQ — applesauce does
 * that when the retried subscription reopens the socket.
 */

import type { Relay, RelayOptions, RelayPool } from "applesauce-relay";
import {
  type Observable,
  Subject,
  type Subscription,
  filter,
  map,
  of,
  race,
  switchMap,
  take,
  timer,
} from "rxjs";
import {
  LIVE_RECONNECT,
  STABLE_CONNECTION_MS,
  reconnectDelay,
} from "@/lib/relay-reconnect";
import { createResumableSockets } from "@/lib/resumable-websocket";
import type { WakeReason } from "@/lib/wake-signal";

/** A connected relay silent for this long is asked whether it is still there. */
export const PROBE_INTERVAL_MS = 30_000;

/**
 * How long a probed relay has to say anything at all. Generous on purpose:
 * aborting a healthy socket costs a reconnect and a NIP-42 re-authentication.
 */
export const PROBE_TIMEOUT_MS = 10_000;

/**
 * While the browser reports no network, dial anyway this often.
 * `navigator.onLine === false` is normally trustworthy, but some environments
 * report it permanently; waiting only for an `online` event there would mean
 * never reconnecting.
 */
export const OFFLINE_RECHECK_MS = 60_000;

/**
 * A REQ no relay has events for: an id nobody can produce, and `limit: 0`.
 * NIP-01 requires an EOSE (or CLOSED) in answer, which is the reply being
 * listened for. Same filter applesauce's own ping uses.
 */
const PROBE_FILTER = { ids: ["a".repeat(64)], limit: 0 };

interface RelayHealth {
  /** When the current connection opened; 0 while disconnected. */
  openedAt: number;
  /** Consecutive reconnects that did not lead to a stable connection. */
  streak: number;
  /**
   * Whether this relay has answered a probe since its socket was last
   * aborted. A relay that ignores the probe REQ entirely — some do go silent
   * on REQs they dislike — must not be torn down every thirty seconds for it,
   * so after one abort a relay has to prove it answers before it can be
   * aborted again.
   */
  answers: boolean;
  /** Probes that went unanswered since it last answered one. */
  missed: number;
}

export interface RelayResumeConfig {
  /** Signals that connections may have died unnoticed. */
  wake$: Observable<WakeReason>;
  probeIntervalMs?: number;
  probeTimeoutMs?: number;
  /** Defaults to `navigator.onLine`, treating "unknown" as online. */
  isOnline?: () => boolean;
  random?: () => number;
}

export interface RelayResume {
  /** Options for the pool's relays. Pass to the pool constructor. */
  relayOptions: RelayOptions;
  /** Start watching a pool built with `relayOptions`. Returns a stop function. */
  attach: (pool: RelayPool) => () => void;
}

function browserIsOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

export function createRelayResume(config: RelayResumeConfig): RelayResume {
  const {
    wake$,
    probeIntervalMs = PROBE_INTERVAL_MS,
    probeTimeoutMs = PROBE_TIMEOUT_MS,
    isOnline = browserIsOnline,
    random = Math.random,
  } = config;

  const sockets = createResumableSockets();
  /** Re-emits wake signals to every reconnect timer waiting out a backoff. */
  const kick$ = new Subject<WakeReason>();

  const relayOptions: RelayOptions = {
    // Structurally a WebSocket as far as rxjs uses one; see the class.
    WebSocket: sockets.WebSocket as RelayOptions["WebSocket"],
    // `pool.subscription()` falls back to this. Its stock value only behaves
    // as "retry forever" by accident of `resetOnSuccess`; say so outright.
    subscriptionReconnect: LIVE_RECONNECT,
  };

  const attach = (pool: RelayPool) => {
    const health = new Map<Relay, RelayHealth>();
    const cleanups = new Map<Relay, () => void>();
    const probing = new Set<Relay>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    /** The message listener of each probe still in flight, by its timer. */
    const probes = new Map<ReturnType<typeof setTimeout>, Subscription>();
    let probeSeq = 0;

    const adopt = (relay: Relay) => {
      if (health.has(relay)) return;
      const state: RelayHealth = {
        openedAt: relay.connected ? Date.now() : 0,
        streak: 0,
        answers: false,
        missed: 0,
      };
      health.set(relay, state);

      const opened = relay.open$.subscribe(() => {
        state.openedAt = Date.now();
      });
      cleanups.set(relay, () => opened.unsubscribe());

      // Called once per lost connection, before the relay may be dialled
      // again; `ready$` stays false until the returned observable emits.
      relay.reconnectTimer = () => {
        const lasted = state.openedAt ? Date.now() - state.openedAt : 0;
        if (lasted >= STABLE_CONNECTION_MS) state.streak = 0;
        state.openedAt = 0;

        return race(timer(reconnectDelay(state.streak++, random)), kick$).pipe(
          take(1),
          // No interface, no point dialling — and a failed dial is recorded
          // against the relay's liveness for something that is our fault.
          switchMap(() =>
            isOnline()
              ? of(0)
              : race(
                  kick$.pipe(filter((reason) => reason === "online")),
                  timer(OFFLINE_RECHECK_MS),
                ).pipe(take(1)),
          ),
          map(() => 0),
        );
      };
    };

    const probe = (relay: Relay) => {
      if (!relay.connected || probing.has(relay)) return;
      const state = health.get(relay);
      if (!state) return;

      const id = `ping:${Date.now().toString(36)}-${++probeSeq}`;
      probing.add(relay);

      // ANY message proves the socket is alive — a relay may answer the
      // probe with a NOTICE, or be too busy streaming events to get to it.
      //
      // Counted from here, not compared by timestamp: `lastMessageAt` is a
      // wall-clock millisecond, and a message that arrived in the same
      // millisecond the probe was sent — BEFORE it — read as an answer to it.
      // The dead socket was then left alone until the next quiet check.
      let heard = false;
      const listening = relay.message$.subscribe(() => {
        heard = true;
        listening.unsubscribe();
      });
      relay.send(["REQ", id, PROBE_FILTER]);

      const timeout = setTimeout(() => {
        timers.delete(timeout);
        probes.delete(timeout);
        probing.delete(relay);
        listening.unsubscribe();
        if (!health.has(relay)) return;

        if (heard) {
          state.answers = true;
          state.missed = 0;
          if (relay.connected) relay.send(["CLOSE", id]);
          return;
        }
        // It noticed on its own in the meantime; the retry path has it.
        if (!relay.connected) return;

        const mayAbort = state.answers || state.missed === 0;
        state.missed++;
        if (!mayAbort) return;
        state.answers = false;
        sockets.abort(relay.url, "relay stopped responding");
      }, probeTimeoutMs);
      timers.add(timeout);
      probes.set(timeout, listening);
    };

    for (const relay of pool.relays.values()) adopt(relay);
    const added = pool.add$.subscribe(adopt);
    const removed = pool.remove$.subscribe((relay) => {
      cleanups.get(relay)?.();
      cleanups.delete(relay);
      health.delete(relay);
      probing.delete(relay);
    });

    // The backstop: finds a dead socket even if no wake signal fired. Checked
    // more often than the quiet threshold, or a relay that last spoke just
    // after a check would wait out two full intervals — measured at 70s.
    const interval = setInterval(() => {
      const quietSince = Date.now() - probeIntervalMs;
      for (const relay of pool.relays.values()) {
        if (relay.lastMessageAt <= quietSince) probe(relay);
      }
    }, probeIntervalMs / 3);
    unref(interval);

    const woke = wake$.subscribe((reason) => {
      // Relays waiting out a backoff redial now…
      kick$.next(reason);
      // …and relays that look connected have to prove it.
      for (const relay of pool.relays.values()) probe(relay);
    });

    return () => {
      clearInterval(interval);
      for (const timeout of timers) clearTimeout(timeout);
      timers.clear();
      for (const listening of probes.values()) listening.unsubscribe();
      probes.clear();
      woke.unsubscribe();
      added.unsubscribe();
      removed.unsubscribe();
      for (const cleanup of cleanups.values()) cleanup();
      cleanups.clear();
      health.clear();
    };
  };

  return { relayOptions, attach };
}

/** Keep a housekeeping timer from holding a Node process (tests) open. */
function unref(handle: unknown): void {
  (handle as { unref?: () => void }).unref?.();
}
