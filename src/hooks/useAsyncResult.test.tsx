// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useAsyncResult } from "./useAsyncResult";

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useAsyncResult", () => {
  it("is idle for a null key", () => {
    const { result } = renderHook(() =>
      useAsyncResult(null, () => Promise.resolve(1)),
    );
    expect(result.current).toMatchObject({
      value: undefined,
      error: null,
      loading: false,
    });
  });

  it("loads the value for its key", async () => {
    const { result } = renderHook(() =>
      useAsyncResult("a", () => Promise.resolve("value-a")),
    );
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.value).toBe("value-a"));
    expect(result.current.loading).toBe(false);
  });

  // The bug the hand-rolled versions had: an "is mounted" ref is back to true
  // by the time the old promise lands, so the old key's answer was shown.
  it("never shows a slow answer for the previous key", async () => {
    const pending: Record<string, ReturnType<typeof deferred<string>>> = {
      a: deferred<string>(),
      b: deferred<string>(),
    };
    const { result, rerender } = renderHook(
      ({ k }) => useAsyncResult(k, () => pending[k].promise),
      { initialProps: { k: "a" } },
    );

    rerender({ k: "b" });
    // The first render for the new key is already loading, with no value.
    expect(result.current).toMatchObject({ value: undefined, loading: true });

    await act(async () => {
      pending.a.resolve("stale-a");
    });
    expect(result.current).toMatchObject({ value: undefined, loading: true });

    await act(async () => {
      pending.b.resolve("value-b");
    });
    expect(result.current).toMatchObject({ value: "value-b", loading: false });
  });

  it("does not show the previous key's value while the next one loads", async () => {
    const b = deferred<string>();
    const { result, rerender } = renderHook(
      ({ k }) =>
        useAsyncResult(k, () =>
          k === "a" ? Promise.resolve("value-a") : b.promise,
        ),
      { initialProps: { k: "a" } },
    );
    await waitFor(() => expect(result.current.value).toBe("value-a"));

    rerender({ k: "b" });
    expect(result.current).toMatchObject({ value: undefined, loading: true });
  });

  it("reports an error for its key", async () => {
    const { result } = renderHook(() =>
      useAsyncResult("a", () => Promise.reject(new Error("nope"))),
    );
    await waitFor(() => expect(result.current.error?.message).toBe("nope"));
    expect(result.current.loading).toBe(false);
  });

  it("aborts the signal of a superseded run", async () => {
    const signals: AbortSignal[] = [];
    const { rerender } = renderHook(
      ({ k }) =>
        useAsyncResult(k, (signal) => {
          signals.push(signal);
          return new Promise<string>(() => {});
        }),
      { initialProps: { k: "a" } },
    );
    rerender({ k: "b" });
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
  });

  it("refetch reloads the current key", async () => {
    let calls = 0;
    const { result } = renderHook(() =>
      useAsyncResult("a", () => Promise.resolve(++calls)),
    );
    await waitFor(() => expect(result.current.value).toBe(1));

    act(() => result.current.refetch());
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.value).toBe(2));
  });
});
