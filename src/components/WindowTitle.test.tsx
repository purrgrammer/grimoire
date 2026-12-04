// @vitest-environment jsdom
/**
 * The focused window (#414) is tracked for the keyboard shortcuts, but draws
 * no marker: the inset top line on its toolbar was removed at the owner's
 * request. The state must survive — the shortcuts and the `?` sheet read it —
 * while the stylesheet attaches nothing to it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Provider, createStore } from "jotai";
import type { ReactNode } from "react";
import { focusedWindowIdAtom, WINDOW_ID_ATTRIBUTE } from "@/core/window-focus";
import type { WindowInstance } from "@/types/app";
import { WindowTile } from "./WindowTitle";

// Stand in for react-mosaic: hand the toolbar back, skip the drag-and-drop.
vi.mock("react-mosaic-component", () => ({
  MosaicWindow: ({
    renderToolbar,
    children,
  }: {
    renderToolbar: () => ReactNode;
    children: ReactNode;
  }) => (
    <div className="mosaic-window">
      {renderToolbar()}
      {children}
    </div>
  ),
}));
// The viewer registry pulls in every app; the tile under test only needs a body.
vi.mock("./WindowRenderer", () => ({
  WindowRenderer: () => <div>body</div>,
}));
vi.mock("./WindowToolbar", () => ({
  WindowToolbar: () => <div data-testid="toolbar-buttons" />,
}));
vi.mock("./DynamicWindowTitle", () => ({
  useDynamicWindowTitle: (w: WindowInstance) => ({ title: w.commandString }),
}));

const win = (id: string): WindowInstance =>
  ({
    id,
    appId: "nip",
    props: {},
    commandString: `nip ${id}`,
  }) as WindowInstance;

function renderTiles(focused: string | null) {
  const store = createStore();
  store.set(focusedWindowIdAtom, focused);
  render(
    <Provider store={store}>
      {["01", "02"].map((id) => (
        <WindowTile
          key={id}
          id={id}
          window={win(id)}
          path={[]}
          onClose={() => {}}
          onEditCommand={() => {}}
        />
      ))}
    </Provider>,
  );
  return store;
}

const toolbar = (id: string) =>
  document.querySelector(
    `.mosaic-window-toolbar[${WINDOW_ID_ATTRIBUTE}="${id}"]`,
  );

afterEach(cleanup);

describe("WindowTile focus", () => {
  it("exposes the focused window's state on its toolbar, and only its", () => {
    renderTiles("02");
    expect(toolbar("02")?.hasAttribute("data-focused")).toBe(true);
    expect(toolbar("01")?.hasAttribute("data-focused")).toBe(false);
    expect(screen.getByText("nip 02")).toBeTruthy();
  });

  it("marks nothing when no window is focused", () => {
    renderTiles(null);
    expect(document.querySelector("[data-focused]")).toBeNull();
  });

  it("draws no line on the focused toolbar", () => {
    // The global stylesheet is the only place the toolbar is styled. No rule
    // may key on the focused state: the inset top line lived in one, and a
    // border, outline or pseudo-element would be the same line by another
    // name. The focus-visible outline the browser draws for keyboard focus is
    // untouched, as nothing here matches `:focus-visible`.
    const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
    const focusedRules = [
      ...css.matchAll(/[^{}]*data-focused[^{}]*\{[^}]*\}/g),
    ];
    expect(focusedRules.map((m) => m[0])).toEqual([]);
    // And the toolbar is still a plain element with no inline style to carry one.
    renderTiles("01");
    expect(toolbar("01")?.getAttribute("style")).toBeNull();
  });
});
