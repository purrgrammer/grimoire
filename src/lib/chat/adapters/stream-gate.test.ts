import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Subject } from "rxjs";
import { whileLoading } from "./stream-gate";

type Emission = [number[], boolean];

function harness() {
  const source = new Subject<Emission>();
  const seen: Emission[] = [];
  const sub = source.pipe(whileLoading<number>(100)).subscribe((v) => {
    seen.push(v);
  });
  return { source, seen, sub };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("whileLoading", () => {
  it("lets the first message through at once, before EOSE", () => {
    const { source, seen } = harness();
    source.next([[1], false]);
    expect(seen).toEqual([[[1], false]]);
  });

  it("withholds an empty timeline until the relay says it is empty", () => {
    const { source, seen } = harness();
    source.next([[], false]);
    vi.advanceTimersByTime(1_000);
    expect(seen).toEqual([]);
    source.next([[], true]);
    expect(seen).toEqual([[[], true]]);
  });

  it("coalesces a stored batch into one repaint per interval", () => {
    const { source, seen } = harness();
    source.next([[1], false]);
    source.next([[1, 2], false]);
    source.next([[1, 2, 3], false]);
    expect(seen).toHaveLength(1);
    vi.advanceTimersByTime(100);
    // The latest state, not each step of it.
    expect(seen).toEqual([
      [[1], false],
      [[1, 2, 3], false],
    ]);
  });

  it("releases EOSE immediately and drops the stale pending state", () => {
    const { source, seen } = harness();
    source.next([[1], false]);
    source.next([[1, 2], false]);
    source.next([[1, 2, 3], true]);
    vi.advanceTimersByTime(500);
    expect(seen).toEqual([
      [[1], false],
      [[1, 2, 3], true],
    ]);
  });

  it("never delays a live message after EOSE", () => {
    const { source, seen } = harness();
    source.next([[1], true]);
    source.next([[1, 2], true]);
    source.next([[1, 2, 3], true]);
    expect(seen).toHaveLength(3);
  });

  it("emits nothing after unsubscribe", () => {
    const { source, seen, sub } = harness();
    source.next([[1], false]);
    source.next([[1, 2], false]);
    sub.unsubscribe();
    vi.advanceTimersByTime(500);
    expect(seen).toHaveLength(1);
  });
});
