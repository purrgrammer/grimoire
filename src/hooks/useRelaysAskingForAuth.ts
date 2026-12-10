import { useMemo } from "react";
import { combineLatest, map, of, switchMap, type Observable } from "rxjs";
import { use$ } from "applesauce-react/hooks";
import type { Relay } from "applesauce-relay";
import pool from "@/services/relay-pool";
import { authRequiredForRead$ } from "@/services/relay-auth-required";
import { normalizeRelayURL } from "@/lib/relay-url";

/** Whether one relay is holding reads back until we authenticate. */
function asksForAuth$(relay: Relay): Observable<boolean> {
  return combineLatest([relay.status$, authRequiredForRead$(relay)]).pipe(
    map(
      ([status, refused]) =>
        !status.authenticated && (refused || status.challenge !== null),
    ),
  );
}

/**
 * Which of `urls` are asking us to authenticate before they serve reads: a
 * REQ on the socket was refused `auth-required:`, or the relay sent an AUTH
 * challenge nobody answered — and the socket is not authenticated.
 *
 * Only relays the pool already holds are considered: a relay nothing has
 * connected to has asked for nothing. Reactive, so a relay drops out of the
 * list as soon as the reader authenticates.
 */
export function useRelaysAskingForAuth(urls: readonly string[]): string[] {
  const key = useMemo(() => {
    const normalized = new Set<string>();
    for (const url of urls) {
      try {
        normalized.add(normalizeRelayURL(url));
      } catch {
        // A malformed hint names no relay.
      }
    }
    return [...normalized].sort().join(" ");
  }, [urls]);

  const asking = use$(() => {
    const wanted = key ? key.split(" ") : [];
    if (wanted.length === 0) return of([] as string[]);
    // Re-evaluated when relays join the pool: the loader usually creates
    // them after this window mounts.
    return pool.relays$.pipe(
      switchMap((relays) => {
        const present = wanted
          .map((url) => relays.get(url))
          .filter((relay): relay is Relay => !!relay);
        if (present.length === 0) return of([] as string[]);
        return combineLatest(present.map(asksForAuth$)).pipe(
          map((flags) =>
            present.filter((_, i) => flags[i]).map((relay) => relay.url),
          ),
        );
      }),
    );
  }, [key]);

  return asking ?? [];
}
