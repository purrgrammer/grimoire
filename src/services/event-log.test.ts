/**
 * #258: the event log showed connections, auth, notices and publishes, but not
 * the thing a relay connection mostly does — open and close subscriptions.
 *
 * Driven against the mock relay rather than a stubbed `reqs$`, because what is
 * being pinned down is what applesauce actually reports for each way a
 * subscription can end.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { EventStore } from "applesauce-core";
import type { Subscription } from "rxjs";
import pool from "./relay-pool";
import eventLog, {
  type CloseLogEntry,
  type LogEntry,
  type ReqLogEntry,
} from "./event-log";
import { fakeEvent, startMockRelay, type MockRelay } from "@/test/mock-relay";

const relays: MockRelay[] = [];
const subs: Subscription[] = [];

async function relay(...args: Parameters<typeof startMockRelay>) {
  const r = await startMockRelay(...args);
  relays.push(r);
  return r;
}

/** Entries for one mock relay; the log normalizes URLs, so match on the port. */
function entriesFor(r: MockRelay): LogEntry[] {
  const port = new URL(r.url).port;
  return eventLog
    .getEntries()
    .filter((e) => e.relay !== undefined && new URL(e.relay).port === port);
}

function reqs(r: MockRelay) {
  return entriesFor(r).filter((e): e is ReqLogEntry => e.type === "REQ");
}

function closes(r: MockRelay) {
  return entriesFor(r).filter((e): e is CloseLogEntry => e.type === "CLOSE");
}

beforeEach(() => eventLog.clear());

// The singleton pool outlives each test. A mock relay left in it after its
// server stops is a failed relay in reconnect backoff, and a later mock relay
// given the same port by the OS inherits that backoff — so drop them all.
afterEach(async () => {
  for (const s of subs.splice(0)) s.unsubscribe();
  pool.close();
  await Promise.all(relays.splice(0).map((r) => r.close()));
});

describe("event log REQ/CLOSE entries", () => {
  it("logs a REQ with its filters when a subscription opens", async () => {
    const r = await relay({ kind: "normal", events: [fakeEvent()] });
    const filter = { kinds: [1], limit: 5 };

    subs.push(
      pool
        .subscription([r.url], [filter], { eventStore: new EventStore() })
        .subscribe(),
    );

    await vi.waitFor(() => expect(reqs(r)).toHaveLength(1));
    const [entry] = reqs(r);
    expect(entry.filters).toEqual([filter]);
    expect(entry.subId).toEqual(expect.any(String));
    // Still open: nothing has closed it.
    expect(closes(r)).toHaveLength(0);
  });

  it("logs a client CLOSE, tied to its REQ, on unsubscribe", async () => {
    const r = await relay({ kind: "normal" });
    const sub = pool
      .subscription([r.url], [{ kinds: [1] }], { eventStore: new EventStore() })
      .subscribe();

    await vi.waitFor(() => expect(reqs(r)).toHaveLength(1));
    sub.unsubscribe();

    await vi.waitFor(() => expect(closes(r)).toHaveLength(1));
    const [close] = closes(r);
    const [req] = reqs(r);
    expect(close.subId).toBe(req.subId);
    expect(close.filters).toEqual([{ kinds: [1] }]);
    expect(close.by).toBe("client");
    expect(close.reason).toBeUndefined();
    expect(close.openedAt).toBe(req.timestamp);
  });

  it("logs a one-shot request as a REQ and its CLOSE", async () => {
    const r = await relay({ kind: "normal", events: [fakeEvent()] });

    subs.push(
      pool
        .request([r.url], [{ kinds: [1] }], { eventStore: new EventStore() })
        .subscribe(),
    );

    await vi.waitFor(() => expect(closes(r)).toHaveLength(1));
    expect(reqs(r)).toHaveLength(1);
    expect(closes(r)[0].by).toBe("client");
  });

  it("records the relay's reason when the relay closes the subscription", async () => {
    const r = await relay({ kind: "auth-required" });

    subs.push(
      pool
        .subscription([r.url], [{ kinds: [1] }], {
          eventStore: new EventStore(),
          waitForAuth: false,
          reconnect: false,
          resubscribe: false,
        })
        .subscribe({ error: () => {} }),
    );

    await vi.waitFor(() => {
      const [close] = closes(r);
      expect(close?.by).toBe("relay");
      expect(close?.reason).toMatch(/^auth-required/);
    });
  });

  it("attributes the close to the connection when the socket drops", async () => {
    const r = await relay({ kind: "normal" });

    subs.push(
      pool
        .subscription([r.url], [{ kinds: [1] }], {
          eventStore: new EventStore(),
          reconnect: false,
          resubscribe: false,
        })
        .subscribe({ error: () => {} }),
    );

    await vi.waitFor(() => {
      expect(reqs(r)).toHaveLength(1);
      expect(entriesFor(r).some((e) => e.type === "CONNECT")).toBe(true);
    });

    await r.close();

    await vi.waitFor(() => expect(closes(r)).toHaveLength(1));
    expect(closes(r)[0].by).toBe("disconnect");
  });

  it("keeps REQ traffic from evicting the rest of the log", async () => {
    const r = await relay({ kind: "normal" });

    // One non-REQ entry (the CONNECT), then far more REQs than the log holds.
    const first = pool
      .subscription([r.url], [{ kinds: [1] }], { eventStore: new EventStore() })
      .subscribe();
    await vi.waitFor(() =>
      expect(entriesFor(r).some((e) => e.type === "CONNECT")).toBe(true),
    );
    first.unsubscribe();

    for (let i = 0; i < 400; i++) {
      pool
        .subscription([r.url], [{ kinds: [1], limit: i + 1 }], {
          eventStore: new EventStore(),
        })
        .subscribe()
        .unsubscribe();
    }

    const all = eventLog.getEntries();
    const reqTraffic = all.filter(
      (e) => e.type === "REQ" || e.type === "CLOSE",
    );
    expect(reqTraffic.length).toBe(300);
    expect(entriesFor(r).some((e) => e.type === "CONNECT")).toBe(true);
    // Newest kept, oldest dropped.
    expect(reqTraffic[0].type).toBe("CLOSE");
    expect((reqTraffic[0] as CloseLogEntry).filters).toEqual([
      { kinds: [1], limit: 400 },
    ]);
  });

  it("logs a relay that comes back at a URL the pool had dropped", async () => {
    // Blocking or pruning a relay removes it from the pool; using it again
    // creates a new Relay object at the same URL.
    const first = await relay({ kind: "normal" });
    const port = Number(new URL(first.url).port);
    const sub = pool
      .subscription([first.url], [{ kinds: [1] }], {
        eventStore: new EventStore(),
      })
      .subscribe();
    await vi.waitFor(() => expect(reqs(first)).toHaveLength(1));
    sub.unsubscribe();

    pool.close();
    await first.close();
    eventLog.clear();

    const second = await relay({ kind: "normal" }, { port });
    subs.push(
      pool
        .subscription([second.url], [{ kinds: [7] }], {
          eventStore: new EventStore(),
        })
        .subscribe(),
    );

    await vi.waitFor(() => expect(reqs(second)).toHaveLength(1));
    expect(reqs(second)[0].filters).toEqual([{ kinds: [7] }]);
  });
});
