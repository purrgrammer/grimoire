import { describe, it, expect, afterEach, vi } from "vitest";
import { Subject } from "rxjs";
import type { NostrEvent } from "nostr-tools";
import {
  ResumableRelayPool,
  createResumablePool,
  isResumablePool,
} from "./resumable-pool";
import type { WakeReason } from "@/lib/wake-signal";
import { startMockRelay, signedEvent, type MockRelay } from "@/test/mock-relay";

/**
 * Resume-after-sleep for the pools that are NOT the singleton.
 *
 * `relay-resume.test.ts` proves the mechanism; this file proves the wrapper
 * every other pool is built through delivers it, in each of the roles those
 * pools play: a standing REQ (Concord plane, a scroll run), publish-only (NIP-17
 * gift wraps) and a notification stream (NWC). Before the fix all four were a
 * bare `BlockingRelayPool`: after sleep the socket reported OPEN and nothing
 * ever arrived or was delivered again.
 *
 * Every test builds its own pool with its own wake signal and tears it down,
 * so nothing leaks into another test the way the singleton did (#431).
 */

const relays: MockRelay[] = [];
const teardowns: Array<() => void> = [];

afterEach(async () => {
  for (const teardown of teardowns.splice(0)) teardown();
  await Promise.all(relays.splice(0).map((r) => r.close()));
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll until `check` holds; monotonic clock so a frozen `Date.now` is fine. */
async function until(check: () => boolean, ms = 8_000): Promise<void> {
  const deadline = performance.now() + ms;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("condition not reached");
    await wait(20);
  }
}

/** Times the relay has been sent a subscription's own REQ — probes are REQs too. */
function subscribed(r: MockRelay): number {
  return r.reqFilters().filter((filter) => "kinds" in filter).length;
}

async function relay(...args: Parameters<typeof startMockRelay>) {
  const r = await startMockRelay(...args);
  relays.push(r);
  return r;
}

function resumablePool() {
  const wake$ = new Subject<WakeReason>();
  const pool = createResumablePool({
    wake$,
    // Long, so only the test's own wake signal probes.
    probeIntervalMs: 60_000,
    probeTimeoutMs: 150,
    random: () => 0.5,
  });
  teardowns.push(() => pool.close());
  return { pool, wake$ };
}

/** A standing subscription, with what it received and how it ended. */
function subscribe(pool: ResumableRelayPool, url: string, kind = 1) {
  const ids: string[] = [];
  const ended: string[] = [];
  let eoses = 0;
  const frames = pool.relay(url).message$.subscribe((message) => {
    if (Array.isArray(message) && message[0] === "EOSE") eoses++;
  });
  const sub = pool
    .subscription([url], [{ kinds: [kind] }], { eventStore: null })
    .subscribe({
      next: (event: NostrEvent) => ids.push(event.content),
      error: () => ended.push("error"),
      complete: () => ended.push("complete"),
    });
  teardowns.push(() => {
    sub.unsubscribe();
    frames.unsubscribe();
  });
  return { ids, ended, settled: () => eoses > 0 };
}

const stored = signedEvent({ content: "01" });
const fresh = signedEvent({
  content: "02",
  created_at: stored.created_at + 60,
});

describe("createResumablePool", () => {
  it("builds a pool that identifies as resumable", () => {
    const { pool } = resumablePool();
    expect(pool).toBeInstanceOf(ResumableRelayPool);
    expect(isResumablePool(pool)).toBe(true);
    expect(isResumablePool({})).toBe(false);
  });
});

describe("a standing REQ (Concord plane, scroll run)", () => {
  it("notices a relay that vanished without a close frame, and resumes", async () => {
    const r = await relay({ kind: "normal", events: [stored] });
    const { pool, wake$ } = resumablePool();
    const { ids, ended, settled } = subscribe(pool, r.url);
    await until(() => ids.length === 1 && settled());

    // The laptop sleeps: the peer is gone, the socket still says OPEN.
    r.blackhole();
    wake$.next("clock-jump");

    await until(() => r.connectionCount() === 2 && subscribed(r) === 2);
    r.push(fresh);
    await until(() => ids.includes("02"));
    expect(ended).toEqual([]);
  });

  it("is not fooled by a message that shares a millisecond with the probe", async () => {
    // #437 on the main pool: with the clock frozen every frame shares the
    // probe's millisecond, so judging by timestamp would read the relay's
    // last frame as the probe's answer and leave the dead socket alone.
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
});

describe("publish only (NIP-17 gift wraps)", () => {
  it("publishes again after sleep instead of hanging on the half-open socket", async () => {
    const r = await relay({ kind: "normal" });
    const { pool, wake$ } = resumablePool();
    const relayUnderTest = pool.relay(r.url);

    const wrap1 = signedEvent({ kind: 1059, content: "w1" });
    const [first] = await pool.publish([r.url], wrap1);
    expect(first.ok).toBe(true);
    expect(relayUnderTest.connected).toBe(true);

    // The laptop sleeps. Nothing has a REQ open on this pool — only the probe
    // can tell the socket is dead.
    r.blackhole();
    wake$.next("clock-jump");
    await until(() => !relayUnderTest.connected);

    // Before the fix this sat on the dead socket until applesauce's 10s event
    // timeout, and the wrap was never delivered.
    const wrap2 = signedEvent({ kind: 1059, content: "w2" });
    const deadline = wait(5_000).then(() => {
      throw new Error("second publish hung");
    });
    const [second] = await Promise.race([
      pool.publish([r.url], wrap2),
      deadline,
    ]);

    expect(second.ok).toBe(true);
    expect(r.connectionCount()).toBe(2);
    expect(r.accepted().map((e) => e.content)).toEqual(["w1", "w2"]);
  });
});

describe("a notification stream (NWC)", () => {
  it("keeps delivering after the wallet relay restarts politely", async () => {
    const notification = signedEvent({ kind: 23197, content: "n1" });
    const r = await relay({ kind: "normal", events: [notification] });
    const { pool } = resumablePool();
    const { ids, ended } = subscribe(pool, r.url, 23197);
    await until(() => ids.length === 1);

    // Close frame, code 1001: rxjs completes the REQ on a bare pool, for good.
    r.closeCleanly();

    await until(() => r.connectionCount() === 2 && subscribed(r) === 2);
    r.push(signedEvent({ kind: 23197, content: "n2" }));
    await until(() => ids.includes("n2"));
    expect(ended).toEqual([]);
  });

  it("notices the wallet relay vanished without a close frame", async () => {
    const r = await relay({ kind: "normal" });
    const { pool, wake$ } = resumablePool();
    const { ids } = subscribe(pool, r.url, 23197);
    await until(() => subscribed(r) === 1);

    r.blackhole();
    wake$.next("visible");

    await until(() => r.connectionCount() === 2 && subscribed(r) === 2);
    r.push(signedEvent({ kind: 23197, content: "n2" }));
    await until(() => ids.includes("n2"));
  });
});

describe("close()", () => {
  it("detaches resume: no probes and no wake handling after the pool is closed", async () => {
    const r = await relay({ kind: "normal", events: [stored] });
    const { pool, wake$ } = resumablePool();
    const { ids } = subscribe(pool, r.url);
    await until(() => ids.length === 1);
    expect(wake$.observed).toBe(true);

    pool.close();

    // A scroll run tears its pool down with the run; nothing of it may stay
    // behind listening to the app-wide wake signal.
    expect(wake$.observed).toBe(false);
    const reqs = r.reqCount();
    wake$.next("online");
    await wait(400);
    expect(r.reqCount()).toBe(reqs);
  });
});
