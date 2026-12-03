/**
 * The per-viewer half of the keyboard shortcuts (issue #21).
 *
 * `r`, `i`, `c`, ↑/↓, Enter and Escape mean something only inside a window —
 * "refresh" is a different thing for a REQ timeline than for a profile — so
 * the global listener does not implement them. A viewer opts in by registering
 * the actions it supports (`useWindowKeyActions`); the listener looks up the
 * focused window's actions and calls the one the key names. A window that
 * registered nothing, or not that action, leaves the key alone: ↑/↓ scroll,
 * Enter activates, exactly as before.
 *
 * Everything here is pure or a plain map, so it is unit-tested without React.
 */
import type { ShortcutKeyEvent } from "./keyboard-shortcuts";

/**
 * What a viewer can offer. Every member is optional, and each returns `false`
 * to say "not this time" (e.g. copy with nothing selected) — the key is then
 * left to the browser as if the action were not registered.
 */
export interface WindowKeyActions {
  /** `r` — ask again, discarding what is shown. */
  refresh?: () => boolean | void;
  /** `i` — information about the selected item, else about the window. */
  info?: () => boolean | void;
  /** `c` — copy the selected item's id. */
  copy?: () => boolean | void;
  /** `↓` — select the next item. */
  nextItem?: () => boolean | void;
  /** `↑` — select the previous item. */
  previousItem?: () => boolean | void;
  /** `Enter` — open the selected item. */
  openItem?: () => boolean | void;
  /** `Esc` — drop the selection. */
  clearItem?: () => boolean | void;
}

export type WindowKeyAction = keyof WindowKeyActions;

const LETTERS: Record<string, WindowKeyAction> = {
  r: "refresh",
  i: "info",
  c: "copy",
};

const KEYS: Record<string, WindowKeyAction> = {
  ArrowDown: "nextItem",
  ArrowUp: "previousItem",
  Enter: "openItem",
  Escape: "clearItem",
};

/**
 * Map a key press to a viewer action, or `null`.
 *
 * Only bare keys: any of Cmd/Ctrl/Alt hands the key back (Cmd+R reload, Cmd+C
 * copy, Cmd+arrows window focus), and Shift is left alone on the non-letter
 * keys (Shift+arrows extends a text selection). A held arrow repeats, to walk
 * a list; nothing else does.
 */
export function matchWindowKey(
  event: ShortcutKeyEvent,
): WindowKeyAction | null {
  if (event.isComposing) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;

  if (event.key in KEYS) {
    if (event.shiftKey) return null;
    const action = KEYS[event.key];
    const walks = action === "nextItem" || action === "previousItem";
    return event.repeat && !walks ? null : action;
  }

  if (event.repeat || event.key.length !== 1) return null;
  return LETTERS[event.key.toLowerCase()] ?? null;
}

/** Controls that use Enter themselves. */
const ACTIVATABLE_SELECTOR =
  'a[href], button, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"]';

/** Controls that use ↑/↓ themselves. */
const ARROW_SELECTOR =
  '[role="tab"], [role="tablist"], [role="slider"], [role="radio"], [role="radiogroup"], [role="option"], [role="listbox"], [role="tree"], [role="grid"], video, audio';

/**
 * Whether the element a key was pressed on has its own use for it, in which
 * case the viewer action must not run: Enter on a focused button presses the
 * button, ↑/↓ on a slider moves the slider. (Text fields and open dialogs are
 * excluded separately, for every shortcut.)
 */
export function targetOwnsKey(
  action: WindowKeyAction,
  target: EventTarget | null,
): boolean {
  if (!target || typeof (target as Element).closest !== "function") {
    return false;
  }
  const element = target as Element;
  if (action === "openItem") {
    return element.closest(ACTIVATABLE_SELECTOR) !== null;
  }
  if (action === "nextItem" || action === "previousItem") {
    return element.closest(ARROW_SELECTOR) !== null;
  }
  return false;
}

/** A getter rather than the object, so a viewer's latest closures are used. */
type ActionsGetter = () => WindowKeyActions;

const registry = new Map<string, ActionsGetter>();

/**
 * Register a window's actions. Returns the function that removes them — and
 * only them: a window re-registering before the old cleanup runs keeps its new
 * entry.
 */
export function registerWindowKeyActions(
  windowId: string,
  getActions: ActionsGetter,
): () => void {
  registry.set(windowId, getActions);
  return () => {
    if (registry.get(windowId) === getActions) registry.delete(windowId);
  };
}

/** The actions a window currently offers. For tests and diagnostics. */
export function listWindowKeyActions(windowId: string): WindowKeyAction[] {
  const actions = registry.get(windowId)?.() ?? {};
  return (Object.keys(actions) as WindowKeyAction[])
    .filter((name) => typeof actions[name] === "function")
    .sort();
}

/**
 * Run `action` for a window. Returns whether it was handled: `false` when the
 * window registered no such action, or the action itself declined.
 */
export function runWindowKeyAction(
  windowId: string,
  action: WindowKeyAction,
): boolean {
  const handler = registry.get(windowId)?.()[action];
  if (!handler) return false;
  return handler() !== false;
}

/**
 * The item to select when stepping through a list by `delta` (+1 next, -1
 * previous). Stops at the ends rather than wrapping — holding ↓ should come to
 * rest on the last item. With nothing selected, or a selection that is no
 * longer in the list, either direction starts at the first item.
 */
export function stepSelection(
  ids: readonly string[],
  currentId: string | null,
  delta: 1 | -1,
): string | null {
  if (ids.length === 0) return null;
  const index = currentId === null ? -1 : ids.indexOf(currentId);
  if (index === -1) return ids[0];
  return ids[Math.min(ids.length - 1, Math.max(0, index + delta))];
}
