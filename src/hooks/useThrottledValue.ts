import { useEffect, useRef, useState } from "react";

export interface Throttle<T> {
  /** Offer a new value; it is emitted now or at the end of the interval. */
  push: (value: T) => void;
  /** Drop any pending emission. */
  cancel: () => void;
}

/**
 * Leading + trailing throttle that always ends on the latest value.
 *
 * The first value after a quiet interval is emitted at once; anything offered
 * inside the interval replaces the pending value and is emitted when the
 * interval ends. So `emit` runs at most once per `intervalMs`, and the last
 * value pushed is never lost — the property a display needs.
 */
export function createThrottle<T>(
  intervalMs: number,
  emit: (value: T) => void,
  now: () => number = Date.now,
): Throttle<T> {
  let lastEmit = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: T;

  const flush = () => {
    timer = null;
    lastEmit = now();
    emit(pending);
  };

  return {
    push(value) {
      pending = value;
      if (timer !== null) return;
      const wait = lastEmit + intervalMs - now();
      if (intervalMs <= 0 || wait <= 0) flush();
      else timer = setTimeout(flush, wait);
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * `value`, updated at most once every `intervalMs`. With `intervalMs <= 0` the
 * value passes straight through, with no extra render.
 *
 * Built for `req -f`: a busy filter delivers many events a second, and each
 * one re-renders the feed. Follow mode shows them at a fixed cadence instead
 * (`-s`, default 1s — issue #46).
 */
export function useThrottledValue<T>(value: T, intervalMs: number): T {
  const [shown, setShown] = useState(value);

  // Re-sync when the interval changes (e.g. `-f` added by editing the
  // command), so turning throttling on never shows a value from before it.
  const [syncedInterval, setSyncedInterval] = useState(intervalMs);
  if (syncedInterval !== intervalMs) {
    setSyncedInterval(intervalMs);
    setShown(value);
  }

  const throttleRef = useRef<Throttle<T> | null>(null);
  useEffect(() => {
    if (intervalMs <= 0) return;
    const throttle = createThrottle<T>(intervalMs, setShown);
    throttleRef.current = throttle;
    return () => {
      throttle.cancel();
      throttleRef.current = null;
    };
  }, [intervalMs]);

  // The value at mount is already in state; pushing it would start the
  // interval and hold back the first real change.
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    throttleRef.current?.push(value);
  }, [value]);

  return intervalMs > 0 ? shown : value;
}
