/**
 * Mount a viewer the way `WindowRenderer` does — inside a window id — so a
 * test can ask which per-window keys it registered and press them.
 */
import type { ReactElement } from "react";
import { act, render } from "@testing-library/react";
import { Provider, createStore } from "jotai";
import { EventStoreProvider } from "applesauce-react/providers";
import { EventStore } from "applesauce-core";
import { grimoireStateAtom } from "@/core/state";
import { WindowIdContext } from "@/core/window-id-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CURRENT_VERSION } from "@/lib/migrations";
import {
  listWindowKeyActions,
  runWindowKeyAction,
  type WindowKeyAction,
} from "@/lib/window-key-actions";
import type { GrimoireState } from "@/types/app";

export function emptyGrimoireState(): GrimoireState {
  return {
    __version: CURRENT_VERSION,
    windows: {},
    activeWorkspaceId: "ws-1",
    layoutConfig: {
      insertionMode: "row",
      splitPercentage: 50,
      insertionPosition: "second",
    },
    workspaces: {
      "ws-1": { id: "ws-1", number: 1, windowIds: [], layout: null },
    },
  };
}

export function renderInWindow(
  ui: ReactElement,
  {
    windowId = "w-test",
    state = emptyGrimoireState(),
  }: { windowId?: string; state?: GrimoireState } = {},
) {
  const store = createStore();
  store.set(grimoireStateAtom, state);
  // A throwaway store per render: a test double, never the app's singleton.
  const eventStore = new EventStore();
  const wrap = (node: ReactElement) => (
    <Provider store={store}>
      <EventStoreProvider eventStore={eventStore}>
        <TooltipProvider>
          <WindowIdContext.Provider value={windowId}>
            {node}
          </WindowIdContext.Provider>
        </TooltipProvider>
      </EventStoreProvider>
    </Provider>
  );
  const view = render(wrap(ui));
  return {
    ...view,
    rerender: (node: ReactElement) => view.rerender(wrap(node)),
    store,
    /** The per-window actions the viewer registered, sorted by name. */
    actions: () => listWindowKeyActions(windowId),
    /** Run one, as the key would. Returns whether it was handled. */
    press: (action: WindowKeyAction) => {
      let handled = false;
      act(() => {
        handled = runWindowKeyAction(windowId, action);
      });
      return handled;
    },
    /** The text of the selected item, or null. */
    selected: () =>
      view.container.querySelector("[data-selected]")?.textContent ?? null,
    /** The screen-reader announcement. */
    status: () =>
      view.container.querySelector("[data-keyboard-selection-status]")
        ?.textContent ?? "",
  };
}
