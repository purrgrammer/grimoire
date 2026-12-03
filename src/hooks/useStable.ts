import { useMemo, useState } from "react";
import { isFilterEqual } from "applesauce-core/helpers/filter";
import type { Filter } from "nostr-tools";

/**
 * Stabilize a value for use in dependency arrays
 *
 * React's useEffect/useMemo compare dependencies by reference.
 * For objects/arrays that are recreated each render but have the same content,
 * this causes unnecessary re-runs. This hook memoizes the value based on
 * a serialized representation.
 *
 * @param value - The value to stabilize
 * @param serialize - Optional custom serializer (defaults to JSON.stringify)
 * @returns The memoized value
 *
 * @example
 * ```typescript
 * // Instead of: useMemo(() => filters, [JSON.stringify(filters)])
 * const stableFilters = useStableValue(filters);
 * ```
 */
export function useStableValue<T>(value: T, serialize?: (v: T) => string): T {
  const serialized = serialize?.(value) ?? JSON.stringify(value);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => value, [serialized]);
}

/**
 * Stabilize a string array for use in dependency arrays
 *
 * Uses JSON.stringify for safe serialization (handles arrays with commas in elements).
 *
 * @param arr - The array to stabilize
 * @returns The memoized array
 *
 * @example
 * ```typescript
 * // Instead of: useMemo(() => relays, [JSON.stringify(relays)])
 * const stableRelays = useStableArray(relays);
 * ```
 */
export function useStableArray<T extends string>(arr: T[]): T[] {
  const serialized = JSON.stringify(arr);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => arr, [serialized]);
}

/**
 * Return the previous value while `isEqual(previous, next)` holds, otherwise
 * adopt `next`.
 *
 * The previous value lives in state, not a ref: writing a ref during render
 * is unsafe under concurrent rendering — a render React throws away still
 * moves the ref, and the committed tree can then hold a value no render of it
 * ever returned. Adopting a changed value is the "store information from
 * previous renders" pattern: the conditional setState makes React re-run this
 * component before committing, and this render already returns `next`.
 */
function useStableBy<T>(value: T, isEqual: (prev: T, next: T) => boolean): T {
  const [stable, setStable] = useState(value);
  if (stable !== value && !isEqual(stable, value)) {
    setStable(() => value);
    return value;
  }
  return stable;
}

function isRelayFilterMapEqual(
  prev: Record<string, Filter[]> | undefined,
  next: Record<string, Filter[]> | undefined,
): boolean {
  if (prev === undefined || next === undefined) return prev === next;

  const prevKeys = Object.keys(prev).sort();
  const nextKeys = Object.keys(next).sort();
  if (
    prevKeys.length !== nextKeys.length ||
    prevKeys.some((k, i) => k !== nextKeys[i])
  ) {
    return false;
  }

  for (const key of prevKeys) {
    const prevFilters = prev[key];
    const nextFilters = next[key];
    if (prevFilters.length !== nextFilters.length) return false;
    for (let i = 0; i < prevFilters.length; i++) {
      if (!isFilterEqual(prevFilters[i], nextFilters[i])) return false;
    }
  }
  return true;
}

/**
 * Stabilize a relay filter map using structural comparison.
 *
 * Compares relay keys (sorted), then filter content per relay using
 * isFilterEqual. Avoids JSON.stringify overhead for large filter maps
 * with many relays and pubkeys.
 */
export function useStableRelayFilterMap(
  map: Record<string, Filter[]> | undefined,
): Record<string, Filter[]> | undefined {
  return useStableBy(map, isRelayFilterMapEqual);
}

/**
 * Stabilize a Nostr filter or array of filters
 *
 * Uses applesauce's isFilterEqual for robust filter comparison.
 * Better than JSON.stringify as it handles undefined values correctly
 * and supports NIP-ND AND operator.
 *
 * @param filters - Single filter or array of filters
 * @returns The memoized filter(s)
 */
export function useStableFilters<T extends Filter | Filter[]>(filters: T): T {
  return useStableBy(filters, (prev, next) =>
    isFilterEqual(prev as Filter | Filter[], next as Filter | Filter[]),
  );
}
