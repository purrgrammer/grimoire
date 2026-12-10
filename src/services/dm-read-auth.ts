/**
 * Answering NIP-42 on the relays that hold this account's mail.
 *
 * A DM relay demanding authentication before it will serve your inbox is the
 * normal case, not an exception — that is most of what a DM relay is FOR. But
 * grimoire's `relayAuthManager` only authenticates on its own initiative for
 * relays the user has explicitly marked `always`; everything else parks the
 * challenge and waits for a person to answer a prompt. For an inbox read that
 * is indistinguishable from an empty inbox: the REQ is refused, applesauce's
 * read gate holds it waiting for an authentication nobody is going to perform,
 * and the conversation list comes back short with no error anywhere.
 *
 * So DM reads answer the challenge themselves. This is not a general loosening
 * of the auth policy — it is scoped to the relays `ownDmReadRelays` returned,
 * which are the ones the user nominated for their own mail, and it happens
 * only after they have asked for their inbox to be opened. Identifying
 * yourself to your own mailbox discloses nothing it does not already hold, and
 * it is the same reasoning that keeps reads on the authenticated pool while
 * sends go out on the anonymous one (`dm-publish-pool.ts`).
 *
 * Nothing here writes a preference. A relay authenticated for a DM read is
 * authenticated for that socket, not marked `always` behind the user's back.
 */

import {
  filter,
  firstValueFrom,
  map,
  merge,
  of,
  Subscription,
  timeout,
} from "rxjs";
import type { Filter, NostrEvent } from "nostr-tools";
import {
  requestEventsWithOutcome,
  type RequestOutcome,
} from "@/lib/relay-subscription";
import pool from "./relay-pool";
import type eventStore from "./event-store";
import { isRelayBlocked } from "./blocked-relays";
import { canAuthenticate } from "./relay-auth-required";
import { normalizeRelayURL } from "@/lib/relay-url";

/**
 * Watch these relays and authenticate as challenges arrive.
 *
 * A subscription rather than a promise, and it must outlive the read: the
 * challenge usually arrives AFTER the REQ, because the REQ is what opens the
 * socket. Answering it mid-read is exactly what unblocks applesauce's gate,
 * which retries the refused REQ once `authenticated$` turns true.
 *
 * Sockets also reconnect, and applesauce clears its auth state on both open
 * and close — so this stays subscribed for as long as the caller is reading.
 */
export function authenticateDmRelays(relays: string[]): Subscription {
  const subscription = new Subscription();
  const urls = [...new Set(relays.map(normalizeRelayURL))];
  if (urls.length === 0) return subscription;

  // Imported lazily, and failure is survivable. `relay-auth` reaches for
  // localStorage and a Dexie migration at module load — which a
  // node-environment test of the inbox has no business paying for, and the
  // inbox is what imports this. If it cannot load, reads still run; they just
  // get whatever the unauthenticated relays will serve.
  // eslint-disable-next-line grimoire/no-inline-dynamic-import -- keeps relay-auth's localStorage and Dexie out of a node-environment inbox test, as above
  void import("./relay-auth")
    .then(({ default: relayAuthManager }) => {
      if (subscription.closed) return;

      for (const url of urls) {
        // Never hand a blocked relay to the auth manager: `pool.relay()`
        // registers it, and authenticating identifies the user to a relay they
        // asked never to be connected to.
        if (isRelayBlocked(url)) continue;

        // NIP-42 is per-socket; blocked relays are skipped by the continue above.
        // eslint-disable-next-line no-restricted-syntax
        const relay = pool.relay(url);
        // Idempotent, and required: the manager only knows about relays it has
        // been handed, and one reached for the first time by a DM read has
        // never been through `relayStateManager`.
        relayAuthManager.monitorRelay(relay);

        subscription.add(
          relay.challenge$.subscribe((challenge) => {
            if (!challenge || relay.authenticated) return;
            if (!relayAuthManager.hasSignerAvailable()) return;
            console.info(`[dm] answering auth challenge from ${url}`);
            relayAuthManager.authenticate(url).catch((error) => {
              // Reported, not thrown: one relay refusing to authenticate must
              // not stop the read from the three that would have served it.
              console.warn(`[dm] could not authenticate with ${url}:`, error);
            });
          }),
        );
      }
    })
    .catch((error) => {
      console.warn("[dm] relay auth unavailable for this read:", error);
    });

  return subscription;
}

/** Test seam: see `_capDmReadTimeoutForTests`. */
let timeoutCap = Number.POSITIVE_INFINITY;

/**
 * Test seam: cap every DM read's bound. An auth-gated relay with nobody to
 * answer its challenge is waited on for the whole 25s bound, which a test
 * cannot afford. `Infinity` restores the callers' own bounds.
 */
export function _capDmReadTimeoutForTests(ms: number): void {
  timeoutCap = ms;
}

/**
 * Wait until a relay that challenged us is authenticated, or `ms` elapses.
 * False at once for a relay that sent no challenge, or when this client could
 * not authenticate (no signer, relay set to "never"); false as soon as the
 * relay refuses the AUTH.
 */
function whenAuthenticated(url: string, ms: number): Promise<boolean> {
  const relay = pool.relays.get(url);
  if (!relay) return Promise.resolve(false);
  if (relay.authenticated) return Promise.resolve(true);
  if (!relay.challenge || ms <= 0 || !canAuthenticate(url))
    return Promise.resolve(false);
  // The subject holds the LAST verdict on this socket; only a new one counts.
  const before = relay.authenticationResponse;
  return firstValueFrom(
    merge(
      relay.authenticated$.pipe(
        filter(Boolean),
        map(() => true),
      ),
      // A refused AUTH is final for this read: nothing more will happen.
      relay.authenticationResponse$.pipe(
        filter(
          (response) =>
            response !== null && response !== before && !response.ok,
        ),
        map(() => false),
      ),
    ).pipe(timeout({ first: ms, with: () => of(false) })),
    { defaultValue: false },
  );
}

/**
 * A DM read that says, per relay, whether it was really answered.
 *
 * `requestEvents` cannot: it resolves with whatever arrived and never throws,
 * so a relay that refused the read, or one still mid-NIP-42 handshake, looks
 * exactly like a relay with no mail — and a history walk concludes it has
 * reached the beginning. Built on `requestEventsWithOutcome`, where only a
 * real EOSE (not one held back by an unanswered challenge) reads as "eose".
 *
 * That read settles an auth-gated relay at once instead of waiting, so the
 * waiting happens here: a relay that came back `auth-required` while holding a
 * challenge is given until `timeout` to be authenticated — by the responder
 * `authenticateDmRelays` installs — and is then asked again. Its second answer
 * replaces the first.
 */
export async function requestDmEvents(
  relays: string[],
  filters: Filter[],
  options: {
    timeout: number;
    /** Where events are added. Default none: wraps stay out of the store. */
    store?: typeof eventStore | null;
  },
): Promise<RequestOutcome> {
  const store = options.store ?? null;
  const bound = Math.min(options.timeout, timeoutCap);
  const deadline = Date.now() + bound;
  const first = await requestEventsWithOutcome(relays, filters, {
    store,
    timeout: bound,
  });

  const refused = Object.entries(first.relays)
    .filter(([, result]) => result === "auth-required")
    .map(([url]) => url);
  if (refused.length === 0) return first;

  const authenticated = (
    await Promise.all(
      refused.map(async (url) =>
        (await whenAuthenticated(url, deadline - Date.now())) ? url : null,
      ),
    )
  ).filter((url): url is string => url !== null);
  const remaining = deadline - Date.now();
  if (authenticated.length === 0 || remaining <= 0) return first;

  const retry = await requestEventsWithOutcome(authenticated, filters, {
    store,
    timeout: remaining,
  });
  const events = new Map<string, NostrEvent>();
  for (const event of [...first.events, ...retry.events])
    events.set(event.id, event);
  return {
    events: [...events.values()],
    relays: { ...first.relays, ...retry.relays },
  };
}
