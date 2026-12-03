import { useEffect } from "react";
import { useAtom, useSetAtom } from "jotai";
import { useGrimoire } from "@/core/state";
import {
  CLOSE_WINDOW_ATTRIBUTE,
  focusedWindowIdAtom,
  WINDOW_ID_ATTRIBUTE,
} from "@/core/window-focus";
import { commandLauncherEditModeAtom } from "@/core/command-launcher-state";
import { reconstructCommand } from "@/lib/command-reconstructor";
import { resizeLeaf, swapLeaves } from "@/lib/layout-utils";
import {
  matchWindowKey,
  runWindowKeyAction,
  targetOwnsKey,
} from "@/lib/window-key-actions";
import {
  isLeaveFieldKey,
  matchShortcut,
  pickWindowInDirection,
  shouldIgnoreShortcut,
  type Direction,
  type WindowRect,
} from "@/lib/keyboard-shortcuts";

const TILE_SELECTOR = ".mosaic-window";

function windowIdOf(node: EventTarget | null): string | null {
  if (!node || typeof (node as Element).closest !== "function") return null;
  return (
    (node as Element)
      .closest(TILE_SELECTOR)
      ?.querySelector(`[${WINDOW_ID_ATTRIBUTE}]`)
      ?.getAttribute(WINDOW_ID_ATTRIBUTE) ?? null
  );
}

function isWindowOnScreen(id: string): boolean {
  return (
    document.querySelector(`[${WINDOW_ID_ATTRIBUTE}="${CSS.escape(id)}"]`) !==
    null
  );
}

/** The windows on screen right now, with the handle each one is focused by. */
function visibleWindows(): (WindowRect & { handle: HTMLElement })[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(`[${WINDOW_ID_ATTRIBUTE}]`),
  ).flatMap((handle) => {
    const id = handle.getAttribute(WINDOW_ID_ATTRIBUTE);
    const tile = handle.closest(TILE_SELECTOR);
    if (!id || !tile) return [];
    const { left, top, right, bottom } = tile.getBoundingClientRect();
    return [{ id, left, top, right, bottom, handle }];
  });
}

interface KeyboardShortcutHandlers {
  openCommandLauncher: () => void;
  openHelp: () => void;
}

/**
 * The app-wide shortcut listener (issue #21). Mounted once, in `AppShell`.
 *
 * Also keeps `focusedWindowIdAtom` in step with where the user is working: a
 * press or a focus move anywhere inside a tile makes that window the focused
 * one.
 */
export function useKeyboardShortcuts({
  openCommandLauncher,
  openHelp,
}: KeyboardShortcutHandlers) {
  const { state, updateLayout } = useGrimoire();
  const [focusedWindowId, setFocusedWindowId] = useAtom(focusedWindowIdAtom);
  const setEditMode = useSetAtom(commandLauncherEditModeAtom);
  const windows = state.windows;
  const layout = state.workspaces[state.activeWorkspaceId]?.layout ?? null;

  useEffect(() => {
    const track = (event: Event) => {
      const id = windowIdOf(event.target);
      if (id) setFocusedWindowId(id);
    };
    document.addEventListener("pointerdown", track, true);
    document.addEventListener("focusin", track, true);
    return () => {
      document.removeEventListener("pointerdown", track, true);
      document.removeEventListener("focusin", track, true);
    };
  }, [setFocusedWindowId]);

  useEffect(() => {
    /**
     * Returns whether the key was ours. With windows on screen it always is,
     * even at an edge — Cmd+Left falling through there would be the browser's
     * "back". With none (a `/run` page) it is left alone.
     */
    const moveFocus = (direction: Direction): boolean => {
      const onScreen = visibleWindows();
      if (onScreen.length === 0) return false;
      const nextId = pickWindowInDirection(
        onScreen,
        focusedWindowId,
        direction,
      );
      const next = onScreen.find((w) => w.id === nextId);
      if (next) {
        setFocusedWindowId(next.id);
        // Real focus follows, so Tab continues from inside that window.
        next.handle.focus({ preventScroll: true });
      }
      return true;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      // Escape out of a field, onto its window, so the single keys work
      // again. Not prevented: anything else listening for Escape still runs.
      if (isLeaveFieldKey(event, event.target, document)) {
        const field = event.target as HTMLElement;
        const id = windowIdOf(field);
        const handle = id
          ? visibleWindows().find((w) => w.id === id)?.handle
          : undefined;
        if (handle) handle.focus({ preventScroll: true });
        else field.blur();
        return;
      }

      // Keys that belong to the focused window's viewer (r, i, c, ↑/↓, Enter,
      // Esc). Ours only if that viewer registered the action and took it;
      // otherwise the key carries on as if this were not here.
      const windowKey = matchWindowKey(event);
      if (
        windowKey &&
        focusedWindowId &&
        isWindowOnScreen(focusedWindowId) &&
        !shouldIgnoreShortcut(event.target, document) &&
        !targetOwnsKey(windowKey, event.target) &&
        runWindowKeyAction(focusedWindowId, windowKey)
      ) {
        // Escape stays visible to other listeners, like leaving a field does.
        if (windowKey !== "clearItem") event.preventDefault();
        return;
      }

      const action = matchShortcut(event);
      if (!action || shouldIgnoreShortcut(event.target, document)) return;

      // The focused window, if it is still on screen in this tab.
      const focused =
        focusedWindowId &&
        document.querySelector(
          `[${WINDOW_ID_ATTRIBUTE}="${CSS.escape(focusedWindowId)}"]`,
        )
          ? windows[focusedWindowId]
          : undefined;

      switch (action) {
        case "help":
          openHelp();
          break;
        case "new-window":
          openCommandLauncher();
          break;
        case "edit-window":
        case "duplicate-window":
          if (!focused) return;
          setEditMode({
            windowId: action === "edit-window" ? focused.id : undefined,
            initialCommand:
              focused.commandString || reconstructCommand(focused),
          });
          openCommandLauncher();
          break;
        case "close-window": {
          if (!focused) return;
          // Press the window's own close button rather than closing: the
          // first press arms its inline confirmation and moves focus onto
          // it, so `k` again or Enter confirms, and Escape, moving away or
          // its timeout cancels — one confirmation, however it was started.
          const button = visibleWindows()
            .find((w) => w.id === focused.id)
            ?.handle.closest(TILE_SELECTOR)
            ?.querySelector<HTMLElement>(`[${CLOSE_WINDOW_ATTRIBUTE}]`);
          if (!button) return;
          button.focus({ preventScroll: true });
          button.click();
          break;
        }
        case "focus-left":
          if (!moveFocus("left")) return;
          break;
        case "focus-right":
          if (!moveFocus("right")) return;
          break;
        case "focus-up":
          if (!moveFocus("up")) return;
          break;
        case "focus-down":
          if (!moveFocus("down")) return;
          break;
        default: {
          // move-* and resize-*: rearrange the layout around the focused
          // window. Both hand a new tree to `updateLayout`, the same path a
          // drag takes; neither changes the tree's shape.
          if (!focused) return;
          const [verb, direction] = action.split("-") as [string, Direction];
          if (verb === "move") {
            const neighbour = pickWindowInDirection(
              visibleWindows(),
              focused.id,
              direction,
            );
            const next = neighbour
              ? swapLeaves(layout, focused.id, neighbour)
              : layout;
            if (next !== layout) updateLayout(next);
          } else {
            const next = resizeLeaf(layout, focused.id, direction);
            if (next !== layout) updateLayout(next);
          }
          break;
        }
      }
      // Ours: keep "n"/"e" out of the launcher input that is about to take
      // focus, and Cmd+Left/Right off the browser's history.
      event.preventDefault();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    focusedWindowId,
    windows,
    layout,
    updateLayout,
    setFocusedWindowId,
    setEditMode,
    openCommandLauncher,
    openHelp,
  ]);
}
