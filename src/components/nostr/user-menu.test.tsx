// @vitest-environment jsdom
/**
 * The user menu opens the wallet window, and what it stores as that window's
 * `commandString` is what the toolbar later shows in "Edit command" and puts
 * in the pop-out URL. It stored the label "Wallet" where the command is
 * `wallet` (#287).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider, createStore } from "jotai";
import { grimoireStateAtom } from "@/core/state";
import { CURRENT_VERSION } from "@/lib/migrations";
import { reconstructCommand } from "@/lib/command-reconstructor";
import { manPages } from "@/types/man";
import type { GrimoireState } from "@/types/app";
import UserMenu from "./user-menu";

// No wallet is contacted: the hook that would restore the NWC connection is
// replaced, and the connection below is made of placeholder bytes.
vi.mock("@/hooks/useWallet", () => ({
  useWallet: () => ({
    disconnect: vi.fn(),
    refreshBalance: vi.fn(),
    balance: 21_000,
    connectionStatus: "connected",
  }),
}));

function stateWithWallet(): GrimoireState {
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
    nwcConnection: {
      service: "a".repeat(64),
      relays: ["ws://localhost:1"],
      secret: "b".repeat(64),
    },
  };
}

let store: ReturnType<typeof createStore>;

beforeEach(() => {
  store = createStore();
  store.set(grimoireStateAtom, stateWithWallet());
});
afterEach(() => {
  cleanup();
  localStorage.removeItem("grimoire_v6");
});

describe("opening the wallet from the user menu", () => {
  it("stores the command a user would type, not the menu label", async () => {
    render(
      <Provider store={store}>
        <UserMenu />
      </Provider>,
    );

    const trigger = screen.getByRole("button", { name: "Log in" });
    // Radix opens the menu on pointerdown (jsdom lacks PointerEvent: keyboard).
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /^21\b/ }));

    const windows = Object.values(store.get(grimoireStateAtom).windows);
    expect(windows).toHaveLength(1);
    const [opened] = windows;
    expect(opened.appId).toBe("wallet");

    // Exactly what WindowToolbar's "Edit command" and "Pop out" use.
    const command = opened.commandString || reconstructCommand(opened);
    expect(command).toBe("wallet");
    expect(command).toBe(manPages.wallet.name);
  });
});
