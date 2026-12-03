/**
 * Per-window keys (issue #21) for a window that is two things at once: a
 * conversation list beside the conversation it opened.
 *
 * A window has ONE set of key actions, and both halves want ↑/↓. So the keys
 * follow the half the reader used last — a click or a focus in the list gives
 * them to the list, one in the conversation gives them to the messages — the
 * same rule that decides which window has them at all.
 *
 * The conversation keeps registering its own actions, unchanged: it is mounted
 * under a window id derived from the real one, and the list's window forwards
 * a key to that id when the conversation is the half in use. Without the
 * derived id the two would register under one id and whichever mounted last
 * would silently take the other's keys.
 */
import {
  createContext,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useWindowId } from "@/core/window-id-context";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import { selectedItemProps } from "@/hooks/useKeyboardSelection";
import {
  runWindowKeyAction,
  type WindowKeyAction,
  type WindowKeyActions,
} from "@/lib/window-key-actions";

type Pane = "list" | "conversation";

const ACTIONS: WindowKeyAction[] = [
  "refresh",
  "info",
  "copy",
  "nextItem",
  "previousItem",
  "openItem",
  "clearItem",
];

/**
 * Register a list window's keys: `list` while the list is the half in use,
 * the embedded conversation's own otherwise.
 *
 * `listVisible` is false while the list is not on screen (collapsed, or in a
 * sheet on a phone) — the conversation is then the only half there is.
 */
export function useListPaneKeys(list: WindowKeyActions, listVisible: boolean) {
  const windowId = useWindowId();
  const conversationId = windowId ? `${windowId}:conversation` : null;
  // State, not a ref: it changes only when the reader moves between the two
  // halves, and the actions below must be rebuilt with the new answer.
  const [lastUsed, setLastUsed] = useState<Pane>("list");

  const actions: WindowKeyActions = {};
  for (const action of ACTIONS) {
    actions[action] = () => {
      const pane = listVisible ? lastUsed : "conversation";
      if (pane === "conversation") {
        return conversationId !== null
          ? runWindowKeyAction(conversationId, action)
          : false;
      }
      const handler = list[action];
      return handler ? handler() : false;
    };
  }
  useWindowKeyActions(actions);

  const paneProps = (pane: Pane) => ({
    onPointerDownCapture: () => setLastUsed(pane),
    onFocusCapture: () => setLastUsed(pane),
  });

  return {
    /** Spread on the element that holds the list. */
    listPaneProps: paneProps("list"),
    /** Spread on the element that holds the conversation. */
    conversationPaneProps: paneProps("conversation"),
    /**
     * Provide this as the conversation's `WindowIdContext`, so its keys
     * register under an id of their own.
     */
    conversationId,
  };
}

/*
 * Sidebar rows.
 *
 * The browser's sidebar is a tree drawn by four components — sections,
 * conversations, communities, a community's channels — each with its own
 * pinning, muting and folding. Rebuilding that order as data in the parent
 * would be a second copy of all of it, wrong the first time any of them
 * changes. So a row names itself (`useSidebarKeyRow`), and the order ↑/↓ walk
 * is read from the document, which cannot disagree with what is on screen.
 */

const ROW_ATTRIBUTE = "data-key-row";
const SelectedRowContext = createContext<string | null>(null);

/** Tells the rows beneath which one the keyboard selection is on. */
export const SelectedSidebarRow = SelectedRowContext.Provider;

/**
 * Props for a sidebar row's own element: its id for the walk, and the marker
 * when it is the selected one. Merge `className` through `cn()`.
 */
export function useSidebarKeyRow(id: string) {
  const selected = useContext(SelectedRowContext) === id;
  return { [ROW_ATTRIBUTE]: id, ...selectedItemProps(selected) };
}

/**
 * The ids of the rows inside `container`, in document order, kept current as
 * rows mount, unmount and reorder.
 */
export function useSidebarRowIds(container: HTMLElement | null): string[] {
  const joined = useSyncExternalStore(
    (onChange) => {
      if (!container) return () => {};
      const observer = new MutationObserver(onChange);
      observer.observe(container, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [ROW_ATTRIBUTE],
      });
      return () => observer.disconnect();
    },
    () =>
      container
        ? Array.from(
            container.querySelectorAll(`[${ROW_ATTRIBUTE}]`),
            (row) => row.getAttribute(ROW_ATTRIBUTE) ?? "",
          ).join("\n")
        : "",
  );
  return useMemo(() => (joined ? joined.split("\n") : []), [joined]);
}
