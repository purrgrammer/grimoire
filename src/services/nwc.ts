/**
 * NWC (Nostr Wallet Connect) Service
 *
 * Provides a singleton WalletConnect instance for the application using
 * applesauce-wallet-connect for NIP-47 Lightning wallet integration.
 *
 * Architecture:
 * - All state is exposed via BehaviorSubject observables
 * - Components subscribe via use$() for automatic updates
 * - Notification subscription handles balance updates reactively
 * - Automatic retry with exponential backoff on failures
 */

import { WalletConnect } from "applesauce-wallet-connect";
import { parseWalletConnectURI } from "applesauce-wallet-connect/helpers";
import type { NWCConnection } from "@/types/app";
import {
  type Transaction,
  type TransactionsState,
  INITIAL_TRANSACTIONS_STATE,
} from "@/types/wallet";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { BehaviorSubject, Subscription, firstValueFrom, timeout } from "rxjs";
import { createResumablePool } from "./resumable-pool";
import { blocked$, isRelayBlocked } from "./blocked-relays";

// Dedicated relay pool for NWC — isolated from the shared app pool and relay
// liveness tracking, which can deprioritize or skip the wallet relay. Still
// resumable: the notification stream has to outlive the laptop's sleep.
const nwcPool = createResumablePool();
WalletConnect.pool = nwcPool;

// Internal state
let notificationSubscription: Subscription | null = null;
let notificationRetryTimeout: ReturnType<typeof setTimeout> | null = null;
/** Persistent support$ subscription — keeps events$ relay subscription alive */
let supportSubscription: Subscription | null = null;

/**
 * Connection status for the NWC wallet
 */
export type NWCConnectionStatus =
  "disconnected" | "connecting" | "connected" | "error";

// ============================================================================
// Observables - All state is exposed reactively
// ============================================================================

/** The current wallet instance (null if not connected) */
export const wallet$ = new BehaviorSubject<WalletConnect | null>(null);

/** Connection status */
export const connectionStatus$ = new BehaviorSubject<NWCConnectionStatus>(
  "disconnected",
);

/** Last connection error (null if no error) */
export const lastError$ = new BehaviorSubject<Error | null>(null);

/** Current balance in millisats */
export const balance$ = new BehaviorSubject<number | undefined>(undefined);

/** Transaction list state (lazy loaded) */
export const transactionsState$ = new BehaviorSubject<TransactionsState>(
  INITIAL_TRANSACTIONS_STATE,
);

// ============================================================================
// Internal helpers
// ============================================================================

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
  }
  return bytes;
}

/**
 * Subscribe to wallet notifications with automatic retry on error.
 * Notifications trigger balance refresh for real-time updates.
 */
function subscribeToNotifications(wallet: WalletConnect) {
  // Clean up existing subscription and pending retry
  notificationSubscription?.unsubscribe();
  notificationSubscription = null;
  if (notificationRetryTimeout) {
    clearTimeout(notificationRetryTimeout);
    notificationRetryTimeout = null;
  }

  let retryCount = 0;
  const maxRetries = 5;
  const baseDelay = 2000;

  function subscribe() {
    notificationSubscription = wallet.notifications$.subscribe({
      next: () => {
        retryCount = 0;

        // Recover from error state on successful notification
        if (connectionStatus$.value === "error") {
          connectionStatus$.next("connected");
          lastError$.next(null);
        }

        // Refresh balance and transactions on any notification
        refreshBalance();
        refreshTransactions();
      },
      error: (error) => {
        console.error("[NWC] Notification error:", error);

        if (retryCount < maxRetries) {
          const delay = baseDelay * Math.pow(2, retryCount);
          retryCount++;
          connectionStatus$.next("connecting");
          notificationRetryTimeout = setTimeout(subscribe, delay);
        } else {
          connectionStatus$.next("error");
          lastError$.next(
            error instanceof Error
              ? error
              : new Error("Notification subscription failed"),
          );
        }
      },
      complete: () => {
        // Reconnect if subscription completes unexpectedly
        if (wallet$.value && retryCount < maxRetries) {
          const delay = baseDelay * Math.pow(2, retryCount);
          retryCount++;
          notificationRetryTimeout = setTimeout(subscribe, delay);
        }
      },
    });
  }

  subscribe();
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Creates a new wallet connection from a NWC URI.
 * Used when user connects a new wallet.
 */
/**
 * The relays the live wallet connection uses, for the blocked-relay watcher.
 *
 * `WalletConnect` does not expose its relays on the instance, so they are
 * recorded here when a connection is restored.
 */
let activeWalletRelays: string[] = [];

/**
 * Reports a wallet whose every relay is blocked as a connection error.
 *
 * A wallet relay is infrastructure the user configured deliberately, not spam
 * they stumbled into — but the block is still honoured, because "never connect"
 * would mean nothing otherwise. What must not happen is honouring it silently:
 * the pool drops the relay, every NWC request goes to a zero-relay group, and
 * the wallet stops answering while still reporting "connected".
 *
 * Checked reactively rather than once at restore. `restoreWallet` runs on mount
 * (`useWallet`), which is before the kind-10006 event has arrived over the
 * network, so a one-shot check almost always sees an empty set — and the prune
 * that follows would then kill the socket behind a wallet claiming to be
 * connected.
 */
function failIfWalletRelaysBlocked(relays: string[]): boolean {
  if (relays.length === 0) return false;
  if (!relays.every((url) => isRelayBlocked(url))) return false;

  lastError$.next(
    new Error(
      `Every wallet relay is on your blocked relays list (kind 10006): ${relays.join(", ")}`,
    ),
  );
  connectionStatus$.next("error");
  return true;
}

// Re-checked whenever the list changes, including the arrival that follows
// startup. Only ever downgrades a live wallet to "error"; it never claims a
// wallet is healthy.
blocked$.subscribe(() => {
  if (wallet$.value === null) return;
  failIfWalletRelaysBlocked(activeWalletRelays);
});

export function createWalletFromURI(connectionString: string): WalletConnect {
  connectionStatus$.next("connecting");
  lastError$.next(null);

  const wallet = WalletConnect.fromConnectURI(connectionString);
  wallet$.next(wallet);

  // Recorded here too, not only in `restoreWallet`. `WalletConnect` does not
  // expose its relays on the instance, and leaving this stale meant two
  // failures: a newly connected wallet whose only relay is blocked reported
  // nothing (the empty-list early return below swallowed it), and blocking the
  // PREVIOUS wallet's relay reported the new, working wallet as broken.
  try {
    activeWalletRelays = parseWalletConnectURI(connectionString).relays;
  } catch {
    // An unparseable URI is the dialog's problem, not ours; fromConnectURI
    // above would already have thrown for anything truly malformed.
    activeWalletRelays = [];
  }

  supportSubscription?.unsubscribe();
  supportSubscription = wallet.support$.subscribe();

  if (failIfWalletRelaysBlocked(activeWalletRelays)) return wallet;

  subscribeToNotifications(wallet);
  refreshBalance(); // Fetch initial balance

  return wallet;
}

/**
 * Restores a wallet from saved connection data.
 * Validates the connection before marking as connected.
 */
export async function restoreWallet(
  connection: NWCConnection,
): Promise<WalletConnect> {
  connectionStatus$.next("connecting");
  lastError$.next(null);

  const wallet = new WalletConnect({
    service: connection.service,
    relays: connection.relays,
    secret: hexToBytes(connection.secret),
  });

  wallet$.next(wallet);
  activeWalletRelays = connection.relays;

  supportSubscription?.unsubscribe();
  supportSubscription = wallet.support$.subscribe();

  // Show cached balance immediately while validating
  if (connection.balance !== undefined) {
    balance$.next(connection.balance);
  }

  // After the teardown and the cached-balance display above, so reporting a
  // blocked relay cannot skip either. Returning here avoids sitting in
  // "connecting" for the 10s validation timeout and then reporting a
  // meaningless "Connection timeout".
  if (failIfWalletRelaysBlocked(connection.relays)) return wallet;

  // Validate connection by waiting for support info
  try {
    await firstValueFrom(
      wallet.support$.pipe(
        timeout({
          first: 10000,
          with: () => {
            throw new Error("Connection timeout");
          },
        }),
      ),
    );
    connectionStatus$.next("connected");
  } catch (error) {
    console.error("[NWC] Validation failed:", error);
    connectionStatus$.next("error");
    lastError$.next(
      error instanceof Error ? error : new Error("Connection failed"),
    );
    // Continue anyway - notifications will retry
  }

  subscribeToNotifications(wallet);
  refreshBalance();

  return wallet;
}

/**
 * Disconnects and clears the wallet.
 */
export function clearWallet(): void {
  // Clean up subscriptions and pending retry
  supportSubscription?.unsubscribe();
  supportSubscription = null;
  notificationSubscription?.unsubscribe();
  notificationSubscription = null;
  if (notificationRetryTimeout) {
    clearTimeout(notificationRetryTimeout);
    notificationRetryTimeout = null;
  }

  activeWalletRelays = [];
  wallet$.next(null);
  balance$.next(undefined);
  connectionStatus$.next("disconnected");
  lastError$.next(null);
  resetTransactions();
}

/**
 * Refreshes the balance from the wallet.
 * Includes retry logic with exponential backoff for reliability.
 *
 * Note: If we're already connected and a balance fetch fails after retries,
 * we don't set error state. This prevents UI flapping - the notification
 * subscription is the primary health indicator. A transient balance fetch
 * failure shouldn't mark an otherwise working connection as errored.
 */
export async function refreshBalance(): Promise<number | undefined> {
  const wallet = wallet$.value;
  if (!wallet) return undefined;

  const maxRetries = 3;
  const baseDelay = 1000;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const result = await wallet.getBalance();
      balance$.next(result.balance);

      // Recover from error state on success
      if (connectionStatus$.value === "error") {
        connectionStatus$.next("connected");
        lastError$.next(null);
      }

      return result.balance;
    } catch (error) {
      console.error(
        `[NWC] Balance refresh failed (attempt ${attempt + 1}):`,
        error,
      );

      if (attempt < maxRetries - 1) {
        await new Promise((r) =>
          setTimeout(r, baseDelay * Math.pow(2, attempt)),
        );
      } else if (connectionStatus$.value !== "connected") {
        // Only set error state if not already connected (e.g., during initial validation)
        connectionStatus$.next("error");
        lastError$.next(
          error instanceof Error ? error : new Error("Failed to get balance"),
        );
      }
    }
  }

  return undefined;
}

/**
 * Attempts to reconnect after an error.
 */
export async function reconnect(): Promise<void> {
  const wallet = wallet$.value;
  if (!wallet) return;

  connectionStatus$.next("connecting");
  lastError$.next(null);

  subscribeToNotifications(wallet);
  await refreshBalance();
}

// ============================================================================
// Transaction loading (lazy, paginated)
// ============================================================================

const TRANSACTIONS_PAGE_SIZE = 20;

/**
 * Loads the initial batch of transactions.
 * Only loads if not already initialized (lazy loading).
 */
export async function loadTransactions(): Promise<void> {
  const wallet = wallet$.value;
  if (!wallet) return;

  const current = transactionsState$.value;

  // Skip if already loading or initialized
  if (current.loading || current.initialized) return;

  transactionsState$.next({
    ...current,
    loading: true,
    error: null,
  });

  try {
    const result = await wallet.listTransactions({
      limit: TRANSACTIONS_PAGE_SIZE,
    });

    transactionsState$.next({
      items: result.transactions,
      loading: false,
      loadingMore: false,
      hasMore: result.transactions.length >= TRANSACTIONS_PAGE_SIZE,
      error: null,
      initialized: true,
    });
  } catch (error) {
    console.error("[NWC] Failed to load transactions:", error);
    transactionsState$.next({
      ...transactionsState$.value,
      loading: false,
      error:
        error instanceof Error
          ? error
          : new Error("Failed to load transactions"),
      initialized: true,
    });
  }
}

/**
 * Loads more transactions (pagination).
 */
export async function loadMoreTransactions(): Promise<void> {
  const wallet = wallet$.value;
  if (!wallet) return;

  const current = transactionsState$.value;

  // Skip if already loading or no more to load
  if (current.loading || current.loadingMore || !current.hasMore) return;

  transactionsState$.next({
    ...current,
    loadingMore: true,
  });

  try {
    // Get the oldest transaction timestamp for pagination
    const oldestTx = current.items[current.items.length - 1];
    const until = oldestTx?.created_at;

    const result = await wallet.listTransactions({
      limit: TRANSACTIONS_PAGE_SIZE,
      until,
    });

    // Filter out any duplicates (in case of overlapping timestamps)
    const existingHashes = new Set(current.items.map((tx) => tx.payment_hash));
    const newTransactions = result.transactions.filter(
      (tx) => !existingHashes.has(tx.payment_hash),
    );

    transactionsState$.next({
      ...current,
      items: [...current.items, ...newTransactions],
      loadingMore: false,
      hasMore: result.transactions.length >= TRANSACTIONS_PAGE_SIZE,
    });
  } catch (error) {
    console.error("[NWC] Failed to load more transactions:", error);
    transactionsState$.next({
      ...current,
      loadingMore: false,
      error:
        error instanceof Error
          ? error
          : new Error("Failed to load more transactions"),
    });
  }
}

/**
 * What identifies a transaction across `list_transactions` answers. The
 * payment hash where there is one; an on-chain or hashless record falls back
 * to its invoice, then to what little else is stable about it.
 */
function transactionKey(tx: Transaction): string {
  return (
    tx.payment_hash || tx.invoice || `${tx.type}:${tx.created_at}:${tx.amount}`
  );
}

/**
 * Refreshes the transaction list from the wallet's newest page.
 * Called on wallet notifications and after a payment made from here.
 *
 * Asks for the newest page rather than "everything created after the newest
 * transaction we hold": a wallet may stamp a payment's `created_at` with a
 * time at or before that one (the same second, or the invoice's own
 * timestamp), and such a payment falls outside a `from` window for good.
 * Merging by key also lets a record we already hold pick up its settled state.
 */
export async function refreshTransactions(): Promise<void> {
  const wallet = wallet$.value;
  if (!wallet) return;

  // Only refresh if already initialized
  if (!transactionsState$.value.initialized) return;

  try {
    const result = await wallet.listTransactions({
      limit: TRANSACTIONS_PAGE_SIZE,
    });

    // Read the state now, not before the round trip: a page load or another
    // refresh may have landed meanwhile, and the wallet may be gone.
    const current = transactionsState$.value;
    if (wallet$.value !== wallet || !current.initialized) return;

    const fresh = new Map(
      result.transactions.map((tx) => [transactionKey(tx), tx]),
    );
    const held = new Set(current.items.map(transactionKey));
    const added = result.transactions.filter(
      (tx) => !held.has(transactionKey(tx)),
    );
    const items = [
      ...added,
      ...current.items.map((tx) => fresh.get(transactionKey(tx)) ?? tx),
    ];
    // list_transactions is newest-first by creation time; keep it that way
    // when an added record is not the newest (Array#sort is stable).
    items.sort((a, b) => b.created_at - a.created_at);

    transactionsState$.next({ ...current, items });
  } catch (error) {
    console.error("[NWC] Failed to refresh transactions:", error);
  }
}

/**
 * When to look for a payment in the wallet's history after it succeeded:
 * at once, then twice more. Bounded — a wallet that never lists the payment
 * costs three requests, not a polling loop.
 */
const PAYMENT_SYNC_DELAYS_MS = [0, 1000, 3000];

/** The payment hash a preimage settles, or undefined if it is not one. */
function paymentHashOfPreimage(preimage?: string): string | undefined {
  if (!preimage || !/^[0-9a-f]{64}$/i.test(preimage)) return undefined;
  return bytesToHex(sha256(hexToBytes(preimage)));
}

/**
 * Brings the transaction list up to date after a payment made from here.
 *
 * The list otherwise only refreshes on a wallet notification, and
 * notifications are an optional NWC extension: a wallet that sends no
 * `payment_sent` left the new payment out of the list until a reload. Nor is a
 * single refetch enough — a wallet may answer `pay_invoice` before the payment
 * is in its history — so this retries a bounded number of times, stopping as
 * soon as the payment is listed.
 *
 * @param preimage - From the `pay_invoice` / `pay_keysend` result; names the
 *   payment to look for. Without a usable one, any newly listed transaction
 *   counts.
 */
export async function syncTransactionsAfterPayment(
  preimage?: string,
): Promise<void> {
  const wallet = wallet$.value;
  if (!wallet) return;

  const paymentHash = paymentHashOfPreimage(preimage);
  const before = new Set(transactionsState$.value.items.map(transactionKey));
  const isListed = () =>
    transactionsState$.value.items.some((tx) =>
      paymentHash
        ? tx.payment_hash?.toLowerCase() === paymentHash
        : !before.has(transactionKey(tx)),
    );

  for (const delay of PAYMENT_SYNC_DELAYS_MS) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    // Nothing to sync into if the list was never opened or the wallet changed
    if (wallet$.value !== wallet || !transactionsState$.value.initialized) {
      return;
    }
    await refreshTransactions();
    if (isListed()) return;
  }
}

/**
 * Resets transaction state (called on wallet clear).
 */
function resetTransactions(): void {
  transactionsState$.next(INITIAL_TRANSACTIONS_STATE);
}

/**
 * Force reload transactions (used for retry after error).
 */
export async function retryLoadTransactions(): Promise<void> {
  resetTransactions();
  await loadTransactions();
}
