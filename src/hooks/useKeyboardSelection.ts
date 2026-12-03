import { useCallback, useEffect, useId, useState } from "react";
import { stepSelection, type WindowKeyActions } from "@/lib/window-key-actions";

/**
 * Attributes for the element that shows a keyboard-selected item.
 *
 * `aria-current`, not `aria-selected`: the latter is only valid on option,
 * row, tab and treeitem roles, and giving a feed of events or messages a
 * listbox role would hide the links and buttons inside each row from assistive
 * technology. `aria-current` is valid on any element and says the same thing.
 */
export const SELECTED_ITEM_ATTRIBUTES = {
  "aria-current": "true",
  "data-selected": "",
} as const;

/**
 * How a selected item looks: a tint and a 2px bar on its leading edge, both
 * inside the row's own box, so a one-line row stays one line.
 */
export const SELECTED_ITEM_CLASS =
  "bg-accent/15 shadow-[inset_2px_0_0_hsl(var(--primary))]";

/**
 * Props to spread on an item's own element: nothing when it is not selected.
 * Combine `className` with the element's own through `cn()`.
 */
export function selectedItemProps(selected: boolean): {
  "aria-current"?: "true";
  "data-selected"?: "";
  className?: string;
} {
  return selected
    ? { ...SELECTED_ITEM_ATTRIBUTES, className: SELECTED_ITEM_CLASS }
    : {};
}

interface KeyboardSelectionOptions<T> {
  /** The items in display order. */
  items: readonly T[];
  getId: (item: T) => string;
  /** What Enter does with the selected item. Omit and Enter is left alone. */
  onOpen?: (item: T) => void;
  /**
   * How to bring an item into view. A virtualized list must pass this (its
   * rows may not be mounted). Otherwise the selected row
   * is scrolled into view natively (spread `listProps` on the list).
   */
  scrollToIndex?: (index: number) => void;
  /** What an item is called in the screen-reader announcement. */
  label?: string;
}

/**
 * Keyboard selection over a list, for viewers that opt in to the per-window
 * keys (`useWindowKeyActions`). One place for the rules every list shares:
 *
 * - the selection is held by id, so it stays on its item as the list grows,
 *   and an id that has left the list selects nothing;
 * - ↓/↑ step and stop at the ends; the first press selects the first item;
 * - the selected item is scrolled into view;
 * - `status` is a sentence for a visually hidden `role="status"` element
 *   (`KeyboardSelectionStatus`), since the rows themselves are not focused.
 *
 * Spread `actions` into `useWindowKeyActions({ ...selection.actions, … })`.
 */
export function useKeyboardSelection<T>({
  items,
  getId,
  onOpen,
  scrollToIndex,
  label = "Item",
}: KeyboardSelectionOptions<T>) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The list is found by attribute rather than by ref: viewers spread
  // `listProps` on the element that contains the rows.
  const listId = useId();
  const getSelectedElement = useCallback(
    () =>
      document.querySelector<HTMLElement>(
        `[data-keyboard-list="${CSS.escape(listId)}"] [data-selected]`,
      ),
    [listId],
  );

  const selectedIndex =
    selectedId === null ? -1 : items.findIndex((i) => getId(i) === selectedId);
  const selectedItem = selectedIndex === -1 ? null : items[selectedIndex];

  // Native scrolling for plain lists, after the selected row has rendered.
  useEffect(() => {
    if (scrollToIndex || selectedIndex === -1) return;
    getSelectedElement()?.scrollIntoView?.({ block: "nearest" });
  }, [scrollToIndex, selectedIndex, selectedId, getSelectedElement]);

  const step = (delta: 1 | -1) => {
    const ids = items.map(getId);
    const nextId = stepSelection(
      ids,
      selectedItem ? getId(selectedItem) : null,
      delta,
    );
    if (nextId === null) return false;
    setSelectedId(nextId);
    scrollToIndex?.(ids.indexOf(nextId));
  };

  const actions: Pick<
    WindowKeyActions,
    "nextItem" | "previousItem" | "openItem" | "clearItem"
  > = {
    nextItem: () => step(1),
    previousItem: () => step(-1),
    clearItem: () => {
      if (!selectedItem) return false;
      setSelectedId(null);
    },
    ...(onOpen && {
      openItem: () => {
        if (!selectedItem) return false;
        onOpen(selectedItem);
      },
    }),
  };

  return {
    /** The selected item, or `null`. */
    selectedItem,
    selectedIndex,
    /** Whether the item with this id is the selected one. */
    isSelected: (id: string) => selectedItem !== null && id === selectedId,
    /** Select an item by id, or `null` to clear. */
    select: setSelectedId,
    /**
     * Spread on an element containing the rows: it is where the selected row
     * is looked up, for native scrolling and `getSelectedElement`.
     */
    listProps: { "data-keyboard-list": listId },
    /** The selected row's element, when it is mounted. */
    getSelectedElement,
    actions,
    status: selectedItem
      ? `${label} ${selectedIndex + 1} of ${items.length} selected`
      : "",
  };
}
