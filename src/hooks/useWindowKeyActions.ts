import { useEffect, useRef } from "react";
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
 */
export function useWindowKeyActions(actions: WindowKeyActions) {
  const windowId = useWindowId();
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });

  useEffect(() => {
    if (!windowId) return;
    return registerWindowKeyActions(windowId, () => latest.current);
  }, [windowId]);
}
