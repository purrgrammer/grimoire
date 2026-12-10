import {
  catchError,
  concat,
  defer,
  filter as rxFilter,
  from,
  map,
  merge,
  of,
  share,
  Subject,
  switchMap,
  take,
  takeUntil,
  type Observable,
} from "rxjs";
import type { Filter } from "nostr-tools";
import type { Relay } from "applesauce-relay";
import pool from "@/services/relay-pool";
import { isRelayBlocked } from "@/services/blocked-relays";
import { authRequiredForRead$ } from "@/services/relay-auth-required";
import { getRelayInfo } from "@/lib/nip11";
import type { NostrFilter } from "@/types/nostr";

export type CountStatus =
  "pending" | "loading" | "success" | "error" | "unsupported" | "auth-required";

export interface RelayCountResult {
  url: string;
  status: CountStatus;
  count?: number;
  error?: string;
  /**
   * `auth-required` only: the relay never answered, but it is asking for
   * authentication (an unanswered AUTH challenge, or a read it already
   * refused). Without this it refused THIS COUNT outright.
   */
  unanswered?: boolean;
}

/** How long a relay has to answer, not counting time spent waiting on auth. */
export const COUNT_TIMEOUT = 30_000;

/**
 * Check if relay supports NIP-45 via NIP-11 relay info
 * Returns: true = supported, false = not supported, null = unknown (couldn't fetch info)
 */
async function checkNip45Support(url: string): Promise<boolean | null> {
  try {
    const info = await getRelayInfo(url);
    if (!info) return null; // Couldn't fetch relay info
    if (!info.supported_nips) return null; // No NIP support info available
    return info.supported_nips.includes("45");
  } catch {
    return null; // Error fetching info
  }
}

/** Whether the relay is asking us to authenticate and we have not. */
function isAskingForAuth(relay: Relay): boolean {
  if (relay.authenticated) return false;
  if (relay.challenge) return true;
  let refused = false;
  authRequiredForRead$(relay)
    .pipe(take(1))
    .subscribe((value) => (refused = value));
  return refused;
}

/**
 * A NIP-45 COUNT against one relay.
 *
 * Emits `auth-required` as soon as the relay refuses the COUNT with
 * `CLOSED auth-required:`. That is not final: the COUNT stays open, waiting
 * for authentication (applesauce suspends the timeout meanwhile), and once
 * the reader authenticates it is re-sent and the count follows. An
 * auth-required that IS final (see below) also counts again once the socket
 * authenticates. Unsubscribe to stop waiting.
 *
 * `nip11` and `timeout` are injectable for tests.
 */
export function countFromRelay(
  url: string,
  filter: NostrFilter,
  {
    nip11 = checkNip45Support,
    timeout = COUNT_TIMEOUT,
  }: {
    nip11?: (url: string) => Promise<boolean | null>;
    timeout?: number;
  } = {},
): Observable<RelayCountResult> {
  // Before the NIP-11 lookup, not after: a blocked relay should get no traffic
  // at all, not even the HTTP info fetch.
  if (isRelayBlocked(url)) {
    return of({
      url,
      status: "error",
      error: "On your blocked relays list (kind 10006)",
    });
  }

  return from(nip11(url)).pipe(
    switchMap((nip45Supported) => {
      // If we know for sure the relay doesn't support NIP-45, return early
      if (nip45Supported === false) {
        return of<RelayCountResult>({
          url,
          status: "unsupported",
          error: "NIP-45 not supported (per relay info)",
        });
      }

      // COUNT is inherently per-relay; guarded by the isRelayBlocked() check above.
      // eslint-disable-next-line no-restricted-syntax
      const relay = pool.relay(url);

      const attempt = (
        retryAfterAuth: boolean,
      ): Observable<RelayCountResult> => {
        const refused = new Subject<RelayCountResult>();
        const count = relay
          .count(filter as Filter, undefined, {
            // applesauce's own clock, not an outer rxjs timeout: it is
            // suspended while the COUNT waits for authentication, so a relay
            // that is waiting for the reader to sign is not reported as one
            // that did not respond.
            timeout,
            // Wait for the reader as long as the window is open.
            authTimeout: false,
            onAuthRequired: () =>
              refused.next({ url, status: "auth-required" }),
          })
          .pipe(
            map((result): RelayCountResult => ({
              url,
              status: "success",
              count: result.count,
            })),
            catchError((err: Error) => {
              // Refused again after authenticating: applesauce gives up.
              if (err?.name === "AuthRequiredError") {
                return of<RelayCountResult>({ url, status: "auth-required" });
              }
              if (err?.name === "RelayCountTimeoutError") {
                // No answer from a relay that is asking us to authenticate:
                // that, not the silence, is the thing to show.
                if (isAskingForAuth(relay)) {
                  return of<RelayCountResult>({
                    url,
                    status: "auth-required",
                    unanswered: true,
                  });
                }
                // If we couldn't check NIP-11, the timeout might mean no NIP-45 support
                return of<RelayCountResult>({
                  url,
                  status: "error",
                  error:
                    nip45Supported === null
                      ? "Timeout - relay may not support NIP-45"
                      : "Timeout - relay did not respond",
                });
              }
              return of<RelayCountResult>({
                url,
                status: "error",
                error: err?.message || "Connection error",
              });
            }),
          );

        // The final answer completes the stream and ends the provisional one.
        const final = count.pipe(share());
        return merge(
          refused.pipe(takeUntil(final)),
          final.pipe(
            switchMap((result) =>
              // A FINAL auth-required — no answer from a relay asking for
              // auth, or refused again — has no COUNT left open for
              // authentication to resume. Count once more when the socket
              // authenticates, so the Authenticate button still leads
              // somewhere. Once: a relay that refuses an authenticated reader
              // is not asked again.
              result.status === "auth-required" &&
              retryAfterAuth &&
              !relay.authenticated
                ? concat(
                    of(result),
                    relay.authenticated$.pipe(
                      rxFilter(Boolean),
                      take(1),
                      switchMap(() => attempt(false)),
                    ),
                  )
                : of(result),
            ),
          ),
        );
      };

      return defer(() => attempt(true));
    }),
    catchError((err) =>
      of<RelayCountResult>({
        url,
        status: "error",
        error: err instanceof Error ? err.message : "Unknown error",
      }),
    ),
  );
}
