import { describe, it, expect, afterEach, vi } from "vitest";
import { Subject } from "rxjs";
import type { NostrEvent } from "nostr-tools";
import { BlockingRelayPool } from "./blocking-relay-pool";
import { createRelayResume } from "./relay-resume";
import { streamWithEose } from "@/lib/relay-subscription";
import type { WakeReason } from "@/lib/wake-signal";
import { startMockRelay, signedEvent, type MockRelay } from "@/test/mock-relay";

/**
 * #28 — live updates stop after the machine sleeps.
 *
 * Every case runs against a real WebSocket to an in-process relay, because the
 * failures are about what a socket does NOT report. Before the fix each of
 * these left the subscription open, the relay "connected", and nothing
 * arriving: a half-open socket was never noticed, a polite close completed the
 * REQ for good, and a stream gave up after five reconnect attempts.
 */

const relays: MockRelay[] = [];
const teardowns: Array<() => void> = [];

afterEach(async () => {
  for (const teardown of teardowns.splice(0)) teardown();
  await Promise.all(relays.splice(0).map((r) => r.close()));
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Poll until `check` holds. Timed on the monotonic clock, so it keeps working
 * in a test that freezes `Date.now`.
 */
async function until(check: () => boolean, ms = 8_000): Promise<void> {
  const deadline = performance.now() + ms;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("condition not reached");
    await wait(20);
  }
}

/**
 * How many times the relay has been sent the subscription's own REQ.
 *
 * This, not a new connection, is when a pushed event can be delivered: the
 * socket opens first and the REQ follows, and an event pushed in between goes
 * to no one. `reqCount()` cannot stand in for it — probes are REQs too.
 */
function subscribed(r: MockRelay): number {
  return r.reqFilters().filter((filter) => "kinds" in filter).length;
}

/**
 * Repeat a wake signal until `check` holds.
 *
 * A wake only cuts short a backoff that is being waited out at that moment.
 * One signal, sent after a fixed sleep, assumes the relay is in that state by
 * then; repeating it assumes nothing about where the redial cycle has got to.
 */
async function wakeUntil(
  wake$: Subject<WakeReason>,
  check: () => boolean,
): Promise<void> {
  await until(() => {
    if (check()) return true;
    wake$.next("online");
    return false;
  });
}

async function relay(...args: Parameters<typeof startMockRelay>) {
  const r = await startMockRelay(...args);
  relays.push(r);
  return r;
}

function resumablePool(
  options: {
    probeIntervalMs?: number;
    probeTimeoutMs?: number;
    isOnline?: () => boolean;
  } = {},
) {
  const wake$ = new Subject<WakeReason>();
  const resume = createRelayResume({
    wake$,
    // Long by default so only the test's own wake signal probes.
    probeIntervalMs: 60_000,
    probeTimeoutMs: 150,
    random: () => 0.5,
    ...options,
  });
  const pool = new BlockingRelayPool(resume.relayOptions);
  const detach = resume.attach(pool);
  teardowns.push(() => {
    detach();
    pool.close();
  });
  return { pool, wake$ };
}

/** A live subscription the way a feed opens one, with what it received. */
function subscribe(pool: BlockingRelayPool, url: string) {
  const ids: string[] = [];
  const ended: string[] = [];
  let eoses = 0;
  // Passive: watching frames does not open or hold the connection.
  const frames = pool.relay(url).message$.subscribe((message) => {
    if (Array.isArray(message) && message[0] === "EOSE") eoses++;
  });
  const sub = pool
    .subscription([url], [{ kinds: [1] }], { eventStore: null })
    .subscribe({
      next: (event: NostrEvent) => ids.push(event.content),
      error: () => ended.push("error"),
      complete: () => ended.push("complete"),
    });
  teardowns.push(() => {
    sub.unsubscribe();
    frames.unsubscribe();
  });
  return {
    ids,
    ended,
    /**
     * The relay's whole answer has been read: nothing of it is still in
     * flight. Waiting on the stored EVENT alone is not that — the EOSE is a
     * separate frame, and one that lands after the relay "vanished" is a
     * message from a socket the test is about to call dead.
     */
    settled: () => eoses > 0,
  };
}

/** Every value `connected$` takes, so a test can show the state was honest. */
function connectionHistory(pool: BlockingRelayPool, url: string) {
  const history: boolean[] = [];
  const sub = pool.relay(url).connected$.subscribe((v) => history.push(v));
  teardowns.push(() => sub.unsubscribe());
  return history;
}

// Signed, and told apart by content: `streamWithEose` verifies every event,
// so a fixture with a made-up id never comes out of it.
const stored = signedEvent({ content: "01" });
const fresh = signedEvent({
  content: "02",
  created_at: stored.created_at + 60,
});

describe("half-open sockets (#28)", () => {
  it("notices a relay that vanished without a close frame, and resumes", async () => {
    const r = await relay({ kind: "normal", events: [stored] });
    const { pool, wake$ } = resumablePool();
    const history = connectionHistory(pool, r.url);
    const { ids, ended, settled } = subscribe(pool, r.url);
    await until(() => ids.length === 1 && settled());

    // The laptop sleeps: the peer is gone, the socket still says OPEN.
    r.blackhole();
    wake$.next("clock-jump");

    await until(() => r.connectionCount() === 2 && subscribed(r) === 2);
    r.push(fresh);
    await until(() => ids.includes("02"));

    expect(ended).toEqual([]);
    // Disconnected was shown while it was true, not "connected" throughout.
    expect(history).toEqual([false, true, false, true]);
  });

  it("finds a dead socket without any wake signal", async () => {
    const r = await relay({ kind: "normal", events: [stored] });
    const { pool } = resumablePool({ probeIntervalMs: 200 });
    const { ids, settled } = subscribe(pool, r.url);
    await until(() => ids.length === 1 && settled());

    r.blackhole();

    await until(() => r.connectionCount() === 2 && subscribed(r) === 2);
    r.push(fresh);
    await until(() => ids.includes("02"));
  });

  it("is not fooled by a message that shares a millisecond with the probe", async () => {
    // Failed once in CI: the relay's last frame and the wake probe fell in the
    // same millisecond, the frame was read as the probe's answer, and the dead
    // socket was left alone. With the clock frozen every frame shares the
    // probe's millisecond, so a timestamp comparison can never tell them apart.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    teardowns.push(() => clock.mockRestore());

    const r = await relay({ kind: "normal", events: [stored] });
    const { pool, wake$ } = resumablePool();
    const { ids, settled } = subscribe(pool, r.url);
    await until(() => ids.length === 1 && settled());

    r.blackhole();
    wake$.next("clock-jump");

    await until(() => r.connectionCount() === 2 && subscribed(r) === 2);
    r.push(fresh);
    await until(() => ids.includes("02"));
  });

  it("recovers when a frame was still in flight as the relay vanished", async () => {
    // A frame that arrives after the probe is honest evidence of life, so the
    // wake probe lets the socket be. The quiet check must then catch it.
    const r = await relay({ kind: "normal", events: [stored] });
    const { pool, wake$ } = resumablePool({ probeIntervalMs: 300 });
    const { ids, settled } = subscribe(pool, r.url);
    await until(() => ids.length === 1 && settled());

    r.push(signedEvent({ content: "03", created_at: stored.created_at + 30 }));
    r.blackhole();
    wake$.next("clock-jump");

    await until(() => r.connectionCount() === 2 && subscribed(r) === 2);
    r.push(fresh);
    await until(() => ids.includes("02"));
  });

  it("leaves a healthy connection alone when the app wakes", async () => {
    const r = await relay({ kind: "normal", events: [stored] });
    const { pool, wake$ } = resumablePool();
    const { ids } = subscribe(pool, r.url);
    await until(() => ids.length === 1);

    wake$.next("visible");
    await wait(600);

    // One probe REQ went out; the socket — and any NIP-42 session on it — stayed.
    expect(r.connectionCount()).toBe(1);
    expect(r.reqCount()).toBe(2);
    r.push(fresh);
    await until(() => ids.includes("02"));
  });

  it("does not keep tearing down a relay that never answers the probe", async () => {
    const r = await relay({ kind: "silent" });
    const { pool, wake$ } = resumablePool();
    subscribe(pool, r.url);
    await until(() => r.reqCount() === 1);

    // First silence could be a dead socket: redial once.
    wake$.next("visible");
    await until(() => r.connectionCount() === 2);
    await until(() => r.reqCount() >= 3);

    // It is connected again and still says nothing. That is this relay's
    // manner, not a dead socket — leave it be.
    for (let i = 0; i < 3; i++) {
      wake$.next("visible");
      await wait(400);
    }
    expect(r.connectionCount()).toBe(2);
  });
});

describe("relay-initiated closes", () => {
  it("resumes a subscription after the relay closes the socket cleanly", async () => {
    const r = await relay({ kind: "normal", events: [stored] });
    const { pool } = resumablePool();
    const { ids, ended } = subscribe(pool, r.url);
    await until(() => ids.length === 1);

    // A relay restarting politely: close frame, code 1001.
    r.closeCleanly();

    await until(() => r.connectionCount() === 2 && subscribed(r) === 2);
    r.push(fresh);
    await until(() => ids.includes("02"));
    expect(ended).toEqual([]);
  });
});

describe("outages", () => {
  it("keeps a stream alive through more failed dials than a counted retry allows", async () => {
    const r = await relay({ kind: "normal", events: [stored] });
    const { pool, wake$ } = resumablePool();
    const ids: string[] = [];
    const sub = streamWithEose([r.url], [{ kinds: [1] }], {
      pool,
      store: null,
    }).subscribe((event) => ids.push(event.content));
    teardowns.push(() => sub.unsubscribe());
    await until(() => ids.length === 1);

    r.setRefusing(true);
    r.drop();
    // Seven refused dials — `reconnect: 5` was spent, for good, after five.
    // Each wake cuts the backoff short, so this takes seconds, not minutes.
    for (let i = 0; i < 7; i++) {
      await wait(1_150);
      wake$.next("online");
    }

    r.setRefusing(false);
    await wakeUntil(
      wake$,
      () => r.connectionCount() === 2 && subscribed(r) === 2,
    );
    r.push(fresh);
    await until(() => ids.includes("02"));
  }, 30_000);

  it("does not dial while the browser reports no network", async () => {
    const r = await relay({ kind: "normal", events: [stored] });
    let online = true;
    const { pool, wake$ } = resumablePool({ isOnline: () => online });
    const { ids } = subscribe(pool, r.url);
    await until(() => ids.length === 1);

    online = false;
    r.drop();
    await wait(2_500);
    expect(r.connectionCount()).toBe(1);

    online = true;
    await wakeUntil(
      wake$,
      () => r.connectionCount() === 2 && subscribed(r) === 2,
    );
    r.push(fresh);
    await until(() => ids.includes("02"));
  }, 15_000);
});

describe("resuming where the relay left off", () => {
  it("re-issues the REQ with a since cursor instead of replaying history", async () => {
    const now = Math.floor(Date.now() / 1000);
    const old = signedEvent({ content: "01", created_at: now - 3_600 });
    const r = await relay({ kind: "paged", events: [old] });
    const { pool } = resumablePool();
    const ids: string[] = [];
    const sub = streamWithEose([r.url], [{ kinds: [1], limit: 50 }], {
      pool,
      store: null,
    }).subscribe((event) => ids.push(event.content));
    teardowns.push(() => sub.unsubscribe());
    await until(() => ids.length === 1);

    r.drop();
    await until(() => r.reqFilters().length === 2);

    const [first, second] = r.reqFilters();
    expect(first).toEqual({ kinds: [1], limit: 50 });
    // Same question, minus what this relay already answered (with overlap).
    expect(second).toEqual({ kinds: [1], limit: 50, since: now - 3_600 - 600 });
    // The overlap re-delivered the stored event; it was not emitted twice.
    await wait(200);
    expect(ids).toEqual(["01"]);
  });
});
