import { useCallback, useEffect, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { tokens } from "../theme/tokens";

const {
  dismissDistance,
  dismissVelocity,
  medium,
  fast,
  easeExit,
  springStiffness,
  springDamping,
} = tokens.motion;

const prefersReducedMotion = () =>
  typeof matchMedia === "function" &&
  matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The element's current vertical offset, mid-animation included. */
function currentOffset(element: HTMLElement): number {
  const transform = getComputedStyle(element).transform;
  if (!transform || transform === "none") return 0;
  return new DOMMatrixReadOnly(transform).m42;
}

/**
 * Flick a card up to dismiss it.
 *
 * - The card follows the finger 1:1 upward; downward it resists.
 * - Letting go dismisses on distance (past a share of the card's height) or
 *   on velocity (a short fast flick), whichever comes first.
 * - Otherwise it springs back, and the spring starts at the speed the finger
 *   left it with, so the motion has no seam at release.
 * - Interruptible: a finger landing while the card is settling or leaving
 *   catches it where it is, cancelling a dismissal that has not finished.
 * - With reduced motion nothing travels on release: it snaps back or fades.
 *
 * The transform is written straight to the element, not through React state,
 * so tracking costs no render.
 */
export function useFlickUp(onDismiss: () => void) {
  const drag = useRef<{
    pointerId: number;
    startY: number;
    base: number;
    lastY: number;
    lastT: number;
    velocity: number;
  } | null>(null);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frame = useRef<number | null>(null);

  const stop = useCallback(() => {
    if (leaving.current) clearTimeout(leaving.current);
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    leaving.current = null;
    frame.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      // A control inside the card keeps its own press.
      if ((event.target as HTMLElement).closest("button, a, input")) return;
      const element = event.currentTarget;
      const base = currentOffset(element);
      stop();
      element.style.transition = "none";
      element.style.transform = `translateY(${base}px)`;
      element.style.opacity = "1";
      element.setPointerCapture?.(event.pointerId);
      element.dataset.dragging = "true";
      drag.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        base,
        lastY: event.clientY,
        lastT: event.timeStamp,
        velocity: 0,
      };
    },
    [stop],
  );

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const raw = state.base + (event.clientY - state.startY);
    // 1:1 on the way up; a fifth of the travel on the way down.
    const offset = raw <= 0 ? raw : raw * 0.2;
    event.currentTarget.style.transform = `translateY(${offset}px)`;
    const dt = event.timeStamp - state.lastT;
    if (dt > 0) {
      state.velocity = (event.clientY - state.lastY) / dt;
      state.lastY = event.clientY;
      state.lastT = event.timeStamp;
    }
  }, []);

  /** Spring back to rest, starting at `velocity` px/ms. */
  const settle = useCallback(
    (element: HTMLElement, from: number, velocity: number) => {
      let position = from;
      let speed = velocity * 1000; // px/s
      let last = performance.now();
      const step = (now: number) => {
        const dt = Math.min((now - last) / 1000, 1 / 30);
        last = now;
        speed += (-springStiffness * position - springDamping * speed) * dt;
        position += speed * dt;
        if (Math.abs(position) < 0.5 && Math.abs(speed) < 10) {
          element.style.transform = "translateY(0)";
          frame.current = null;
          return;
        }
        element.style.transform = `translateY(${position}px)`;
        frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [],
  );

  const release = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const state = drag.current;
      if (!state || state.pointerId !== event.pointerId) return;
      drag.current = null;
      const element = event.currentTarget;
      delete element.dataset.dragging;
      const offset = currentOffset(element);
      const height = element.offsetHeight || 1;
      const reduced = prefersReducedMotion();
      const dismiss =
        event.type !== "pointercancel" &&
        (-offset > height * dismissDistance ||
          state.velocity < -dismissVelocity);

      if (!dismiss) {
        if (reduced) element.style.transform = "translateY(0)";
        else settle(element, offset, state.velocity);
        return;
      }
      if (reduced) {
        element.style.transition = `opacity ${fast}ms linear`;
      } else {
        element.style.transition = `transform ${medium}ms ${easeExit}, opacity ${medium}ms ${easeExit}`;
        element.style.transform = `translateY(${-height * 1.2}px)`;
      }
      element.style.opacity = "0";
      leaving.current = setTimeout(
        () => {
          leaving.current = null;
          onDismiss();
        },
        reduced ? fast : medium,
      );
    },
    [onDismiss, settle],
  );

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: release,
    onPointerCancel: release,
  };
}
