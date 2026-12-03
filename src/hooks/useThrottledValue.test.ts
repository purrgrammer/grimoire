import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createThrottle } from "./useThrottledValue";

describe("createThrottle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("emits the first value immediately", () => {
    const emit = vi.fn();
    createThrottle<number>(1000, emit).push(1);
    expect(emit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("emits a burst at most once per interval, ending on the latest value", () => {
    const emit = vi.fn();
    const t = createThrottle<number>(1000, emit);
    t.push(0);
    // 50 events/s for 3 seconds
    for (let n = 1; n <= 150; n++) {
      vi.advanceTimersByTime(20);
      t.push(n);
    }
    vi.advanceTimersByTime(1000);
    // one leading emission + one per elapsed second, never one per event
    expect(emit.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(emit.mock.calls.length).toBeLessThanOrEqual(5);
    expect(emit).toHaveBeenLastCalledWith(150);
  });

  it("holds a value pushed inside the interval until the interval ends", () => {
    const emit = vi.fn();
    const t = createThrottle<string>(1000, emit);
    t.push("a");
    vi.advanceTimersByTime(300);
    t.push("b");
    t.push("c");
    expect(emit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(699);
    expect(emit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenLastCalledWith("c");
  });

  it("emits immediately again after a quiet interval", () => {
    const emit = vi.fn();
    const t = createThrottle<number>(1000, emit);
    t.push(1);
    vi.advanceTimersByTime(1500);
    t.push(2);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenLastCalledWith(2);
  });

  it("honours the interval it is given", () => {
    const emit = vi.fn();
    const t = createThrottle<number>(5000, emit);
    t.push(1);
    t.push(2);
    vi.advanceTimersByTime(4999);
    expect(emit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(emit).toHaveBeenLastCalledWith(2);
  });

  it("passes everything through with an interval of 0", () => {
    const emit = vi.fn();
    const t = createThrottle<number>(0, emit);
    t.push(1);
    t.push(2);
    t.push(3);
    expect(emit.mock.calls).toEqual([[1], [2], [3]]);
  });

  it("cancel drops the pending emission", () => {
    const emit = vi.fn();
    const t = createThrottle<number>(1000, emit);
    t.push(1);
    t.push(2);
    t.cancel();
    vi.advanceTimersByTime(5000);
    expect(emit).toHaveBeenCalledExactlyOnceWith(1);
  });
});
