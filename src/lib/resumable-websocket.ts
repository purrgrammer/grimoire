/**
 * A WebSocket whose owner can declare it dead.
 *
 * Two things the platform socket cannot do, both needed for a subscription to
 * survive a sleeping laptop or a restarting relay:
 *
 * 1. **Abort.** A half-open connection — peer gone, no close frame — still
 *    reports OPEN. Calling `close()` on it starts a closing handshake with a
 *    peer that will never answer, and `onclose` only fires once the browser
 *    gives up waiting (up to a minute in Chrome). `abort()` reports the close
 *    at once and stops listening to the underlying socket.
 *
 * 2. **Treat a relay hanging up as a dropped connection.** rxjs's
 *    `WebSocketSubject` maps a clean close frame to `complete()`, and
 *    applesauce's `req()` takes that as "the subscription ended": every live
 *    REQ on the socket finishes silently and nothing reconnects. A relay that
 *    restarts politely (1001, 1012) therefore killed live windows for good,
 *    while one that crashed (1006) was retried. A close we did not ask for is
 *    reported as unclean so both take the retry path. A close we DID ask for —
 *    the idle keep-alive expiring — stays clean, so it starts no reconnect
 *    timer and records no liveness failure.
 *
 * Only the `on*` handler surface is implemented, which is all
 * `WebSocketSubject` uses.
 */

type Listener<E> = ((event: E) => void) | null;

export interface ResumableSockets {
  /** Pass as `RelayOptions.WebSocket`. */
  WebSocket: new (url: string, protocols?: string | string[]) => unknown;
  /**
   * Report every socket open to `url` as closed, uncleanly, right now.
   * Returns whether there was one.
   */
  abort: (url: string, reason: string) => boolean;
}

/**
 * Build a socket class plus the handle to abort its instances by URL.
 *
 * The registry is per call rather than module-wide so two pools never abort
 * each other's sockets to the same relay.
 */
export function createResumableSockets(): ResumableSockets {
  const open = new Map<string, Set<ResumableWebSocket>>();

  class ResumableWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    onopen: Listener<Event> = null;
    onmessage: Listener<MessageEvent> = null;
    onerror: Listener<Event> = null;
    onclose: Listener<CloseEvent> = null;

    readonly url: string;
    private readonly inner: WebSocket;
    /** We called `close()`; the close frame that follows is ours. */
    private closedLocally = false;
    /** `onclose` has been delivered; nothing more may reach the owner. */
    private finished = false;

    constructor(url: string, protocols?: string | string[]) {
      this.url = url;
      // Resolved per connection, not at module load: tests install a
      // polyfill, and a napplet or extension may replace the global.
      const Native = globalThis.WebSocket;
      this.inner =
        protocols === undefined ? new Native(url) : new Native(url, protocols);

      let set = open.get(url);
      if (!set) open.set(url, (set = new Set()));
      set.add(this);

      this.inner.onopen = (event) => {
        if (!this.finished) this.onopen?.(event);
      };
      this.inner.onmessage = (event) => {
        if (!this.finished) this.onmessage?.(event);
      };
      this.inner.onerror = (event) => {
        if (!this.finished) this.onerror?.(event);
      };
      this.inner.onclose = (event) => {
        if (this.closedLocally || !event.wasClean) this.finish(event);
        else this.finish(unclean(event.code, event.reason));
      };
    }

    get readyState(): number {
      return this.finished ? ResumableWebSocket.CLOSED : this.inner.readyState;
    }

    get binaryType(): BinaryType {
      return this.inner.binaryType;
    }

    set binaryType(value: BinaryType) {
      this.inner.binaryType = value;
    }

    send(data: Parameters<WebSocket["send"]>[0]): void {
      this.inner.send(data);
    }

    close(code?: number, reason?: string): void {
      this.closedLocally = true;
      this.inner.close(code, reason);
    }

    abort(reason: string): void {
      if (this.finished) return;
      // 1006 is what the platform reports for a connection lost without a
      // close frame, which is the claim being made.
      this.finish(unclean(1006, reason));
      try {
        this.inner.close();
      } catch {
        /* a socket already past closing has nothing left to close */
      }
    }

    private finish(event: CloseEvent): void {
      if (this.finished) return;
      this.finished = true;
      const set = open.get(this.url);
      set?.delete(this);
      if (set?.size === 0) open.delete(this.url);
      this.onclose?.(event);
    }
  }

  return {
    WebSocket: ResumableWebSocket,
    abort: (url, reason) => {
      const set = open.get(url);
      if (!set || set.size === 0) return false;
      for (const socket of [...set]) socket.abort(reason);
      return true;
    },
  };
}

/** The fields of a `CloseEvent` that rxjs and applesauce read. */
function unclean(code: number, reason: string): CloseEvent {
  return { type: "close", code, reason, wasClean: false } as CloseEvent;
}
