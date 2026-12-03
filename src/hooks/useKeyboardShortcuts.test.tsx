// @vitest-environment jsdom
/**
 * The global shortcut listener (issue #21), driven through real key events
 * against stand-in tiles: a `.mosaic-window` holding the `data-window-id`
 * handle `WindowTile` renders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Provider, createStore } from "jotai";
import { grimoireStateAtom } from "@/core/state";
import { focusedWindowIdAtom } from "@/core/window-focus";
import { commandLauncherEditModeAtom } from "@/core/command-launcher-state";
import { CURRENT_VERSION } from "@/lib/migrations";
import type { GrimoireState, WindowInstance } from "@/types/app";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";

const win = (id: string, commandString: string) =>
  ({ id, appId: "nip", props: {}, commandString }) as unknown as WindowInstance;

function stateWith(...windows: WindowInstance[]): GrimoireState {
  return {
    __version: CURRENT_VERSION,
    windows: Object.fromEntries(windows.map((w) => [w.id, w])),
    activeWorkspaceId: "ws-1",
    layoutConfig: {
      insertionMode: "row",
      splitPercentage: 50,
      insertionPosition: "second",
    },
    workspaces: {
      "ws-1": {
        id: "ws-1",
        number: 1,
        windowIds: windows.map((w) => w.id),
        layout: null,
      },
    },
  };
}

const RECTS: Record<string, [number, number, number, number]> = {
  left: [0, 0, 498, 600],
  right: [502, 0, 1000, 600],
};

function Tile({ id }: { id: string }) {
  const [left, top, right, bottom] = RECTS[id];
  return (
    <div
      className="mosaic-window"
      ref={(el) => {
        if (el) {
          el.getBoundingClientRect = () =>
            ({ left, top, right, bottom }) as DOMRect;
        }
      }}
    >
      <div data-window-id={id} tabIndex={-1} data-testid={`handle-${id}`} />
      <button>body of {id}</button>
      <input aria-label={`field in ${id}`} />
    </div>
  );
}

let store: ReturnType<typeof createStore>;
const openCommandLauncher = vi.fn();
const openHelp = vi.fn();

function Harness({ tiles = ["left", "right"] }: { tiles?: string[] }) {
  useKeyboardShortcuts({ openCommandLauncher, openHelp });
  return (
    <>
      {tiles.map((id) => (
        <Tile key={id} id={id} />
      ))}
    </>
  );
}

const mount = (tiles?: string[]) =>
  render(
    <Provider store={store}>
      <Harness tiles={tiles} />
    </Provider>,
  );

const press = (key: string, init: KeyboardEventInit = {}, target?: Element) =>
  fireEvent.keyDown(target ?? document.body, { key, ...init });

beforeEach(() => {
  store = createStore();
  store.set(
    grimoireStateAtom,
    stateWith(win("left", "nip 01"), win("right", "kinds")),
  );
  openCommandLauncher.mockClear();
  openHelp.mockClear();
});
afterEach(() => {
  cleanup();
  localStorage.removeItem("grimoire_v6");
});

describe("useKeyboardShortcuts", () => {
  it("opens the cheat sheet on ? and the launcher on n", () => {
    mount();

    expect(press("?", { shiftKey: true })).toBe(false); // default prevented
    expect(openHelp).toHaveBeenCalledTimes(1);

    press("n");
    expect(openCommandLauncher).toHaveBeenCalledTimes(1);
    expect(store.get(commandLauncherEditModeAtom)).toBeNull();
  });

  it("does nothing while typing in a field", () => {
    mount();
    const field = screen.getByLabelText("field in left");

    for (const key of ["?", "n", "e", "d"]) {
      expect(press(key, {}, field)).toBe(true); // not prevented: it types
    }
    press("ArrowRight", { metaKey: true }, field);

    expect(openHelp).not.toHaveBeenCalled();
    expect(openCommandLauncher).not.toHaveBeenCalled();
    expect(store.get(commandLauncherEditModeAtom)).toBeNull();
    // Focusing the field still marks its window, but the arrow did not move it.
    expect(store.get(focusedWindowIdAtom)).not.toBe("right");
  });

  it("does nothing while a dialog is open", () => {
    mount();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);

    press("n");
    press("?");

    expect(openCommandLauncher).not.toHaveBeenCalled();
    expect(openHelp).not.toHaveBeenCalled();
    dialog.remove();
  });

  it("leaves a key another handler already took", () => {
    mount();
    const taken = (event: KeyboardEvent) => event.preventDefault();
    document.body.addEventListener("keydown", taken);

    press("n");

    expect(openCommandLauncher).not.toHaveBeenCalled();
    document.body.removeEventListener("keydown", taken);
  });

  it("tracks the window the user clicks or focuses into", () => {
    mount();

    fireEvent.pointerDown(screen.getByText("body of right"));
    expect(store.get(focusedWindowIdAtom)).toBe("right");

    act(() => screen.getByText("body of left").focus());
    expect(store.get(focusedWindowIdAtom)).toBe("left");

    // A press outside any window leaves it where it was.
    fireEvent.pointerDown(document.body);
    expect(store.get(focusedWindowIdAtom)).toBe("left");
  });

  it("edits the focused window with e", () => {
    mount();
    fireEvent.pointerDown(screen.getByText("body of right"));

    press("e");

    expect(store.get(commandLauncherEditModeAtom)).toEqual({
      windowId: "right",
      initialCommand: "kinds",
    });
    expect(openCommandLauncher).toHaveBeenCalledTimes(1);
  });

  it("duplicates with d: same command, no window to replace", () => {
    mount();
    fireEvent.pointerDown(screen.getByText("body of left"));

    press("d");

    expect(store.get(commandLauncherEditModeAtom)).toEqual({
      windowId: undefined,
      initialCommand: "nip 01",
    });
    expect(openCommandLauncher).toHaveBeenCalledTimes(1);
  });

  it("e and d do nothing with no focused window, and leave the key alone", () => {
    mount();

    expect(press("e")).toBe(true);
    expect(press("d")).toBe(true);

    expect(openCommandLauncher).not.toHaveBeenCalled();
  });

  it("e does nothing when the focused window is no longer on screen", () => {
    // e.g. focused in another tab, whose tiles are unmounted.
    mount(["left"]);
    act(() => store.set(focusedWindowIdAtom, "right"));

    press("e");

    expect(openCommandLauncher).not.toHaveBeenCalled();
  });

  it("moves focus between windows with Cmd/Ctrl + arrows", () => {
    mount();

    // Nothing focused: lands on the top-left window.
    expect(press("ArrowRight", { metaKey: true })).toBe(false);
    expect(store.get(focusedWindowIdAtom)).toBe("left");
    expect(document.activeElement).toBe(screen.getByTestId("handle-left"));

    press("ArrowRight", { ctrlKey: true });
    expect(store.get(focusedWindowIdAtom)).toBe("right");
    expect(document.activeElement).toBe(screen.getByTestId("handle-right"));

    // At the edge: stays, and still does not fall through to the browser,
    // where Cmd+Left/Right are history back/forward.
    expect(press("ArrowRight", { metaKey: true })).toBe(false);
    expect(store.get(focusedWindowIdAtom)).toBe("right");

    press("ArrowLeft", { metaKey: true });
    expect(store.get(focusedWindowIdAtom)).toBe("left");
  });

  it("Escape leaves a field for its window, after which single keys work", () => {
    mount();
    const field = screen.getByLabelText("field in right");
    act(() => field.focus());

    // Not prevented: other Escape listeners still get it.
    expect(press("Escape", {}, field)).toBe(true);

    expect(document.activeElement).toBe(screen.getByTestId("handle-right"));
    press("e", {}, document.activeElement!);
    expect(store.get(commandLauncherEditModeAtom)).toMatchObject({
      windowId: "right",
    });
  });

  it("Escape in a field leaves alone a key its own handler took", () => {
    mount();
    const field = screen.getByLabelText("field in right");
    act(() => field.focus());
    field.addEventListener("keydown", (event) => event.preventDefault());

    press("Escape", {}, field);

    expect(document.activeElement).toBe(field);
  });

  it("leaves Cmd/Ctrl + arrows to the browser where there are no windows", () => {
    mount([]);

    expect(press("ArrowLeft", { metaKey: true })).toBe(true);
    expect(store.get(focusedWindowIdAtom)).toBeNull();
  });

  it("removes its listeners on unmount", () => {
    const { unmount } = mount();
    unmount();

    press("n");
    press("?");

    expect(openCommandLauncher).not.toHaveBeenCalled();
    expect(openHelp).not.toHaveBeenCalled();
  });
});
