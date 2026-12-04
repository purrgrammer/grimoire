/**
 * A `RelayPool` that honours the NIP-51 kind-10006 blocked relay list.
 *
 * Every pool in grimoire is one of these. Enforcement sits in `group()` because
 * that is applesauce's single funnel: `req`, `event`, `negentropy`, `publish`,
 * `request`, `subscription`, `subscriptionMap`, `outboxSubscription`, `count`
 * and `sync` all call `this.group(relays)` before touching a socket, and
 * `group()` is what turns a URL into a registered `Relay`. Filtering here also
 * covers the loaders in `loaders.ts`, which resolve relay hints internally where
 * no call-site filter could reach them.
 *
 * The array form is kept an array on purpose. Converting it to an observable so
 * the group could react to the block list looks tempting and is a trap:
 * `RelayGroup.relays` throws "This group was created with an observable" and
 * `has()`, `add()`, `remove()`, `negentropy()` and `sync()` all read it. Live
 * changes are handled by pruning instead.
 */

import { RelayGroup, RelayPool } from "applesauce-relay";
import type {
  FilterInput,
  GroupSubscriptionOptions,
  PoolRelayInput,
  RelayOptions,
} from "applesauce-relay";
import type { NostrEvent } from "nostr-tools";
import { NEVER, Subscription, catchError, isObservable, map } from "rxjs";
import type { Observable } from "rxjs";
import { normalizeRelayURL } from "@/lib/relay-url";
import { blocked$, filterBlockedRelays } from "./blocked-relays";
import { trackAuthRequired } from "./relay-auth-required";

/**
 * Keeps applesauce v6's live-subscription policy on top of v7.
 *
 * - **No auth deadline.** v7 bounds every auth phase at 30s (`authTimeout`)
 *   and then fails the relay. A live subscription in v6 waited indefinitely,
 *   which is what lets a user answer the NIP-42 prompt a minute later and
 *   have the feed or chat fill in. One-shot requests keep v7's bound: their
 *   callers already impose their own deadline.
 * - **Total failure is silence, not an error.** v7 errors a group
 *   subscription once every relay in it has failed. v6 swallowed per-relay
 *   failures and stayed open, and none of grimoire's ~two dozen
 *   `subscription()` call sites handle an error — in v7 each would surface as
 *   an unhandled rxjs error. The stream still never delivers anything, exactly
 *   as before.
 */
export class GrimoireRelayGroup extends RelayGroup {
  override subscription(
    filters: FilterInput,
    opts?: GroupSubscriptionOptions,
  ): Observable<NostrEvent> {
    return super.subscription(filters, { authTimeout: false, ...opts }).pipe(
      catchError((error: unknown) => {
        console.warn("[relay] every relay in a subscription failed:", error);
        return NEVER;
      }),
    );
  }
}

export class BlockingRelayPool extends RelayPool {
  /** Prunes sockets to relays that become blocked after they were opened. */
  private blockedSubscription: Subscription;

  constructor(options?: RelayOptions) {
    super(options);

    // Rebuild v6's per-relay auth-required flags (see relay-auth-required.ts).
    // Subscribed before anything else can be, so the flags are on the relay
    // by the time relay-auth-manager's own add$ subscriber sees it.
    this.blockedSubscription = new Subscription();
    this.blockedSubscription.add(
      this.add$.subscribe((relay) => {
        this.blockedSubscription.add(trackAuthRequired(relay));
      }),
    );

    // Cold start never waits for the list: the set is empty until the kind-10006
    // event arrives, so relays connect and are pruned when it lands.
    this.blockedSubscription.add(
      blocked$.subscribe((blocked) => {
        if (blocked.size === 0) return;
        this.pruneBlocked(blocked);
      }),
    );
  }

  /**
   * Closes and drops any live relay that is now blocked.
   *
   * Matching cannot compare the blocked set against `relays` keys directly:
   * those keys come from applesauce's `normalizeURL`, which does not lowercase,
   * while the blocked set does. `remove()` looks its argument up raw
   * (`this.relays.get(relay)`), so removal has to pass the pool's own key back.
   *
   * `Relay.close()` cancels the pending reconnect timer and completes `ready$`
   * so a subscriber still holding the relay cannot re-arm it — a subscription
   * opened before the block keeps the dead instance, but it cannot reconnect.
   */
  private pruneBlocked(blocked: ReadonlySet<string>): void {
    for (const key of [...this.relays.keys()]) {
      let normalized: string;
      try {
        normalized = normalizeRelayURL(key);
      } catch {
        continue;
      }
      if (blocked.has(normalized)) this.remove(key, true);
    }
  }

  /**
   * Mirrors `RelayPool.group()` (liveness filter, then URL → `Relay`) with the
   * blocklist applied first, and returns a {@link GrimoireRelayGroup}.
   */
  override group(relays: PoolRelayInput): RelayGroup {
    const toRelays = (urls: string[]) =>
      this.filterRelays(filterBlockedRelays(urls)).map((url) =>
        // This IS the chokepoint: the blocklist was applied on the line above.
        // eslint-disable-next-line no-restricted-syntax
        this.relay(url),
      );
    return new GrimoireRelayGroup(
      isObservable(relays) ? relays.pipe(map(toRelays)) : toRelays(relays),
    );
  }

  /**
   * v7 routes `req`, `subscription`, `subscriptionMap` and
   * `outboxSubscription` through `liveGroup()`, which builds a bare
   * `RelayGroup` itself — skipping `group()`, and with it the blocklist —
   * whenever a pool has applesauce `liveness` sources. Grimoire's pools have
   * none (`RelayLiveness` is our own service), so this only pins that path to
   * `group()` should one ever be configured.
   */
  protected override liveGroup(relays: PoolRelayInput): RelayGroup {
    return this.group(relays);
  }

  override close(): void {
    this.blockedSubscription.unsubscribe();
    super.close();
  }
}

export default BlockingRelayPool;
