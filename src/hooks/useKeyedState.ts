import { useCallback, useState } from "react";

/**
 * State that falls back to `initial` whenever `key` changes.
 *
 * The replacement for "seed local state from props inside a useMemo/effect":
 * nothing is set during render or in an effect, so there is no extra render
 * pass and no frame showing the previous key's value. An edit is remembered
 * only for the key it was made under; while the key differs, `initial` wins
 * (returning to the original key brings its edit back).
 */
export function useKeyedState<T>(
  key: string,
  initial: T,
): [T, (next: T) => void] {
  const [edit, setEdit] = useState<{ key: string; value: T } | null>(null);
  const value = edit !== null && edit.key === key ? edit.value : initial;
  const setValue = useCallback(
    (next: T) => setEdit({ key, value: next }),
    [key],
  );
  return [value, setValue];
}
