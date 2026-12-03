import { timer } from "rxjs";
import type { RetryConfig } from "rxjs";

/** First reconnect delay; each consecutive failure multiplies it. */
export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_FACTOR = 1.5;
/** A relay that stays down is redialled at most this often. */
export const RECONNECT_MAX_MS = 5 * 60_000;
/** ±20%, so relays that dropped together do not redial in lockstep. */
export const RECONNECT_JITTER = 0.2;

/**
 * How long a connection has to last before it stops counting as a failed
 * attempt. applesauce resets its attempt counter the instant a socket opens,
 * so a relay that accepts the connection and hangs up straight away would be
 * redialled at the base delay forever; a connection has to prove itself
 * before the backoff forgets the failures that preceded it.
 */
export const STABLE_CONNECTION_MS = 30_000;

/**
 * Delay before reconnect attempt number `streak` (0 = first) to one relay.
 * Exponential, capped, jittered.
 */
export function reconnectDelay(
  streak: number,
  random: () => number = Math.random,
): number {
  const base = Math.min(
    RECONNECT_BASE_MS * RECONNECT_FACTOR ** Math.max(0, streak),
    RECONNECT_MAX_MS,
  );
  return Math.round(
    base * (1 - RECONNECT_JITTER + random() * 2 * RECONNECT_JITTER),
  );
}

/**
 * `reconnect` for a REQ that is meant to stay open.
 *
 * A live subscription has no point at which giving up is right: the window is
 * still on screen, and a subscription that stops retrying looks exactly like
 * a quiet relay. Passing a bare number here is a trap — applesauce expands
 * `reconnect: 5` to `retry({ count: 5 })` with no delay and no reset, so the
 * REQ burned its five attempts in about thirteen seconds of outage and then
 * stayed dead for as long as the window was open.
 *
 * The count is unbounded because pacing is not decided here: every REQ on a
 * relay waits on that relay's single reconnect timer (`reconnectDelay`, in
 * `relay-resume.ts`), so one socket is redialled on one schedule however many
 * subscriptions are waiting for it. The fixed second only keeps a retry from
 * racing the close event that arms that timer.
 */
export const LIVE_RECONNECT: RetryConfig = {
  count: Infinity,
  delay: () => timer(RECONNECT_BASE_MS),
  resetOnSuccess: true,
};
