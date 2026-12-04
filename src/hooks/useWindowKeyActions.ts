import { useEffect, useLayoutEffect, useRef } from "react";
import { useWindowId } from "@/core/window-id-context";
import {
  registerWindowKeyActions,
  type WindowKeyActions,
} from "@/lib/window-key-actions";

/**
 * Opt a viewer in to the per-window keys (`r`, `i`, `c`, ↑/↓, Enter, Esc).
 *
 * Pass only the actions the viewer supports; see `WindowKeyActions` for what
 * each key means. They apply while the viewer's window is the focused one and
 * the user is not typing. The object may be rebuilt every render — the latest
 * one is always the one called, and nothing re-registers.
 *
 * The latest object is recorded in a layout effect, which runs in the same
 * task as the DOM update. A passive effect would run in a later scheduler
 * task, and the global key listener is not a React event: a key pressed in
 * that gap — `r` the instant "Online" replaced "Checking…" — ran the previous
 * render's closure, which still saw `loading` and declined. In tests the gap
 * is where `await findByText(...)` resolves, which is why the viewer-key
 * tests were flaky under load.
 */
export function useWindowKeyActions(actions: WindowKeyActions) {
  const windowId = useWindowId();
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });

  useEffect(() => {
    if (!windowId) return;
    return registerWindowKeyActions(windowId, () => latest.current);
  }, [windowId]);
}
