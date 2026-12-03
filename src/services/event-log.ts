/**
 * Event Log Service
 *
 * Provides an ephemeral log of relay operations for introspection:
 * - PUBLISH events with per-relay status and timing
 * - CONNECT/DISCONNECT events
 * - ERROR events for connection failures
 * - AUTH events
 * - NOTICE events
 * - REQ/CLOSE events: every subscription opened on a relay and how it ended
 *
 * Uses RxJS for reactive updates and maintains a circular buffer
 * of recent events (configurable max size).
 */

import { BehaviorSubject, Subject, Subscription } from "rxjs";
import { startWith, pairwise, filter } from "rxjs/operators";
import type { Filter, NostrEvent } from "nostr-tools";
import publishService, {
  type PublishEvent,
  type RelayStatusUpdate,
} from "./publish-service";
import pool from "./relay-pool";
import relayAuthManager from "./relay-auth";
import type { Relay } from "applesauce-relay";

// ============================================================================
// Types
// ============================================================================

/** Types of events tracked in the log */
export type EventLogType =
  | "PUBLISH"
  | "CONNECT"
  | "DISCONNECT"
  | "ERROR"
  | "AUTH"
  | "NOTICE"
  | "REQ"
  | "CLOSE";

/** Per-relay status with timing */
export interface RelayStatusEntry {
  status: string;
  error?: string;
  /** Timestamp of the last status transition */
  updatedAt: number;
}

/** Base interface for all log entries */
interface BaseLogEntry {
  /** Unique ID for this log entry */
  id: string;
  /** Type of event */
  type: EventLogType;
  /** Timestamp when event occurred */
  timestamp: number;
  /** Relay URL (if applicable) */
  relay?: string;
}

/** Publish event log entry */
export interface PublishLogEntry extends BaseLogEntry {
  type: "PUBLISH";
  /** The Nostr event being published */
  event: NostrEvent;
  /** Target relays */
  relays: string[];
  /** Per-relay status with timing */
  relayStatus: Map<string, RelayStatusEntry>;
  /** Overall status: pending, partial, success, failed */
  status: "pending" | "partial" | "success" | "failed";
  /** Publish ID from PublishService */
  publishId: string;
}

/** Connection event log entry */
export interface ConnectLogEntry extends BaseLogEntry {
  type: "CONNECT" | "DISCONNECT";
  relay: string;
}

/** Connection error log entry */
export interface ErrorLogEntry extends BaseLogEntry {
  type: "ERROR";
  relay: string;
  /** Error message */
  message: string;
}

/** Auth event log entry */
export interface AuthLogEntry extends BaseLogEntry {
  type: "AUTH";
  relay: string;
  /** Auth status: challenge, success, failed, rejected */
  status: "challenge" | "success" | "failed" | "rejected";
  /** Challenge string (for challenge events) */
  challenge?: string;
}

/** Notice event log entry */
export interface NoticeLogEntry extends BaseLogEntry {
  type: "NOTICE";
  relay: string;
  /** Notice message from relay */
  message: string;
}

/** A REQ sent to a relay */
export interface ReqLogEntry extends BaseLogEntry {
  type: "REQ";
  relay: string;
  /** Subscription id the REQ was sent under */
  subId: string;
  filters: Filter[];
}

/**
 * How a subscription ended:
 * - `client`: we sent CLOSE (unsubscribed, or a one-shot request finished)
 * - `relay`: the relay sent CLOSED
 * - `disconnect`: the socket went away with the subscription still open
 */
export type ReqCloseCause = "client" | "relay" | "disconnect";

/** The end of a subscription */
export interface CloseLogEntry extends BaseLogEntry {
  type: "CLOSE";
  relay: string;
  subId: string;
  filters: Filter[];
  by: ReqCloseCause;
  /** The relay's CLOSED message, e.g. `auth-required: …` */
  reason?: string;
  /** When the REQ this closes was sent, if the log saw it */
  openedAt?: number;
}

/** Union type for all log entries */
export type LogEntry =
  | PublishLogEntry
  | ConnectLogEntry
  | ErrorLogEntry
  | AuthLogEntry
  | NoticeLogEntry
  | ReqLogEntry
  | CloseLogEntry;

/** Helper type for creating new entries (id/timestamp auto-generated) */
type NewEntry<T extends LogEntry> = Omit<T, "id" | "timestamp"> & {
  id?: string;
  timestamp?: number;
};

type AddEntryInput =
  | NewEntry<PublishLogEntry>
  | NewEntry<ConnectLogEntry>
  | NewEntry<ErrorLogEntry>
  | NewEntry<AuthLogEntry>
  | NewEntry<NoticeLogEntry>
  | NewEntry<ReqLogEntry>
  | NewEntry<CloseLogEntry>;

// ============================================================================
// EventLogService Class
// ============================================================================

/** Interval for polling new relays (ms) */
const RELAY_POLL_INTERVAL = 5000;

/**
 * REQ/CLOSE entries get their own, smaller budget inside the log. They are by
 * far the most frequent thing a relay connection does — one feed opens dozens
 * — and sharing the whole buffer would push every publish, auth and error
 * entry out within seconds of opening a window.
 */
const MAX_REQ_ENTRIES = 300;

function isReqEntry(entry: LogEntry): entry is ReqLogEntry | CloseLogEntry {
  return entry.type === "REQ" || entry.type === "CLOSE";
}

class EventLogService {
  /** Maximum number of entries to keep in the log */
  private maxEntries: number;

  /** Circular buffer of log entries */
  private entries: LogEntry[] = [];

  /** BehaviorSubject for reactive updates */
  private entriesSubject = new BehaviorSubject<LogEntry[]>([]);

  /** Subject for new entry notifications */
  private newEntrySubject = new Subject<LogEntry>();

  /** Active subscriptions */
  private subscriptions: Subscription[] = [];

  /** Relay subscriptions for connection/auth/notice tracking */
  private relaySubscriptions = new Map<string, Subscription>();

  /** Counter for generating unique IDs */
  private idCounter = 0;

  /** Map of publish IDs to log entry IDs */
  private publishIdToEntryId = new Map<string, string>();

  /** Track last seen notice per relay to prevent duplicates */
  private lastNoticePerRelay = new Map<string, string>();

  /**
   * `relay|subId` → the subscriptions still open. `live` is whether the socket
   * has been up at any point since the REQ was issued: applesauce queues a REQ
   * for a relay that is still connecting, and abandoning one of those is not
   * a connection being lost.
   */
  private openReqs = new Map<
    string,
    { relay: string; openedAt: number; live: boolean }
  >();

  /** `relay|subId` → CLOSED reason that arrived before the close was logged */
  private closedReasons = new Map<string, string>();

  /** `relay|subId` → id of the CLOSE entry, to attach a late CLOSED reason */
  private closeEntryIds = new Map<string, string>();

  /** How many REQ/CLOSE entries are in `entries` right now */
  private reqEntryCount = 0;

  /** Polling interval for new relays */
  private pollingIntervalId?: NodeJS.Timeout;

  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
  }

  // --------------------------------------------------------------------------
  // Public Observables
  // --------------------------------------------------------------------------

  /** Observable of all log entries (emits current state on subscribe) */
  readonly entries$ = this.entriesSubject.asObservable();

  /** Observable of new entries as they arrive */
  readonly newEntry$ = this.newEntrySubject.asObservable();

  // --------------------------------------------------------------------------
  // Initialization
  // --------------------------------------------------------------------------

  /**
   * Initialize the event log service
   * Subscribes to PublishService and relay pool events
   */
  initialize(): void {
    // Subscribe to publish events
    this.subscriptions.push(
      publishService.publish$.subscribe((event) =>
        this.handlePublishEvent(event),
      ),
    );

    // Subscribe to per-relay status updates
    this.subscriptions.push(
      publishService.status$.subscribe((update) =>
        this.handleStatusUpdate(update),
      ),
    );

    // Monitor existing relays
    pool.relays.forEach((relay) => this.monitorRelay(relay));

    // ...and each new one the moment it is created. The poll below is too
    // slow for REQs: a relay's first subscription is opened in the same tick
    // the relay is, and would be logged up to five seconds late.
    this.subscriptions.push(
      pool.add$.subscribe((relay) => this.monitorRelay(relay)),
    );

    // ...and stop watching one the pool has dropped. A relay removed from the
    // pool (blocked, pruned) and later used again is a NEW Relay object at the
    // same URL; while the old one's subscriptions were still registered under
    // that URL, `monitorRelay` took the new one for already-monitored and
    // nothing it did was ever logged.
    this.subscriptions.push(
      pool.remove$.subscribe((relay) => {
        this.relaySubscriptions.get(relay.url)?.unsubscribe();
        this.relaySubscriptions.delete(relay.url);
      }),
    );

    // Poll for new relays (infrequent — new relays don't appear often)
    this.pollingIntervalId = setInterval(() => {
      pool.relays.forEach((relay) => {
        if (!this.relaySubscriptions.has(relay.url)) {
          this.monitorRelay(relay);
        }
      });
    }, RELAY_POLL_INTERVAL);

    // Monitor auth state transitions via centralized manager
    this.subscriptions.push(
      relayAuthManager.states$
        .pipe(pairwise())
        .subscribe(([prevMap, currMap]) => {
          for (const [url, currState] of currMap) {
            const prevState = prevMap.get(url);
            const prevStatus = prevState?.status ?? "none";

            if (currState.status === prevStatus) continue;

            if (currState.status === "authenticated") {
              this.addEntry({ type: "AUTH", relay: url, status: "success" });
            } else if (currState.status === "failed") {
              this.addEntry({ type: "AUTH", relay: url, status: "failed" });
            } else if (currState.status === "rejected") {
              this.addEntry({ type: "AUTH", relay: url, status: "rejected" });
            } else if (
              currState.status === "challenge_received" &&
              currState.challenge
            ) {
              this.addEntry({
                type: "AUTH",
                relay: url,
                status: "challenge",
                challenge: currState.challenge,
              });
            }
          }
        }),
    );
  }

  /**
   * Clean up subscriptions
   */
  destroy(): void {
    this.subscriptions.forEach((sub) => sub.unsubscribe());
    this.subscriptions = [];

    this.relaySubscriptions.forEach((sub) => sub.unsubscribe());
    this.relaySubscriptions.clear();

    if (this.pollingIntervalId) {
      clearInterval(this.pollingIntervalId);
      this.pollingIntervalId = undefined;
    }
  }

  // --------------------------------------------------------------------------
  // Relay Monitoring
  // --------------------------------------------------------------------------

  /**
   * Monitor a relay for connection, error, auth, and notice events
   */
  private monitorRelay(relay: Relay): void {
    const url = relay.url;

    if (this.relaySubscriptions.has(url)) return;

    const subscription = new Subscription();

    // Track connection state changes
    subscription.add(
      relay.connected$
        .pipe(
          startWith(relay.connected),
          pairwise(),
          filter(([prev, curr]) => prev !== curr),
        )
        .subscribe(([, connected]) => {
          if (connected) {
            for (const open of this.openReqs.values()) {
              if (open.relay === url) open.live = true;
            }
          }
          this.addEntry({
            type: connected ? "CONNECT" : "DISCONNECT",
            relay: url,
          });
        }),
    );

    // Track connection errors
    subscription.add(
      relay.error$
        .pipe(filter((error): error is Error => error !== null))
        .subscribe((error) => {
          this.addEntry({
            type: "ERROR",
            relay: url,
            message: error.message || "Unknown connection error",
          });
        }),
    );

    // Track notices — deduplicate per relay
    subscription.add(
      relay.notice$.subscribe((notice) => {
        if (
          typeof notice === "string" &&
          notice &&
          notice !== this.lastNoticePerRelay.get(url)
        ) {
          this.lastNoticePerRelay.set(url, notice);
          this.addEntry({
            type: "NOTICE",
            relay: url,
            message: notice,
          });
        }
      }),
    );

    // Track subscriptions. applesauce keeps `reqs$` as {subId: filters} for
    // every REQ currently open on the relay, updated as the REQ frame is sent
    // and again when the subscription ends — so the difference between two
    // values is exactly the REQs opened and closed in between. Its own
    // keep-alive ping REQ is not in there, which keeps it out of the log.
    subscription.add(
      relay.reqs$
        .pipe(startWith({} as Record<string, Filter[]>), pairwise())
        .subscribe(([prev, curr]) => {
          for (const [subId, filters] of Object.entries(curr)) {
            // A new array under a known id is the same subscription being
            // re-sent (changed filters, or a resubscribe) — a REQ frame too.
            if (prev[subId] === filters) continue;
            const openedAt = Date.now();
            this.openReqs.set(`${url}|${subId}`, {
              relay: url,
              openedAt,
              live: relay.connected,
            });
            this.addEntry({
              type: "REQ",
              relay: url,
              subId,
              filters,
              timestamp: openedAt,
            });
          }

          for (const [subId, filters] of Object.entries(prev)) {
            if (subId in curr) continue;
            this.logClose(relay, subId, filters);
          }
        }),
    );

    // The relay's side of a close. `reqs$` says a subscription ended, not
    // why; a CLOSED frame carries the reason (`auth-required: …`).
    subscription.add(
      relay.message$.subscribe((message) => {
        if (!Array.isArray(message) || message[0] !== "CLOSED") return;
        const subId = message[1];
        if (typeof subId !== "string") return;
        this.handleClosed(
          url,
          subId,
          typeof message[2] === "string" ? message[2] : "",
        );
      }),
    );

    this.relaySubscriptions.set(url, subscription);
  }

  /** Log the end of a subscription that just left `relay.reqs$`. */
  private logClose(relay: Relay, subId: string, filters: Filter[]): void {
    const key = `${relay.url}|${subId}`;
    const reason = this.closedReasons.get(key);
    this.closedReasons.delete(key);

    const open = this.openReqs.get(key);
    this.openReqs.delete(key);

    const by: ReqCloseCause =
      reason !== undefined
        ? "relay"
        : open?.live && !relay.connected
          ? "disconnect"
          : "client";

    const id = this.generateId();
    this.closeEntryIds.set(key, id);
    this.addEntry({
      id,
      type: "CLOSE",
      relay: relay.url,
      subId,
      filters,
      by,
      reason: reason || undefined,
      openedAt: open?.openedAt,
    });
  }

  /**
   * A CLOSED frame arrived. It and the `reqs$` update it causes come through
   * two independent listeners on the socket, so either can be first: if the
   * close is already logged, correct that entry; otherwise leave the reason
   * for `logClose` to pick up.
   */
  private handleClosed(url: string, subId: string, reason: string): void {
    const key = `${url}|${subId}`;

    if (this.openReqs.has(key)) {
      this.closedReasons.set(key, reason);
      return;
    }

    const entryId = this.closeEntryIds.get(key);
    const index = entryId
      ? this.entries.findIndex((e) => e.id === entryId && e.type === "CLOSE")
      : -1;
    if (index === -1) return;

    this.entries[index] = {
      ...(this.entries[index] as CloseLogEntry),
      by: "relay",
      reason: reason || undefined,
    };
    this.entriesSubject.next([...this.entries]);
  }

  // --------------------------------------------------------------------------
  // Publish Event Handling
  // --------------------------------------------------------------------------

  /**
   * Handle a publish event from PublishService
   */
  private handlePublishEvent(event: PublishEvent): void {
    // Check if we already have an entry for this publish (avoid duplicates)
    const existingEntryId = this.publishIdToEntryId.get(event.id);
    if (existingEntryId) {
      // Update existing entry immutably
      const entryIndex = this.entries.findIndex(
        (e) => e.id === existingEntryId && e.type === "PUBLISH",
      );
      if (entryIndex !== -1) {
        const entry = this.entries[entryIndex] as PublishLogEntry;
        const newRelayStatus = new Map<string, RelayStatusEntry>();
        // Preserve timing from existing entries, add timing for new ones
        for (const [relay, status] of event.results) {
          const existing = entry.relayStatus.get(relay);
          newRelayStatus.set(relay, {
            ...status,
            updatedAt: existing?.updatedAt ?? Date.now(),
          });
        }
        this.entries[entryIndex] = {
          ...entry,
          relayStatus: newRelayStatus,
          status: this.calculatePublishStatus(newRelayStatus),
        };
        this.entriesSubject.next([...this.entries]);
      }
      return;
    }

    const entryId = this.generateId();
    const now = Date.now();

    // Create initial publish entry with timing
    const relayStatus = new Map<string, RelayStatusEntry>();
    for (const [relay, status] of event.results) {
      relayStatus.set(relay, { ...status, updatedAt: now });
    }

    const entry: PublishLogEntry = {
      id: entryId,
      type: "PUBLISH",
      timestamp: event.startedAt,
      event: event.event,
      relays: event.relays,
      relayStatus,
      status: this.calculatePublishStatus(relayStatus),
      publishId: event.id,
    };

    // Map publish ID to entry ID for status updates
    this.publishIdToEntryId.set(event.id, entryId);

    this.addEntry(entry);
  }

  /**
   * Handle a per-relay status update from PublishService
   */
  private handleStatusUpdate(update: RelayStatusUpdate): void {
    const entryId = this.publishIdToEntryId.get(update.publishId);
    if (!entryId) return;

    // Find the publish entry
    const entryIndex = this.entries.findIndex(
      (e) => e.id === entryId && e.type === "PUBLISH",
    );
    if (entryIndex === -1) return;

    const entry = this.entries[entryIndex] as PublishLogEntry;

    // Update immutably with timing
    const newRelayStatus = new Map(entry.relayStatus);
    newRelayStatus.set(update.relay, {
      status: update.status,
      error: update.error,
      updatedAt: update.timestamp,
    });

    const newStatus = this.calculatePublishStatus(newRelayStatus);

    this.entries[entryIndex] = {
      ...entry,
      relayStatus: newRelayStatus,
      status: newStatus,
    };

    // Notify subscribers
    this.entriesSubject.next([...this.entries]);
  }

  /**
   * Calculate overall publish status from relay results
   */
  private calculatePublishStatus(
    results: Map<string, RelayStatusEntry>,
  ): "pending" | "partial" | "success" | "failed" {
    const statuses = Array.from(results.values()).map((r) => r.status);

    if (statuses.every((s) => s === "pending" || s === "publishing")) {
      return "pending";
    }

    const successCount = statuses.filter((s) => s === "success").length;
    const errorCount = statuses.filter((s) => s === "error").length;

    if (successCount === statuses.length) {
      return "success";
    } else if (errorCount === statuses.length) {
      return "failed";
    } else if (successCount > 0) {
      return "partial";
    }

    return "pending";
  }

  // --------------------------------------------------------------------------
  // Entry Management
  // --------------------------------------------------------------------------

  /**
   * Generate a unique ID for a log entry
   */
  private generateId(): string {
    return `log_${Date.now()}_${++this.idCounter}`;
  }

  /**
   * Add an entry to the log
   * Accepts partial entries without id/timestamp (they will be generated)
   */
  private addEntry(entry: AddEntryInput): void {
    const fullEntry = {
      id: entry.id || this.generateId(),
      timestamp: entry.timestamp || Date.now(),
      ...entry,
    } as LogEntry;

    // Add to front (most recent first)
    this.entries.unshift(fullEntry);

    // REQ/CLOSE entries displace only each other — see MAX_REQ_ENTRIES.
    if (isReqEntry(fullEntry)) {
      this.reqEntryCount++;
      if (this.reqEntryCount > MAX_REQ_ENTRIES) {
        // Newest first, so the oldest is the last one from the end.
        let oldest = this.entries.length - 1;
        while (oldest > 0 && !isReqEntry(this.entries[oldest])) oldest--;
        this.forget(this.entries.splice(oldest, 1));
      }
    }

    // Trim to max size
    if (this.entries.length > this.maxEntries) {
      this.forget(this.entries.splice(this.maxEntries));
    }

    // Notify subscribers
    this.entriesSubject.next([...this.entries]);
    this.newEntrySubject.next(fullEntry);
  }

  /** Drop the bookkeeping that pointed at entries leaving the log. */
  private forget(removed: LogEntry[]): void {
    for (const e of removed) {
      if (e.type === "PUBLISH") {
        this.publishIdToEntryId.delete(e.publishId);
      } else if (isReqEntry(e)) {
        this.reqEntryCount--;
        if (e.type === "CLOSE") {
          const key = `${e.relay}|${e.subId}`;
          if (this.closeEntryIds.get(key) === e.id) {
            this.closeEntryIds.delete(key);
          }
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Public Methods
  // --------------------------------------------------------------------------

  /**
   * Get all log entries
   */
  getEntries(): LogEntry[] {
    return [...this.entries];
  }

  /**
   * Clear all entries
   */
  clear(): void {
    this.entries = [];
    this.publishIdToEntryId.clear();
    this.lastNoticePerRelay.clear();
    this.reqEntryCount = 0;
    this.closeEntryIds.clear();
    this.closedReasons.clear();
    // `openReqs` is kept: those subscriptions are still open, and their
    // eventual CLOSE should still know how long they ran.
    this.entriesSubject.next([]);
  }

  /**
   * Retry failed relays for a publish entry
   */
  async retryFailedRelays(entryId: string): Promise<void> {
    const entry = this.entries.find(
      (e) => e.id === entryId && e.type === "PUBLISH",
    ) as PublishLogEntry | undefined;

    if (!entry) return;

    const failedRelays = Array.from(entry.relayStatus.entries())
      .filter(([, status]) => status.status === "error")
      .map(([relay]) => relay);

    if (failedRelays.length === 0) return;

    // Retry via PublishService
    await publishService.retryRelays(
      entry.event,
      failedRelays,
      entry.publishId,
    );
  }

  /**
   * Retry a single relay for a publish entry
   */
  async retryRelay(entryId: string, relay: string): Promise<void> {
    const entry = this.entries.find(
      (e) => e.id === entryId && e.type === "PUBLISH",
    ) as PublishLogEntry | undefined;

    if (!entry) return;

    const status = entry.relayStatus.get(relay);
    if (!status || status.status !== "error") return;

    await publishService.retryRelays(entry.event, [relay], entry.publishId);
  }
}

// ============================================================================
// Singleton Export
// ============================================================================

const eventLog = new EventLogService();

// Initialize on module load
eventLog.initialize();

export default eventLog;
