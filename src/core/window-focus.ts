import { atom } from "jotai";

/**
 * The window keyboard shortcuts act on (`e` edit, `d` duplicate, Cmd/Ctrl +
 * arrows to move). Follows the pointer and DOM focus — see
 * `useKeyboardShortcuts`.
 *
 * Deliberately not part of `GrimoireState`: it is per-tab, per-session UI
 * focus, not layout, and must not be persisted or published in a spellbook.
 */
export const focusedWindowIdAtom = atom<string | null>(null);

/** Attribute `WindowTile` puts on each window's toolbar, carrying its id. */
export const WINDOW_ID_ATTRIBUTE = "data-window-id";

/**
 * Attribute on a window toolbar's close button, so the `k` shortcut can press
 * the same button a click would — and get the same confirmation.
 */
export const CLOSE_WINDOW_ATTRIBUTE = "data-close-window";
