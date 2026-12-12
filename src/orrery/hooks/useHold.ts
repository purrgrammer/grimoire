import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { tokens } from "../theme/tokens";

const { holdMs, holdSlopPx } = tokens.motion;

/**
 * Press and hold. `isHolding` is true from the moment the finger lands, so
 * the thing under it can start to lift before the hold completes: the lift
 * is the affordance that says a hold does something. Moving past the slop,
 * or letting go early, cancels. The click that ends a completed hold is
 * swallowed, so holding an icon does not also open it.
 */
export function useHold(onHold: (() => void) | undefined) {
  const [isHolding, setIsHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);

  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
    setIsHolding(false);
  }, []);

  useEffect(() => cancel, [cancel]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent) => {
      if (!onHold || event.button !== 0) return;
      fired.current = false;
      origin.current = { x: event.clientX, y: event.clientY };
      setIsHolding(true);
      timer.current = setTimeout(() => {
        fired.current = true;
        cancel();
        onHold();
      }, holdMs);
    },
    [onHold, cancel],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent) => {
      const start = origin.current;
      if (!start) return;
      const moved = Math.hypot(
        event.clientX - start.x,
        event.clientY - start.y,
      );
      if (moved > holdSlopPx) cancel();
    },
    [cancel],
  );

  /** True once, right after a hold completed: the caller skips its click. */
  const consumeClick = useCallback(() => {
    const was = fired.current;
    fired.current = false;
    return was;
  }, []);

  return {
    isHolding,
    consumeClick,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
    },
  };
}
