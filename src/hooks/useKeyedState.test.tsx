// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useKeyedState } from "./useKeyedState";

describe("useKeyedState", () => {
  it("starts from the initial value", () => {
    const { result } = renderHook(() => useKeyedState("a", [1]));
    expect(result.current[0]).toEqual([1]);
  });

  it("keeps an edit while the key is unchanged", () => {
    const { result, rerender } = renderHook(
      ({ k, init }) => useKeyedState(k, init),
      { initialProps: { k: "a", init: [1] } },
    );
    act(() => result.current[1]([1, 2]));
    // A fresh `initial` with the same key must not wipe the edit.
    rerender({ k: "a", init: [1] });
    expect(result.current[0]).toEqual([1, 2]);
  });

  it("falls back to the new initial value when the key changes", () => {
    const { result, rerender } = renderHook(
      ({ k, init }) => useKeyedState(k, init),
      { initialProps: { k: "a", init: [1] } },
    );
    act(() => result.current[1]([1, 2]));
    rerender({ k: "b", init: [9] });
    expect(result.current[0]).toEqual([9]);
    // The edit belongs to key "a": returning to it brings it back.
    rerender({ k: "a", init: [1] });
    expect(result.current[0]).toEqual([1, 2]);
  });
});
