// @vitest-environment jsdom
/**
 * The per-viewer keys end to end: a viewer registers actions through
 * `useWindowKeyActions`, and real key events reach it through the global
 * listener only while its window is the focused one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useEffect, useState } from "react";
import { Provider, createStore } from "jotai";
import { focusedWindowIdAtom } from "@/core/window-focus";
import { WindowIdContext } from "@/core/window-id-context";
import {
  runWindowKeyAction,
  type WindowKeyActions,
} from "@/lib/window-key-actions";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";
import { useWindowKeyActions } from "./useWindowKeyActions";

function Viewer({ actions }: { actions: WindowKeyActions }) {
  useWindowKeyActions(actions);
  return null;
}

function Tile({ id, actions }: { id: string; actions?: WindowKeyActions }) {
  return (
    <div className="mosaic-window">
      <div data-window-id={id} tabIndex={-1} data-testid={`handle-${id}`} />
      <button>button in {id}</button>
      <input aria-label={`field in ${id}`} />
      <span role="slider" tabIndex={0} aria-label={`slider in ${id}`} />
      <WindowIdContext.Provider value={id}>
        {actions && <Viewer actions={actions} />}
      </WindowIdContext.Provider>
    </div>
  );
}

function Harness({
  feed,
  plain = true,
}: {
  feed?: WindowKeyActions;
  plain?: boolean;
}) {
  useKeyboardShortcuts({ openCommandLauncher: noop, openHelp: noop });
  return (
    <>
      {feed && <Tile id="feed" actions={feed} />}
      {plain && <Tile id="plain" />}
    </>
  );
}
const noop = () => {};

const allActions = () => ({
  refresh: vi.fn(),
  info: vi.fn(),
  copy: vi.fn(),
  nextItem: vi.fn(),
  previousItem: vi.fn(),
  openItem: vi.fn(),
  clearItem: vi.fn(),
});

let store: ReturnType<typeof createStore>;
const mount = (props: Parameters<typeof Harness>[0]) =>
  render(
    <Provider store={store}>
      <Harness {...props} />
    </Provider>,
  );
const press = (key: string, target?: Element, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(target ?? document.body, { key, ...init });
const focusWindow = (id: string) =>
  fireEvent.pointerDown(screen.getByTestId(`handle-${id}`));

beforeEach(() => {
  store = createStore();
});
afterEach(() => {
  cleanup();
  localStorage.removeItem("grimoire_v6");
});

describe("per-window keys", () => {
  it("calls the focused window's action for each key and takes the key", () => {
    const feed = allActions();
    mount({ feed });
    focusWindow("feed");

    const keys = {
      r: feed.refresh,
      i: feed.info,
      c: feed.copy,
      ArrowDown: feed.nextItem,
      ArrowUp: feed.previousItem,
      Enter: feed.openItem,
    };
    for (const [key, handler] of Object.entries(keys)) {
      expect(press(key)).toBe(false); // default prevented
      expect(handler).toHaveBeenCalledTimes(1);
    }
  });

  it("Escape clears the selection but stays visible to other listeners", () => {
    const feed = allActions();
    mount({ feed });
    focusWindow("feed");

    expect(press("Escape")).toBe(true);
    expect(feed.clearItem).toHaveBeenCalledTimes(1);
  });

  it("does nothing until a window is focused", () => {
    const feed = allActions();
    mount({ feed });

    expect(press("r")).toBe(true);
    expect(press("ArrowDown")).toBe(true);
    expect(feed.refresh).not.toHaveBeenCalled();
    expect(feed.nextItem).not.toHaveBeenCalled();
  });

  it("leaves the keys alone in a window that registered nothing", () => {
    const feed = allActions();
    mount({ feed });
    focusWindow("plain");

    for (const key of ["r", "i", "c", "ArrowDown", "ArrowUp", "Enter"]) {
      expect(press(key)).toBe(true); // arrows still scroll, Enter activates
    }
    for (const handler of Object.values(feed)) {
      expect(handler).not.toHaveBeenCalled();
    }
  });

  it("leaves the key alone when the viewer lacks or declines the action", () => {
    const copy = vi.fn(() => false as const);
    mount({ feed: { copy } });
    focusWindow("feed");

    expect(press("c")).toBe(true); // declined: nothing selected
    expect(copy).toHaveBeenCalledTimes(1);
    expect(press("r")).toBe(true); // not registered
  });

  it("does nothing while typing in a field", () => {
    const feed = allActions();
    mount({ feed });
    const field = screen.getByLabelText("field in feed");
    act(() => field.focus());

    for (const key of ["r", "i", "c", "ArrowDown", "Enter"]) {
      expect(press(key, field)).toBe(true);
    }
    for (const handler of [feed.refresh, feed.info, feed.copy, feed.nextItem]) {
      expect(handler).not.toHaveBeenCalled();
    }
  });

  it("does nothing while a dialog is open", () => {
    const feed = allActions();
    mount({ feed });
    focusWindow("feed");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);

    press("r");
    press("ArrowDown");
    press("Escape");

    dialog.remove();
    expect(feed.refresh).not.toHaveBeenCalled();
    expect(feed.nextItem).not.toHaveBeenCalled();
    expect(feed.clearItem).not.toHaveBeenCalled();
  });

  it("leaves Enter to a focused button and arrows to a focused slider", () => {
    const feed = allActions();
    mount({ feed });
    focusWindow("feed");

    expect(press("Enter", screen.getByText("button in feed"))).toBe(true);
    expect(press("ArrowDown", screen.getByLabelText("slider in feed"))).toBe(
      true,
    );
    expect(feed.openItem).not.toHaveBeenCalled();
    expect(feed.nextItem).not.toHaveBeenCalled();

    // The same button does not own arrows or letters.
    press("ArrowDown", screen.getByText("button in feed"));
    press("r", screen.getByText("button in feed"));
    expect(feed.nextItem).toHaveBeenCalledTimes(1);
    expect(feed.refresh).toHaveBeenCalledTimes(1);
  });

  it("leaves Cmd/Ctrl combinations to the browser and the window shortcuts", () => {
    const feed = allActions();
    mount({ feed });
    focusWindow("feed");

    press("r", undefined, { metaKey: true });
    press("c", undefined, { ctrlKey: true });
    press("ArrowDown", undefined, { metaKey: true });

    expect(feed.refresh).not.toHaveBeenCalled();
    expect(feed.copy).not.toHaveBeenCalled();
    expect(feed.nextItem).not.toHaveBeenCalled();
  });

  it("always calls the viewer's latest handlers", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = mount({ feed: { refresh: first } });
    focusWindow("feed");
    rerender(
      <Provider store={store}>
        <Harness feed={{ refresh: second }} />
      </Provider>,
    );

    press("r");

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("serves a render's handlers the moment that render is on screen", async () => {
    // A viewer whose state settles outside any act(): what a resolved fetch,
    // a live query or a relay message does in the app. The DOM shows the new
    // state as soon as React commits; the key pressed right then must see it
    // too. Passive effects run in a later task, so a ref written in
    // `useEffect` lags the DOM — and a `r` in that gap hit the previous
    // render's closure, where `loading` was still true. The MutationObserver
    // runs the action from a microtask right after the commit, before any
    // scheduler task gets a turn, so a lagging ref fails this every time.
    function Checker() {
      const [loading, setLoading] = useState(true);
      useWindowKeyActions({ refresh: () => !loading });
      useEffect(() => {
        const timer = setTimeout(() => setLoading(false), 0);
        return () => clearTimeout(timer);
      }, []);
      return <span>{loading ? "Checking" : "Online"}</span>;
    }
    const { container } = render(
      <WindowIdContext.Provider value="feed">
        <Checker />
      </WindowIdContext.Provider>,
    );
    expect(runWindowKeyAction("feed", "refresh")).toBe(false);

    let handledOnCommit: boolean | undefined;
    const observer = new MutationObserver(() => {
      handledOnCommit = runWindowKeyAction("feed", "refresh");
    });
    observer.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    await screen.findByText("Online");
    observer.disconnect();

    expect(handledOnCommit).toBe(true);
  });

  it("stops when the viewer unmounts", () => {
    const feed = allActions();
    const { rerender } = mount({ feed });
    focusWindow("feed");
    act(() => store.set(focusedWindowIdAtom, "feed"));
    rerender(
      <Provider store={store}>
        <Harness />
      </Provider>,
    );

    expect(press("r")).toBe(true);
    expect(feed.refresh).not.toHaveBeenCalled();
  });

  it("registers nothing outside a window", () => {
    const refresh = vi.fn();
    render(
      <Provider store={store}>
        <Viewer actions={{ refresh }} />
        <Harness />
      </Provider>,
    );
    focusWindow("plain");

    press("r");
    expect(refresh).not.toHaveBeenCalled();
  });
});
