/**
 * The per-relay "this relay refused us with `auth-required:`" signal.
 *
 * applesauce v6 kept two sticky flags on every `Relay` — `authRequiredForRead$`
 * (a REQ answered `CLOSED auth-required:`) and `authRequiredForPublish$` (an
 * EVENT answered `OK false auth-required:`) — cleared only when the socket
 * reset. v7 removed them: auth-required is now handled per operation, through
 * `onAuthRequired` and `waitForAuth`. Three things in grimoire still need the
 * relay-wide fact, not the operation-scoped one:
 *
 * - `relay-auth-manager` re-arms the NIP-42 prompt when a relay refuses an
 *   operation while holding a challenge nobody acted on (its "priority 4").
 *   Without the flag a REQ refused after the prompt expired waits on an
 *   authentication nobody is asked for.
 * - `streamWithEose` settles a refused relay as `auth-required` at once,
 *   instead of letting a chat spinner run out the 15s backstop.
 * - `publish-service` stops waiting on a refused EVENT when the relay gave us
 *   no challenge to sign.
 *
 * So the flags are rebuilt here from `relay.message$`, with v6's semantics
 * (sticky until the socket drops), and attached to the relay under v6's names
 * so `relay-auth-manager`'s optional `AuthRelay` fields find them. Installed by
 * `BlockingRelayPool` on every relay it creates, before anyone else hears of
 * the relay.
 */

import { BehaviorSubject, Subscription, type Observable } from "rxjs";
import type { Relay } from "applesauce-relay";

const AUTH_REQUIRED_PREFIX = "auth-required:";

interface AuthRequiredState {
  read$: BehaviorSubject<boolean>;
  publish$: BehaviorSubject<boolean>;
  subscription: Subscription;
}

/** The two v6 observables, as `relay-auth-manager` reads them off a relay. */
export interface AuthRequiredRelay {
  authRequiredForRead$?: Observable<boolean>;
  authRequiredForPublish$?: Observable<boolean>;
}

const states = new WeakMap<Relay, AuthRequiredState>();

function isAuthRequiredReason(reason: unknown): boolean {
  return typeof reason === "string" && reason.startsWith(AUTH_REQUIRED_PREFIX);
}

/**
 * Start tracking auth-required refusals on a relay. Idempotent. Returns a
 * teardown that stops listening (the flags keep their last value).
 */
export function trackAuthRequired(relay: Relay): () => void {
  const existing = states.get(relay);
  if (existing) return () => existing.subscription.unsubscribe();

  const read$ = new BehaviorSubject(false);
  const publish$ = new BehaviorSubject(false);
  const subscription = new Subscription();

  subscription.add(
    relay.message$.subscribe((message: unknown) => {
      if (!Array.isArray(message)) return;
      if (message[0] === "CLOSED" && isAuthRequiredReason(message[2])) {
        if (!read$.value) read$.next(true);
      } else if (
        message[0] === "OK" &&
        message[2] === false &&
        isAuthRequiredReason(message[3])
      ) {
        if (!publish$.value) publish$.next(true);
      }
    }),
  );

  // v6 cleared both flags in `resetState()`, i.e. when the socket went away —
  // a new connection has to be refused again before it counts as gated.
  subscription.add(
    relay.connected$.subscribe((connected) => {
      if (connected) return;
      if (read$.value) read$.next(false);
      if (publish$.value) publish$.next(false);
    }),
  );

  states.set(relay, { read$, publish$, subscription });

  // v6's property names, for relay-auth-manager's optional AuthRelay fields.
  Object.assign(relay as Relay & AuthRequiredRelay, {
    authRequiredForRead$: read$.asObservable(),
    authRequiredForPublish$: publish$.asObservable(),
  });

  return () => subscription.unsubscribe();
}

function stateFor(relay: Relay): AuthRequiredState {
  // Pools built by createResumablePool() track every relay from creation; a
  // relay from anywhere else (a test's bare RelayPool) starts tracking on
  // first read, which is still before the caller sends anything to it.
  if (!states.has(relay)) trackAuthRequired(relay);
  return states.get(relay)!;
}

/** Sticky "a REQ was refused auth-required" flag. */
export function authRequiredForRead$(relay: Relay): Observable<boolean> {
  return stateFor(relay).read$;
}

/** Sticky "an EVENT was refused auth-required" flag. */
export function authRequiredForPublish$(relay: Relay): Observable<boolean> {
  return stateFor(relay).publish$;
}

/**
 * Whether this client could answer a relay's NIP-42 challenge right now — a
 * signer is available and the relay is not set to "never".
 *
 * Installed by `relay-auth.ts`, which owns the signer and the preferences;
 * kept here, behind a setter, so the read path does not import the auth
 * manager's localStorage and Dexie wiring. Until it is installed (tests, or
 * code that never loads the manager) every relay counts as authenticable.
 */
let authPossible: (url: string) => boolean = () => true;

export function setAuthPossible(predicate: (url: string) => boolean): void {
  authPossible = predicate;
}

export function canAuthenticate(url: string): boolean {
  return authPossible(url);
}
