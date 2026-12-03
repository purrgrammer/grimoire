// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll } from "vitest";
import { renderHook, act, render } from "@testing-library/react";
import { forwardRef, useImperativeHandle, type ReactElement } from "react";
import {
  useSuggestionRenderer,
  type SuggestionListHandle,
  type SuggestionListProps,
} from "./useSuggestionRenderer";
import type { SuggestionProps } from "@tiptap/suggestion";

// floating-ui requires layout APIs jsdom lacks
beforeAll(() => {
  const rect = {
    x: 0,
    y: 0,
    bottom: 0,
    height: 0,
    left: 0,
    right: 0,
    top: 0,
    width: 0,
    toJSON: () => ({}),
  };
  HTMLElement.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getClientRects = (() => []) as any;
  document.elementFromPoint = (() => null) as any;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

// Minimal suggestion list component
const MockList = forwardRef<SuggestionListHandle, SuggestionListProps<string>>(
  ({ items }, ref) => {
    useImperativeHandle(ref, () => ({
      onKeyDown: () => false,
    }));
    return <div>{items.join(",")}</div>;
  },
);
MockList.displayName = "MockList";

/**
 * Build the minimal props shape Tiptap passes to onStart/onUpdate/onExit.
 * Cast because the real SuggestionProps also carries floating-ui positioning
 * fields (placement, offset, flip, floatingUi, ...) the hook never reads.
 */
function makeProps(
  items: string[],
  extra: Partial<SuggestionProps<string>> = {},
): SuggestionProps<string> {
  return {
    loading: false,
    items,
    command: vi.fn(),
    clientRect: () => new DOMRect(),
    editor: {} as any,
    range: { from: 0, to: 0 },
    query: "",
    text: "",
    decorationNode: null,
    event: null,
    ...extra,
  } as unknown as SuggestionProps<string>;
}

/** The props the hook hands the list component inside the popover. */
function listProps(portal: ReactElement | null): SuggestionListProps<string> {
  const popover = portal as ReactElement<{
    children: ReactElement<SuggestionListProps<string>>;
  }>;
  return popover.props.children.props;
}

describe("useSuggestionRenderer", () => {
  it("renders portal when suggestion starts with items", () => {
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps(["alice", "bob"]));
    });

    expect(result.current.portal).not.toBeNull();
  });

  it("does not render portal when items array is empty", () => {
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps([]));
    });

    // Empty items → no popup (prevents "No profiles found" flash)
    expect(result.current.portal).toBeNull();
  });

  it("hides portal after onExit", () => {
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps(["alice"]));
    });
    expect(result.current.portal).not.toBeNull();

    act(() => {
      handlers.onExit!(makeProps([]));
    });
    expect(result.current.portal).toBeNull();
  });

  it("ignores stale onUpdate with items after onExit (async race condition)", () => {
    // Reproduce the bug:
    // 1. User types "@alice" → suggestion shows
    // 2. User selects a profile → onExit fires
    // 3. A stale async items() resolves and fires onUpdate → popup must NOT reopen
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps(["alice"]));
    });
    expect(result.current.portal).not.toBeNull();

    // User completes the suggestion
    act(() => {
      handlers.onExit!(makeProps([]));
    });
    expect(result.current.portal).toBeNull();

    // Stale async onUpdate arrives after exit
    act(() => {
      handlers.onUpdate!(makeProps(["bob"]));
    });

    // Portal must remain closed
    expect(result.current.portal).toBeNull();
  });

  it("ignores stale onUpdate with empty items after onExit", () => {
    // Reproduce: Tiptap fires onUpdate([]) before onExit when space is pressed
    // → "No profiles found" must NOT appear
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps(["alice"]));
    });

    act(() => {
      handlers.onExit!(makeProps([]));
    });

    // onUpdate with empty items fires (stale Tiptap cycle)
    act(() => {
      handlers.onUpdate!(makeProps([]));
    });

    expect(result.current.portal).toBeNull();
  });

  it("updates items while suggestion is active", () => {
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps(["alice"]));
    });
    expect(result.current.portal).not.toBeNull();

    // User keeps typing → items are refined
    act(() => {
      handlers.onUpdate!(makeProps(["alice-updated"]));
    });
    expect(result.current.portal).not.toBeNull();
  });

  it("hides portal when onUpdate delivers empty items during active session", () => {
    // When user's query genuinely yields no results, hide the popup
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps(["alice"]));
    });
    expect(result.current.portal).not.toBeNull();

    act(() => {
      handlers.onUpdate!(makeProps([]));
    });

    // No items → hide the popup (cleaner than showing "No results")
    expect(result.current.portal).toBeNull();
  });

  it("keeps the list up while the next lookup is in flight", () => {
    // Tiptap's order for one keystroke: onUpdate({ items: [], loading: true })
    // at once, then onUpdate({ items, loading: false }) when items() resolves.
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps(["alice", "albert"]));
    });
    const before = result.current.portal;

    act(() => {
      handlers.onUpdate!(makeProps([], { loading: true }));
    });

    // The popover must not unmount between the two halves of a keystroke
    expect(result.current.portal).not.toBeNull();
    expect(listProps(result.current.portal).items).toEqual(
      listProps(before).items,
    );

    act(() => {
      handlers.onUpdate!(makeProps(["alice"]));
    });
    expect(listProps(result.current.portal).items).toEqual(["alice"]);
  });

  it("hands the list the newest command while a lookup is in flight", () => {
    // The command closes over the range of the text typed so far. A pick made
    // between the two halves of a keystroke has to replace ALL of it, or the
    // last character typed is left behind next to the mention.
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps(["alice"]));
    });

    const fresh = vi.fn();
    act(() => {
      handlers.onUpdate!(makeProps([], { loading: true, command: fresh }));
    });

    expect(listProps(result.current.portal).command).toBe(fresh);
  });

  it("still hides when a finished lookup found nothing", () => {
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    act(() => {
      handlers.onStart!(makeProps(["alice"]));
    });
    act(() => {
      handlers.onUpdate!(makeProps([], { loading: true }));
    });
    act(() => {
      handlers.onUpdate!(makeProps([], { loading: false }));
    });

    expect(result.current.portal).toBeNull();
  });

  it("does not let a press on the popover take focus from the editor", () => {
    // A press that moves focus blurs the editor: on a phone the keyboard
    // drops and the IME commits its composition before the pick is applied.
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();
    act(() => {
      handlers.onStart!(makeProps(["alice"]));
    });

    const { baseElement, unmount } = render(result.current.portal);
    const row = Array.from(baseElement.querySelectorAll("div")).find(
      (el) => el.textContent === "alice" && el.children.length === 0,
    )!;
    const press = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      row.dispatchEvent(press);
    });

    expect(press.defaultPrevented).toBe(true);
    unmount();
  });

  it("allows a new suggestion session after a previous one exits", () => {
    const { result } = renderHook(() => useSuggestionRenderer(MockList as any));
    const handlers = result.current.render();

    // First session
    act(() => {
      handlers.onStart!(makeProps(["alice"]));
    });
    act(() => {
      handlers.onExit!(makeProps([]));
    });
    expect(result.current.portal).toBeNull();

    // Second session — user types @ again
    const handlers2 = result.current.render();
    act(() => {
      handlers2.onStart!(makeProps(["bob"]));
    });
    expect(result.current.portal).not.toBeNull();
  });
});
