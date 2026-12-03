// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { renderInWindow } from "@/test/window-keys";
import { cn } from "@/lib/utils";
import { KeyboardSelectionStatus } from "@/components/KeyboardSelectionStatus";
import { useWindowKeyActions } from "./useWindowKeyActions";
import {
  selectedItemProps,
  useKeyboardSelection,
} from "./useKeyboardSelection";

function List({
  items,
  onOpen,
  scrollToIndex,
}: {
  items: string[];
  onOpen?: (item: string) => void;
  scrollToIndex?: (index: number) => void;
}) {
  const selection = useKeyboardSelection({
    items,
    getId: (item) => item,
    onOpen,
    scrollToIndex,
    label: "Row",
  });
  useWindowKeyActions(selection.actions);
  return (
    <div {...selection.listProps}>
      <KeyboardSelectionStatus status={selection.status} />
      {items.map((item) => {
        const selected = selectedItemProps(selection.isSelected(item));
        return (
          <div
            key={item}
            {...selected}
            className={cn("row", selected.className)}
          >
            {item}
          </div>
        );
      })}
    </div>
  );
}

afterEach(() => {
  cleanup();
  localStorage.removeItem("grimoire_v6");
});

describe("useKeyboardSelection", () => {
  it("registers navigation, and Enter only when there is something to open", () => {
    expect(renderInWindow(<List items={["a"]} />).actions()).toEqual([
      "clearItem",
      "nextItem",
      "previousItem",
    ]);
    cleanup();
    expect(
      renderInWindow(<List items={["a"]} onOpen={() => {}} />).actions(),
    ).toEqual(["clearItem", "nextItem", "openItem", "previousItem"]);
  });

  it("walks the list, stops at the ends and announces the position", () => {
    const view = renderInWindow(<List items={["a", "b", "c"]} />);
    expect(view.selected()).toBeNull();
    expect(view.status()).toBe("");

    view.press("nextItem");
    expect(view.selected()).toBe("a");
    expect(view.status()).toBe("Row 1 of 3 selected");

    view.press("nextItem");
    view.press("nextItem");
    view.press("nextItem");
    expect(view.selected()).toBe("c");
    expect(view.status()).toBe("Row 3 of 3 selected");

    view.press("previousItem");
    expect(view.selected()).toBe("b");
  });

  it("marks exactly one row, with aria-current, and keeps its own classes", () => {
    const view = renderInWindow(<List items={["a", "b"]} />);
    view.press("nextItem");

    const marked = view.container.querySelectorAll("[aria-current='true']");
    expect(marked).toHaveLength(1);
    expect(marked[0].className).toContain("row");
    expect(view.container.querySelectorAll("[data-selected]")).toHaveLength(1);
  });

  it("opens the selected item, and declines with nothing selected", () => {
    const onOpen = vi.fn();
    const view = renderInWindow(<List items={["a", "b"]} onOpen={onOpen} />);

    expect(view.press("openItem")).toBe(false);
    view.press("nextItem");
    expect(view.press("openItem")).toBe(true);
    expect(onOpen).toHaveBeenCalledWith("a");
  });

  it("clears, and declines to clear when nothing is selected", () => {
    const view = renderInWindow(<List items={["a"]} />);
    expect(view.press("clearItem")).toBe(false);
    view.press("nextItem");
    expect(view.press("clearItem")).toBe(true);
    expect(view.selected()).toBeNull();
  });

  it("declines to move in an empty list, leaving the arrows to scroll", () => {
    const view = renderInWindow(<List items={[]} />);
    expect(view.press("nextItem")).toBe(false);
    expect(view.press("previousItem")).toBe(false);
  });

  it("follows its item when the list grows above it", () => {
    const view = renderInWindow(<List items={["a", "b"]} />);
    view.press("nextItem");
    view.press("nextItem");
    expect(view.selected()).toBe("b");

    view.rerender(<List items={["new", "a", "b"]} />);
    expect(view.selected()).toBe("b");
    expect(view.status()).toBe("Row 3 of 3 selected");
  });

  it("selects nothing once its item has left the list, then restarts at the top", () => {
    const view = renderInWindow(<List items={["a", "b"]} />);
    view.press("nextItem");
    view.rerender(<List items={["b", "c"]} />);
    expect(view.selected()).toBeNull();
    expect(view.status()).toBe("");

    view.press("nextItem");
    expect(view.selected()).toBe("b");
  });

  it("scrolls a virtualized list by index instead of natively", () => {
    const scrollToIndex = vi.fn();
    const view = renderInWindow(
      <List items={["a", "b", "c"]} scrollToIndex={scrollToIndex} />,
    );
    view.press("nextItem");
    view.press("nextItem");
    expect(scrollToIndex.mock.calls).toEqual([[0], [1]]);
  });

  it("scrolls a plain list's selected row into view", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const view = renderInWindow(<List items={["a", "b"]} />);
    view.press("nextItem");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });
});
