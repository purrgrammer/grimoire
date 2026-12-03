// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useThrottledValue } from "./useThrottledValue";

describe("useThrottledValue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (value: number, intervalMs: number) =>
    renderHook(({ v, ms }) => useThrottledValue(v, ms), {
      initialProps: { v: value, ms: intervalMs },
    });

  it("passes the value straight through when the interval is 0", () => {
    const { result, rerender } = setup(1, 0);
    rerender({ v: 2, ms: 0 });
    expect(result.current).toBe(2);
    rerender({ v: 3, ms: 0 });
    expect(result.current).toBe(3);
  });

  it("shows the first change at once — mounting does not start the interval", () => {
    const { result, rerender } = setup(0, 1000);
    expect(result.current).toBe(0);
    act(() => vi.advanceTimersByTime(200));
    rerender({ v: 1, ms: 1000 });
    expect(result.current).toBe(1);
  });

  it("holds a burst and lands on the latest value when the interval ends", () => {
    const { result, rerender } = setup(0, 1000);
    rerender({ v: 1, ms: 1000 });
    for (let v = 2; v <= 20; v++) {
      act(() => vi.advanceTimersByTime(10));
      rerender({ v, ms: 1000 });
    }
    expect(result.current).toBe(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(20);
  });

  it("never shows a stale value when throttling is switched on", () => {
    const { result, rerender } = setup(0, 0);
    rerender({ v: 5, ms: 0 });
    rerender({ v: 5, ms: 1000 });
    expect(result.current).toBe(5);
  });

  it("drops the pending update on unmount", () => {
    const { rerender, unmount } = setup(0, 1000);
    rerender({ v: 1, ms: 1000 });
    rerender({ v: 2, ms: 1000 });
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
