/**
 * Publishing a NIP-17 gift wrap, anonymously.
 *
 * Every wrap addressed to someone else goes through here, on
 * `dm-publish-pool.ts`, which no auth manager watches. See that file for why
 * an authenticated socket defeats the ephemeral key the wrap is signed with.
 *
 * Two applesauce behaviours shape this:
 *
 * - `Relay.publish()` answers an `auth-required` OK by entering an auth phase:
 *   it waits (30s by default) for someone to authenticate and then resends.
 *   Nothing authenticates on this pool, so that wait is pure cost —
 *   `waitForAuth: false` ends the publish at the refusal instead, as an
 *   `AuthRequiredError`. `refusedRelays` still skips a relay that demanded
 *   auth once for the rest of the session rather than asking it again.
 * - Retries are disabled: retrying is what an app does when it intends to
 *   authenticate, and this one never will.
 */

import { AuthRequiredError } from "applesauce-relay";
import type { NostrEvent } from "nostr-tools";
import dmPublishPool from "@/services/dm-publish-pool";
import { normalizeRelayURL, isValidRelayURL } from "@/lib/relay-url";
import { isRelayBlocked } from "@/services/blocked-relays";

/** A relay that demands auth is answered fast, not waited out. */
const PUBLISH_TIMEOUT_MS = 10_000;

/** What one relay did with a wrap. */
export interface GiftWrapDelivery {
  relay: string;
  ok: boolean;
  /**
   * The relay would only take this wrap from an identified sender. Reported,
   * never satisfied — authenticating is the disclosure the wrap exists to
   * avoid.
   */
  authRequired: boolean;
  error?: string;
}

/** Relays that demanded auth for an EVENT this session. */
const refusedRelays = new Set<string>();

/** Forget the refusals — for tests, and for a relay-settings change. */
export function resetGiftWrapRefusals(): void {
  refusedRelays.clear();
}

function isAuthRequired(error: unknown): boolean {
  if (error instanceof AuthRequiredError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("auth-required");
}

/**
 * Publish one gift wrap to each relay, in parallel, on the unauthenticated
 * pool.
 *
 * Never throws for a relay-level failure — the caller needs to see WHICH
 * relays took it, because "the peer copy reached nothing" and "one of four
 * relays was down" are different messages to show a sender.
 */
export async function publishGiftWrap(
  wrap: NostrEvent,
  relays: string[],
): Promise<GiftWrapDelivery[]> {
  // `normalizeRelayURL` THROWS on a malformed URL, and one bad entry must not
  // take the other deliveries down with it — this function's contract is that
  // a relay-level problem is reported, not raised.
  const targets = Array.from(
    new Set(
      relays.filter(isValidRelayURL).map((url) => normalizeRelayURL(url)),
    ),
  );

  return Promise.all(
    targets.map(async (relay): Promise<GiftWrapDelivery> => {
      // A single-relay publish, so the pool's group() filter never sees it.
      // Reported rather than skipped: a gift wrap that reached none of a peer's
      // inbox relays is undeliverable, and the sender needs to know why.
      if (isRelayBlocked(relay)) {
        return {
          relay,
          ok: false,
          authRequired: false,
          error: "Relay is on your blocked relays list (kind 10006)",
        };
      }

      if (refusedRelays.has(relay)) {
        return {
          relay,
          ok: false,
          authRequired: true,
          error: "Relay requires authentication to accept an event",
        };
      }

      try {
        // A gift wrap is published one relay at a time so the sender can be
        // told which relays took it; blocked relays are rejected above.
        // eslint-disable-next-line no-restricted-syntax
        const response = await dmPublishPool.relay(relay).publish(wrap, {
          retries: 0,
          timeout: PUBLISH_TIMEOUT_MS,
          // Never wait for an authentication this pool will not perform.
          waitForAuth: false,
        });

        if (response.ok) return { relay, ok: true, authRequired: false };

        const authRequired =
          response.message?.startsWith("auth-required") ?? false;
        if (authRequired) refusedRelays.add(relay);
        return {
          relay,
          ok: false,
          authRequired,
          ...(response.message ? { error: response.message } : {}),
        };
      } catch (error) {
        const authRequired = isAuthRequired(error);
        if (authRequired) refusedRelays.add(relay);
        return {
          relay,
          ok: false,
          authRequired,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
}
