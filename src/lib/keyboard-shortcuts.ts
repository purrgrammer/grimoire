/**
 * Global keyboard shortcuts (issue #21).
 *
 * Grimoire is mostly a reading surface, so the bulk of the set is single,
 * unmodified letters — no chords to learn and nothing that fights the
 * browser's own Cmd/Ctrl combinations. The price is that a letter must never
 * fire while the user is typing or while a layer (dialog, menu) is open;
 * {@link shouldIgnoreShortcut} is that guard.
 *
 * Everything here is pure so the matching and the geometry are unit-tested;
 * `useKeyboardShortcuts` owns the DOM listener.
 */

export type ShortcutAction =
  | "help"
  | "new-window"
  | "edit-window"
  | "duplicate-window"
  | "close-window"
  | "focus-left"
  | "focus-right"
  | "focus-up"
  | "focus-down"
  | `move-${Direction}`
  | `resize-${Direction}`;

export type Direction = "left" | "right" | "up" | "down";

/** The fields of a `KeyboardEvent` that matching reads. */
export interface ShortcutKeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}

const SINGLE_KEYS: Record<string, ShortcutAction> = {
  "?": "help",
  n: "new-window",
  e: "edit-window",
  d: "duplicate-window",
  k: "close-window",
};

const ARROWS: Record<string, ShortcutAction> = {
  ArrowLeft: "focus-left",
  ArrowRight: "focus-right",
  ArrowUp: "focus-up",
  ArrowDown: "focus-down",
};

/**
 * Map a key press to an action, or `null` when it is not a shortcut.
 *
 * - Letters match only with no Cmd/Ctrl/Alt held, so `Cmd+E`, `Ctrl+D`,
 *   `Alt+N` and friends stay with the browser and the OS.
 * - Arrows match only with Cmd or Ctrl: alone they move focus, with Alt they
 *   move the focused window, with Shift+Alt they resize it. Shift alone is
 *   left to text selection.
 * - A held key (`repeat`) matches arrows — walking across windows — but not
 *   letters, which would otherwise reopen what Escape just closed.
 */
export function matchShortcut(event: ShortcutKeyEvent): ShortcutAction | null {
  if (event.isComposing) return null;

  const mod = event.metaKey || event.ctrlKey;

  if (event.key in ARROWS) {
    if (!mod) return null;
    const focus = ARROWS[event.key];
    if (!event.altKey) return event.shiftKey ? null : focus;
    const direction = focus.slice("focus-".length) as Direction;
    return event.shiftKey ? `resize-${direction}` : `move-${direction}`;
  }

  if (mod || event.altKey || event.repeat) return null;

  // Shift is how most layouts reach "?", and Caps Lock yields "E" for "e".
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return SINGLE_KEYS[key] ?? null;
}

/** What a shortcut would be typed into instead. */
const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="combobox"], [role="searchbox"]';

/** A layer that owns the keyboard while it is open. */
const LAYER_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]';

/** Whether a key press on `target` is typing: a field, or anything in one. */
export function isEditableTarget(target: EventTarget | null): boolean {
  return (
    !!target &&
    typeof (target as Element).closest === "function" &&
    (target as Element).closest(EDITABLE_SELECTOR) !== null
  );
}

/** Whether a dialog or menu is open — it owns the keyboard until it closes. */
export function hasOpenLayer(doc: Document): boolean {
  return doc.querySelector(LAYER_SELECTOR) !== null;
}

/**
 * Whether a key press belongs to something else: a text field (or anything
 * inside one), or any open dialog or menu — including when focus has fallen
 * out of that layer onto the body.
 */
export function shouldIgnoreShortcut(
  target: EventTarget | null,
  doc: Document,
): boolean {
  return isEditableTarget(target) || hasOpenLayer(doc);
}

/**
 * Whether this press is "Escape out of a field": a bare Escape, typed into a
 * field, with no layer open to claim it. Several windows focus their search
 * box on open, and without a way out the single-key shortcuts would be
 * unreachable from the keyboard.
 */
export function isLeaveFieldKey(
  event: ShortcutKeyEvent,
  target: EventTarget | null,
  doc: Document,
): boolean {
  return (
    event.key === "Escape" &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    !event.isComposing &&
    isEditableTarget(target) &&
    !hasOpenLayer(doc)
  );
}

export interface WindowRect {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Pick the window to focus when moving `direction` from `currentId`.
 *
 * Works on the tiles' on-screen rectangles rather than the layout tree, so it
 * needs no knowledge of how the tree is shaped (which is also a wire format).
 * A candidate must lie wholly past the current tile's edge in that direction.
 * Among those, the ones sharing an edge-span with the current tile win, then
 * the nearest, then the one closest to the current tile's top/left edge — so
 * moving right from a tall tile into a stacked pair lands on the upper one,
 * deterministically.
 *
 * With nothing focused yet, any direction lands on the top-left window.
 * Returns `null` when there is nowhere to go.
 */
export function pickWindowInDirection(
  rects: WindowRect[],
  currentId: string | null,
  direction: Direction,
): string | null {
  if (rects.length === 0) return null;

  const current = rects.find((r) => r.id === currentId);
  if (!current) {
    return [...rects].sort((a, b) => a.top - b.top || a.left - b.left)[0].id;
  }

  // Tiles are separated by a splitter a few px wide; tolerate sub-pixel
  // overlap from fractional layout percentages.
  const EPSILON = 1;
  const horizontal = direction === "left" || direction === "right";

  let best: {
    id: string;
    overlaps: boolean;
    gap: number;
    drift: number;
  } | null = null;

  for (const rect of rects) {
    if (rect.id === current.id) continue;

    let gap: number;
    if (direction === "right") gap = rect.left - current.right;
    else if (direction === "left") gap = current.left - rect.right;
    else if (direction === "down") gap = rect.top - current.bottom;
    else gap = current.top - rect.bottom;
    if (gap < -EPSILON) continue;

    const overlaps = horizontal
      ? rect.top < current.bottom - EPSILON &&
        rect.bottom > current.top + EPSILON
      : rect.left < current.right - EPSILON &&
        rect.right > current.left + EPSILON;
    const drift = horizontal
      ? Math.abs(rect.top - current.top)
      : Math.abs(rect.left - current.left);

    const candidate = { id: rect.id, overlaps, gap, drift };
    if (
      !best ||
      (candidate.overlaps && !best.overlaps) ||
      (candidate.overlaps === best.overlaps &&
        (candidate.gap < best.gap - EPSILON ||
          (Math.abs(candidate.gap - best.gap) <= EPSILON &&
            candidate.drift < best.drift)))
    ) {
      best = candidate;
    }
  }

  return best?.id ?? null;
}

/** Whether the platform's primary modifier is ⌘ rather than Ctrl. */
export function isApplePlatform(
  nav:
    | Pick<Navigator, "platform" | "userAgent">
    | undefined = globalThis.navigator,
): boolean {
  if (!nav) return false;
  return /Mac|iPhone|iPad|iPod/i.test(nav.platform || nav.userAgent || "");
}

export interface ShortcutDoc {
  /** Keys pressed together; `mod` renders as ⌘ or Ctrl. */
  keys: string[];
  description: string;
}

export interface ShortcutGroup {
  title: string;
  shortcuts: ShortcutDoc[];
}

/**
 * The cheat sheet. Lists only what works today, including the shortcuts that
 * predate this module (`mod+K` in AppShell, `mod+1…9` in TabBar).
 */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "General",
    shortcuts: [
      { keys: ["?"], description: "Show keyboard shortcuts" },
      { keys: ["mod", "K"], description: "Open the command launcher" },
      { keys: ["N"], description: "New window" },
      { keys: ["Esc"], description: "Close a dialog, or leave a text field" },
    ],
  },
  {
    title: "Windows",
    shortcuts: [
      {
        keys: ["mod", "←↑↓→"],
        description: "Focus the window in that direction",
      },
      {
        keys: ["alt", "mod", "←↑↓→"],
        description: "Move the focused window that way",
      },
      {
        keys: ["shift", "alt", "mod", "←↑↓→"],
        description: "Resize: move the focused window's divider that way",
      },
      { keys: ["E"], description: "Edit the focused window's command" },
      {
        keys: ["D"],
        description: "Duplicate the focused window, editing its command first",
      },
      {
        keys: ["K"],
        description: "Close the focused window (press twice, or Enter)",
      },
    ],
  },
  {
    title: "Tabs",
    shortcuts: [
      { keys: ["mod", "1…9"], description: "Switch to (or create) a tab" },
    ],
  },
  {
    title: "Inside an event feed (req)",
    shortcuts: [
      { keys: ["↑", "↓"], description: "Select the previous / next event" },
      { keys: ["Enter"], description: "Open the selected event" },
      {
        keys: ["I"],
        description:
          "Selected event's JSON, or the query when none is selected",
      },
      { keys: ["C"], description: "Copy the selected event's ID" },
      { keys: ["R"], description: "Refresh: ask the relays again" },
      { keys: ["Esc"], description: "Clear the selection" },
    ],
  },
];
