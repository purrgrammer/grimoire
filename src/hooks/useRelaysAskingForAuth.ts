import { useMemo } from "react";
import {
  combineLatest,
  distinctUntilChanged,
  map,
  of,
  switchMap,
  type Observable,
} from "rxjs";
import { use$ } from "applesauce-react/hooks";
import type { Relay } from "applesauce-relay";
import { normalizeURL } from "applesauce-core/helpers";
import pool from "@/services/relay-pool";
import { authRequiredForRead$ } from "@/services/relay-auth-required";

export interface RelayAuthState {
  /** Unauthenticated relays holding reads back for authentication. */
  asking: string[];
  /** Relays whose socket is authenticated. */
  authenticated: string[];
}

const NONE: RelayAuthState = { asking: [], authenticated: [] };

type Verdict = "asking" | "authenticated" | null;

function verdict$(relay: Relay): Observable<Verdict> {
  return combineLatest([relay.status$, authRequiredForRead$(relay)]).pipe(
    map(([status, refused]): Verdict => {
      if (status.authenticated) return "authenticated";
      return refused || status.challenge !== null ? "asking" : null;
    }),
  );
}

/**
 * Which of `urls` are asking us to authenticate before they serve reads — a
 * REQ on the socket was refused `auth-required:`, or the relay sent an AUTH
 * challenge nobody answered, on an unauthenticated socket — and which are
 * already authenticated.
 *
 * Only relays the pool already holds are considered: a relay nothing has
 * connected to has asked for nothing. Reactive: a relay moves from `asking`
 * to `authenticated` the moment the reader authenticates, which is what a
 * caller keys a reload on.
 */
export function useRelaysAskingForAuth(
  urls: readonly string[],
): RelayAuthState {
  const key = useMemo(() => {
    const normalized = new Set<string>();
    for (const url of urls) {
      try {
        // The pool's own normalization, so the lookup below hits its keys.
        normalized.add(normalizeURL(url));
      } catch {
        // A malformed hint names no relay.
      }
    }
    return [...normalized].sort().join(" ");
  }, [urls]);

  const state = use$(() => {
    const wanted = key ? key.split(" ") : [];
    if (wanted.length === 0) return of(NONE);
    return pool.relays$.pipe(
      // Every relay joining the pool emits; only ours matter. The loader
      // usually creates them after the window mounts.
      map((relays) =>
        wanted
          .map((url) => relays.get(url))
          .filter((relay): relay is Relay => !!relay),
      ),
      distinctUntilChanged(
        (a, b) => a.length === b.length && a.every((r, i) => r === b[i]),
      ),
      switchMap((present) => {
        if (present.length === 0) return of(NONE);
        return combineLatest(present.map(verdict$)).pipe(
          map((verdicts) => ({
            asking: present
              .filter((_, i) => verdicts[i] === "asking")
              .map((r) => r.url),
            authenticated: present
              .filter((_, i) => verdicts[i] === "authenticated")
              .map((r) => r.url),
          })),
        );
      }),
      distinctUntilChanged(
        (a, b) =>
          a.asking.join(" ") === b.asking.join(" ") &&
          a.authenticated.join(" ") === b.authenticated.join(" "),
      ),
    );
  }, [key]);

  return state ?? NONE;
}
