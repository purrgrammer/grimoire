import { useCallback, useEffect, useRef, useState } from "react";

export interface AsyncResult<T> {
  /** The value for the current key, once it has loaded. */
  value: T | undefined;
  /** The error for the current key, if loading it failed. */
  error: Error | null;
  /** True while the current key (or a refetch of it) has not settled. */
  loading: boolean;
  /** Load the current key again. */
  refetch: () => void;
}

interface Settled<T> {
  key: string;
  run: number;
  value?: T;
  error: Error | null;
}

/**
 * Runs `load` whenever `key` changes (or `refetch` is called), and stores what
 * it settles with against the key and run that produced it.
 *
 * That keying is the point. The hand-rolled version — reset state in the
 * effect, set it again when the promise lands, guard with an "is mounted" ref —
 * lets a slow answer for the previous key land on the current one, because the
 * ref is back to `true` by the time it arrives. Here a superseded run is
 * cancelled, and anything not stored against the current key reads as
 * loading, so there is no frame where the old value is shown for the new key.
 *
 * `key` is `null` to load nothing; the result is then idle (not loading, no
 * value). `load` may close over anything the key is derived from; it is read
 * when a run starts, so it need not be memoized. Its `signal` aborts when the
 * run is superseded or the component unmounts, for loads that can stop early.
 */
export function useAsyncResult<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
): AsyncResult<T> {
  const [run, setRun] = useState(0);
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    loadRef.current(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) {
          setSettled({ key, run, value, error: null });
        }
      },
      (e: unknown) => {
        if (!controller.signal.aborted) {
          const error = e instanceof Error ? e : new Error(String(e));
          setSettled({ key, run, error });
        }
      },
    );
    return () => controller.abort();
  }, [key, run]);

  const refetch = useCallback(() => setRun((n) => n + 1), []);
  const current =
    key !== null && settled?.key === key && settled.run === run
      ? settled
      : null;

  return {
    value: current?.value,
    error: current?.error ?? null,
    loading: key !== null && current === null,
    refetch,
  };
}
