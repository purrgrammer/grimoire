import type { ShortcutDoc } from "@/lib/keyboard-shortcuts";
import type { WindowKeyAction } from "@/lib/window-key-actions";
import type { WindowKeyDocs } from "./types";
import { FEEDS_KEY_DOCS } from "./feeds";
import { CHAT_KEY_DOCS } from "./chat";
import { LISTS_KEY_DOCS } from "./lists";
import { MISC_KEY_DOCS } from "./misc";

export type { WindowKeyDocs } from "./types";

/**
 * The per-window keys of every window type that has any, by appId. One file
 * per viewer family, so adding a viewer touches only its family's file.
 */
export const WINDOW_KEY_DOCS: Record<string, WindowKeyDocs> = {
  ...FEEDS_KEY_DOCS,
  ...CHAT_KEY_DOCS,
  ...LISTS_KEY_DOCS,
  ...MISC_KEY_DOCS,
};

/** The cheat-sheet rows for one window type; empty when it has no keys. */
export function windowKeyShortcuts(appId: string): ShortcutDoc[] {
  const docs = WINDOW_KEY_DOCS[appId];
  if (!docs) return [];
  const rows: ShortcutDoc[] = [];
  if (docs.items) {
    rows.push({
      keys: ["↑", "↓"],
      description: `Select the previous / next of the ${docs.items}`,
    });
  }
  if (docs.open) rows.push({ keys: ["Enter"], description: docs.open });
  if (docs.info) rows.push({ keys: ["I"], description: docs.info });
  if (docs.copy) rows.push({ keys: ["C"], description: docs.copy });
  if (docs.refresh) rows.push({ keys: ["R"], description: docs.refresh });
  if (docs.items) {
    rows.push({ keys: ["Esc"], description: "Clear the selection" });
  }
  return rows;
}

/**
 * The actions a window type's viewer is documented to register, sorted — what
 * `listWindowKeyActions()` should return for it. Used by the viewer tests.
 */
export function documentedWindowKeyActions(appId: string): WindowKeyAction[] {
  const docs = WINDOW_KEY_DOCS[appId] ?? {};
  const actions: WindowKeyAction[] = [];
  if (docs.items) actions.push("nextItem", "previousItem", "clearItem");
  if (docs.open) actions.push("openItem");
  if (docs.info) actions.push("info");
  if (docs.copy) actions.push("copy");
  if (docs.refresh) actions.push("refresh");
  return actions.sort();
}
