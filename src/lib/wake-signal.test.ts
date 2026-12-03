import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  createWakeSignal,
  notifyWake,
  WAKE_TICK_MS,
  type WakeReason,
} from "./wake-signal";

class Target extends EventTarget {
  visibilityState = "visible";
}

function harness() {
  const window = new EventTarget();
  const document = new Target();
  const reasons: WakeReason[] = [];
  const sub = createWakeSignal({
    window,
    document,
    now: () => Date.now(),
  }).subscribe((reason) => reasons.push(reason));
  return { window, document, reasons, stop: () => sub.unsubscribe() };
}

describe("createWakeSignal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it("is quiet while the clock and the timer agree", () => {
    const h = harness();
    vi.advanceTimersByTime(10 * 60_000);
    expect(h.reasons).toEqual([]);
    h.stop();
  });

  it("detects sleep: the wall clock jumps while the timer stood still", () => {
    const h = harness();
    vi.advanceTimersByTime(WAKE_TICK_MS);
    // The machine sleeps for an hour. No timer runs, no event fires.
    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(WAKE_TICK_MS);
    expect(h.reasons).toEqual(["clock-jump"]);
    h.stop();
  });

  it("does not mistake a hidden tab's throttled timers for sleep", () => {
    const h = harness();
    h.document.visibilityState = "hidden";
    vi.setSystemTime(Date.now() + 60_000);
    vi.advanceTimersByTime(WAKE_TICK_MS);
    expect(h.reasons).toEqual([]);

    h.document.visibilityState = "visible";
    h.document.dispatchEvent(new Event("visibilitychange"));
    expect(h.reasons).toEqual(["visible"]);
    h.stop();
  });

  it("ignores the tab being hidden", () => {
    const h = harness();
    h.document.visibilityState = "hidden";
    h.document.dispatchEvent(new Event("visibilitychange"));
    expect(h.reasons).toEqual([]);
    h.stop();
  });

  it("reports the network returning, an unfrozen page and a bfcache restore", () => {
    const h = harness();
    h.window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(3_000);
    h.document.dispatchEvent(new Event("resume"));
    vi.advanceTimersByTime(3_000);
    const restored = Object.assign(new Event("pageshow"), { persisted: true });
    h.window.dispatchEvent(restored);
    vi.advanceTimersByTime(3_000);
    h.window.dispatchEvent(new Event("pageshow")); // an ordinary load
    expect(h.reasons).toEqual(["online", "resume", "resume"]);
    h.stop();
  });

  it("collapses a burst into one wake, but always lets `online` through", () => {
    const h = harness();
    h.document.dispatchEvent(new Event("visibilitychange"));
    h.document.dispatchEvent(new Event("resume"));
    h.document.dispatchEvent(new Event("visibilitychange"));
    h.window.dispatchEvent(new Event("online"));
    expect(h.reasons).toEqual(["visible", "online"]);
    h.stop();
  });

  it("carries a wake reported by the native shell", () => {
    const h = harness();
    notifyWake("resume");
    expect(h.reasons).toEqual(["resume"]);
    h.stop();
  });

  it("removes its listeners and timer when unsubscribed", () => {
    const h = harness();
    h.stop();
    h.window.dispatchEvent(new Event("online"));
    notifyWake("resume");
    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(WAKE_TICK_MS);
    expect(h.reasons).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
