// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Filter } from "nostr-tools";
import {
  useStableArray,
  useStableFilters,
  useStableRelayFilterMap,
  useStableValue,
} from "./useStable";

describe("useStableFilters", () => {
  const setup = (filters: Filter | Filter[]) =>
    renderHook(({ f }) => useStableFilters(f), {
      initialProps: { f: filters },
    });

  it("keeps the first reference while equal filters are passed", () => {
    const first = { kinds: [1], authors: ["a"] };
    const { result, rerender } = setup(first);
    expect(result.current).toBe(first);
    rerender({ f: { kinds: [1], authors: ["a"] } });
    expect(result.current).toBe(first);
  });

  it("adopts a changed filter in the same render", () => {
    const first = { kinds: [1] };
    const { result, rerender } = setup(first);
    const next = { kinds: [7] };
    rerender({ f: next });
    expect(result.current).toBe(next);
    // and keeps the new one once it is stable
    rerender({ f: { kinds: [7] } });
    expect(result.current).toBe(next);
  });

  it("compares filter arrays", () => {
    const first = [{ kinds: [1] }, { kinds: [0], authors: ["x"] }];
    const { result, rerender } = setup(first);
    rerender({ f: [{ kinds: [1] }, { kinds: [0], authors: ["x"] }] });
    expect(result.current).toBe(first);
    const next = [{ kinds: [1] }];
    rerender({ f: next });
    expect(result.current).toBe(next);
  });

  it("returns to an earlier shape as a new reference", () => {
    const a = { kinds: [1] };
    const { result, rerender } = setup(a);
    rerender({ f: { kinds: [2] } });
    const a2 = { kinds: [1] };
    rerender({ f: a2 });
    expect(result.current).toBe(a2);
  });
});

describe("useStableRelayFilterMap", () => {
  type M = Record<string, Filter[]> | undefined;
  const setup = (map: M) =>
    renderHook(({ m }) => useStableRelayFilterMap(m), {
      initialProps: { m: map },
    });

  it("passes undefined through", () => {
    const { result, rerender } = setup(undefined);
    expect(result.current).toBeUndefined();
    rerender({ m: undefined });
    expect(result.current).toBeUndefined();
  });

  it("keeps the reference regardless of key order", () => {
    const first: M = {
      "wss://a": [{ kinds: [1], authors: ["p"] }],
      "wss://b": [{ kinds: [1] }],
    };
    const { result, rerender } = setup(first);
    rerender({
      m: {
        "wss://b": [{ kinds: [1] }],
        "wss://a": [{ kinds: [1], authors: ["p"] }],
      },
    });
    expect(result.current).toBe(first);
  });

  it("adopts a map whose relays or filters changed", () => {
    const first: M = { "wss://a": [{ kinds: [1] }] };
    const { result, rerender } = setup(first);

    const moreRelays: M = { "wss://a": [{ kinds: [1] }], "wss://b": [] };
    rerender({ m: moreRelays });
    expect(result.current).toBe(moreRelays);

    const otherFilter: M = { "wss://a": [{ kinds: [2] }], "wss://b": [] };
    rerender({ m: otherFilter });
    expect(result.current).toBe(otherFilter);

    const moreFilters: M = {
      "wss://a": [{ kinds: [2] }, { kinds: [3] }],
      "wss://b": [],
    };
    rerender({ m: moreFilters });
    expect(result.current).toBe(moreFilters);
  });

  it("goes from a map to undefined and back", () => {
    const first: M = { "wss://a": [{ kinds: [1] }] };
    const { result, rerender } = setup(first);
    rerender({ m: undefined });
    expect(result.current).toBeUndefined();
    const again: M = { "wss://a": [{ kinds: [1] }] };
    rerender({ m: again });
    expect(result.current).toBe(again);
  });
});

describe("useStableArray / useStableValue", () => {
  it("keeps an array reference while its content is unchanged", () => {
    const first = ["wss://a", "wss://b"];
    const { result, rerender } = renderHook(({ a }) => useStableArray(a), {
      initialProps: { a: first },
    });
    rerender({ a: ["wss://a", "wss://b"] });
    expect(result.current).toBe(first);
    const next = ["wss://a"];
    rerender({ a: next });
    expect(result.current).toBe(next);
  });

  it("keeps a value reference while its serialization is unchanged", () => {
    const first: string[] | undefined = ["x"];
    const { result, rerender } = renderHook(
      ({ v }: { v: string[] | undefined }) => useStableValue(v),
      { initialProps: { v: first as string[] | undefined } },
    );
    rerender({ v: ["x"] });
    expect(result.current).toBe(first);
    rerender({ v: undefined });
    expect(result.current).toBeUndefined();
  });
});
