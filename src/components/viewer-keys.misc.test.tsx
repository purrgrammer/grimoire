// @vitest-environment jsdom
/**
 * Which per-window keys the documentation, tool and system windows register
 * (issue #21), and what each one does. Nothing here opens a socket or fetches:
 * the NIP text comes from a replaced hook, everything else is static data.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { nip19 } from "nostr-tools";
import { renderInWindow } from "@/test/window-keys";
import { documentedWindowKeyActions } from "@/lib/window-key-docs";
import { grimoireStateAtom } from "@/core/state";
import { EVENT_KINDS } from "@/constants/kinds";
import { VALID_NIPS } from "@/constants/nips";
import { manPages } from "@/types/man";

const hoisted = vi.hoisted(() => ({
  nip: { content: null as string | null, loading: false, error: null },
  toast: { success: vi.fn(), error: vi.fn() },
}));

// The real hook reads Dexie and fetches from GitHub.
vi.mock("@/hooks/useNip", () => ({ useNip: () => hoisted.nip }));
vi.mock("sonner", () => ({ toast: hoisted.toast }));

import NipsViewer from "./NipsViewer";
import KindsViewer from "./KindsViewer";
import KindRenderer from "./KindRenderer";
import ManPage from "./ManPage";
import EncodeViewer from "./EncodeViewer";
import DecodeViewer from "./DecodeViewer";
import { NipRenderer } from "./NipRenderer";
import { DebugViewer } from "./DebugViewer";

vi.stubGlobal(
  "fetch",
  vi.fn(async () => {
    throw new Error("offline in tests");
  }),
);

const writeText = vi.fn(async (_text: string) => {});
Object.defineProperty(navigator, "clipboard", {
  value: { writeText },
  configurable: true,
});

afterEach(() => {
  cleanup();
  writeText.mockClear();
  hoisted.toast.success.mockClear();
  hoisted.nip = { content: null, loading: false, error: null };
  localStorage.removeItem("grimoire_v6");
});

type View = ReturnType<typeof renderInWindow>;

/** The windows a viewer opened, as `[appId, props]`. */
const opened = (view: View) =>
  Object.values(view.store.get(grimoireStateAtom).windows).map((w) => [
    w.appId,
    w.props,
  ]);

const LIST_ACTIONS = [
  "clearItem",
  "copy",
  "nextItem",
  "openItem",
  "previousItem",
];

// Throwaway keys: 32 bytes of a repeated digit, never used anywhere.
const HEX = "1".repeat(64);
const NPUB = nip19.npubEncode(HEX);
const NSEC = nip19.nsecEncode(new Uint8Array(32).fill(2));

describe("nips (list of NIPs)", () => {
  it("registers navigation, open and copy — no info, no refresh", () => {
    const view = renderInWindow(<NipsViewer />);
    expect(view.actions()).toEqual(LIST_ACTIONS);
    expect(view.actions()).toEqual(documentedWindowKeyActions("nips"));
  });

  it("walks the NIPs, announces them, and Esc clears", () => {
    const view = renderInWindow(<NipsViewer />);
    expect(view.selected()).toBeNull();

    view.press("nextItem");
    expect(view.status()).toBe(`NIP 1 of ${VALID_NIPS.length} selected`);
    expect(view.selected()).toContain("NIP-01");
    view.press("nextItem");
    expect(view.selected()).toContain("NIP-02");
    view.press("previousItem");
    expect(view.selected()).toContain("NIP-01");

    expect(view.press("clearItem")).toBe(true);
    expect(view.selected()).toBeNull();
    expect(view.status()).toBe("");
  });

  it("c copies the selected NIP's name, and declines with none selected", () => {
    const view = renderInWindow(<NipsViewer />);
    expect(view.press("copy")).toBe(false);

    view.press("nextItem");
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("NIP-01");
    expect(hoisted.toast.success).toHaveBeenCalledWith("NIP-01 copied");
  });

  it("Enter opens the selected NIP exactly as clicking its badge does", () => {
    const byKey = renderInWindow(<NipsViewer />);
    expect(byKey.press("openItem")).toBe(false); // nothing selected
    byKey.press("nextItem");
    expect(byKey.press("openItem")).toBe(true);
    const fromKey = opened(byKey);
    cleanup();

    const byClick = renderInWindow(<NipsViewer />);
    fireEvent.click(
      byClick.container.querySelector("[data-keyboard-list] button")!,
    );

    expect(fromKey).toEqual([["nip", { number: "01" }]]);
    expect(opened(byClick)).toEqual(fromKey);
  });

  it("walks the filtered list from the search field, and Enter opens the selection", () => {
    const view = renderInWindow(<NipsViewer />);
    const search = screen.getByPlaceholderText(/search nips/i);

    fireEvent.change(search, { target: { value: "zap" } });
    const rows = view.container.querySelectorAll("[data-keyboard-list] > div");
    expect(rows.length).toBeGreaterThan(1);

    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(view.selected()).toBe(rows[1].textContent);
    expect(view.status()).toBe(`NIP 2 of ${rows.length} selected`);

    fireEvent.keyDown(search, { key: "Enter" });
    const number = /NIP-([0-9A-F]{2})/.exec(rows[1].textContent!)![1];
    expect(opened(view)).toEqual([["nip", { number }]]);
  });

  it("keeps the search field's own Enter: a single match opens", () => {
    const view = renderInWindow(<NipsViewer />);
    const search = screen.getByPlaceholderText(/search nips/i);
    fireEvent.change(search, { target: { value: "Lightning Zaps" } });
    expect(
      view.container.querySelectorAll("[data-keyboard-list] > div").length,
    ).toBe(1);

    fireEvent.keyDown(search, { key: "Enter" });
    expect(opened(view)).toEqual([["nip", { number: "57" }]]);
  });

  it("drops a selection the search has filtered out", () => {
    const view = renderInWindow(<NipsViewer />);
    view.press("nextItem"); // NIP-01
    fireEvent.change(screen.getByPlaceholderText(/search nips/i), {
      target: { value: "Lightning Zaps" },
    });
    expect(view.selected()).toBeNull();
    expect(view.press("copy")).toBe(false);
  });
});

describe("kinds (list of kinds)", () => {
  const kinds = Object.keys(EVENT_KINDS)
    .map(Number)
    .sort((a, b) => a - b);

  it("registers navigation, open and copy — no info, no refresh", () => {
    const view = renderInWindow(<KindsViewer />);
    expect(view.actions()).toEqual(LIST_ACTIONS);
    expect(view.actions()).toEqual(documentedWindowKeyActions("kinds"));
  });

  it("can select, open and clear kind 0", () => {
    const view = renderInWindow(<KindsViewer />);
    view.press("nextItem");
    expect(view.selected()).toContain(String(kinds[0]));
    expect(kinds[0]).toBe(0);
    expect(view.press("clearItem")).toBe(true);
    expect(view.selected()).toBeNull();
  });

  it("walks the kinds and announces them", () => {
    const view = renderInWindow(<KindsViewer />);
    view.press("nextItem");
    view.press("nextItem");
    expect(view.status()).toBe(`Kind 2 of ${kinds.length} selected`);
    expect(view.selected()).toContain(String(kinds[1]));
  });

  it("c copies the selected kind's number", () => {
    const view = renderInWindow(<KindsViewer />);
    expect(view.press("copy")).toBe(false);
    view.press("nextItem");
    view.press("nextItem");
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith(String(kinds[1]));
  });

  it("Enter opens the selected kind as clicking its name does", () => {
    const byKey = renderInWindow(<KindsViewer />);
    byKey.press("nextItem");
    expect(byKey.press("openItem")).toBe(true);
    const fromKey = opened(byKey);
    cleanup();

    const byClick = renderInWindow(<KindsViewer />);
    fireEvent.click(
      byClick.container.querySelector("[data-keyboard-list] button")!,
    );

    expect(fromKey).toEqual([["kind", { number: String(kinds[0]) }]]);
    expect(opened(byClick)).toEqual(fromKey);
  });

  it("walks the filtered list from the search field, and Enter opens the selection", () => {
    const view = renderInWindow(<KindsViewer />);
    const search = screen.getByPlaceholderText(/search kinds/i);
    fireEvent.change(search, { target: { value: "9735" } });

    fireEvent.keyDown(search, { key: "Enter" }); // nothing selected: nothing opens
    expect(opened(view)).toEqual([]);

    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(view.selected()).toContain("9735");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(opened(view)).toEqual([["kind", { number: "9735" }]]);
  });
});

describe("nip (one NIP)", () => {
  it("registers copy only", () => {
    hoisted.nip = {
      content: "# NIP-01\n\nBasic protocol",
      loading: false,
      error: null,
    };
    const view = renderInWindow(<NipRenderer nipId="01" />);
    expect(view.actions()).toEqual(["copy"]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("nip"));
  });

  it("c copies the markdown, as the toolbar button does", () => {
    hoisted.nip = {
      content: "# NIP-01\n\nBasic protocol",
      loading: false,
      error: null,
    };
    const view = renderInWindow(<NipRenderer nipId="01" />);
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("# NIP-01\n\nBasic protocol");
    expect(hoisted.toast.success).toHaveBeenCalledWith(
      "NIP markdown copied to clipboard",
    );
  });

  it("declines while the NIP is still loading", () => {
    hoisted.nip = { content: null, loading: true, error: null };
    const view = renderInWindow(<NipRenderer nipId="01" />);
    expect(view.press("copy")).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("kind (one kind)", () => {
  it("registers copy only", () => {
    const view = renderInWindow(<KindRenderer kind={1} />);
    expect(view.actions()).toEqual(["copy"]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("kind"));
  });

  it("c copies the kind number, documented or not", () => {
    const view = renderInWindow(<KindRenderer kind={1} />);
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("1");
    cleanup();

    const unknown = renderInWindow(<KindRenderer kind={64999} />);
    expect(unknown.press("copy")).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith("64999");
  });

  it("declines when the window was opened without a number", () => {
    const view = renderInWindow(<KindRenderer kind={NaN} />);
    expect(view.press("copy")).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("man (help index and manual pages)", () => {
  const commands = Object.keys(manPages).length;

  it("the help index registers navigation and open — no copy, info or refresh", () => {
    const view = renderInWindow(<ManPage cmd="help" />);
    expect(view.actions()).toEqual([
      "clearItem",
      "nextItem",
      "openItem",
      "previousItem",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("man"));
  });

  it("walks the commands in the order shown", () => {
    const view = renderInWindow(<ManPage cmd="help" />);
    const names = Array.from(
      view.container.querySelectorAll("[data-keyboard-list] button"),
    ).map((b) => b.textContent);
    expect(names.length).toBe(commands);

    view.press("nextItem");
    expect(view.status()).toBe(`Command 1 of ${commands} selected`);
    expect(view.selected()).toContain(names[0]);
    view.press("nextItem");
    expect(view.selected()).toContain(names[1]);
  });

  it("Enter opens the selected command's manual, as clicking it does", async () => {
    const view = renderInWindow(<ManPage cmd="help" />);
    const first = view.container.querySelector(
      "[data-keyboard-list] button",
    )!.textContent;
    view.press("nextItem");
    expect(view.press("openItem")).toBe(true);
    await waitFor(() =>
      expect(opened(view)).toEqual([["man", { cmd: first }]]),
    );
  });

  it("a command's manual page registers nothing", () => {
    const view = renderInWindow(<ManPage cmd="req" />);
    expect(view.actions()).toEqual([]);
    expect(view.press("nextItem")).toBe(false);
  });

  it("shows the KEYS section of a window type in this family", () => {
    renderInWindow(<ManPage cmd="nips" />);
    expect(screen.getByText("KEYS")).toBeTruthy();
    expect(screen.getByText("Open the selected NIP")).toBeTruthy();
  });
});

describe("encode", () => {
  it("registers copy only", () => {
    const view = renderInWindow(<EncodeViewer args={["npub", HEX]} />);
    expect(view.actions()).toEqual(["copy"]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("encode"));
  });

  it("c copies the encoded result", () => {
    const view = renderInWindow(<EncodeViewer args={["npub", HEX]} />);
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith(NPUB);
  });

  it("declines when the arguments did not encode", () => {
    const view = renderInWindow(<EncodeViewer args={["npub", "not-hex"]} />);
    expect(view.press("copy")).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("decode", () => {
  it("registers copy only", () => {
    const view = renderInWindow(<DecodeViewer args={[NPUB]} />);
    expect(view.actions()).toEqual(["copy"]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("decode"));
  });

  it("c copies the identifier", () => {
    const view = renderInWindow(<DecodeViewer args={[NPUB]} />);
    expect(view.press("copy")).toBe(true);
    // What the window shows and its button copies (an npub is re-encoded).
    const shown = view.container.querySelector(".border-accent")!.textContent!;
    expect(writeText).toHaveBeenCalledWith(shown);
    expect(nip19.decode(shown).data).toMatchObject({ pubkey: HEX });
  });

  it("never copies a private key from the keyboard; the button still does", () => {
    const view = renderInWindow(<DecodeViewer args={[NSEC]} />);
    expect(view.press("copy")).toBe(false);
    expect(writeText).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /copy to clipboard/i }));
    expect(writeText).toHaveBeenCalledWith(NSEC);
  });

  it("declines when the input did not decode", () => {
    const view = renderInWindow(<DecodeViewer args={["npub1nonsense"]} />);
    expect(view.press("copy")).toBe(false);
  });
});

describe("debug", () => {
  it("registers copy only, and c copies the application state", () => {
    const view = renderInWindow(<DebugViewer />);
    expect(view.actions()).toEqual(["copy"]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("debug"));

    expect(view.press("copy")).toBe(true);
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual(
      view.store.get(grimoireStateAtom),
    );
  });
});

describe("windows that take no per-window keys", () => {
  // Forms (settings, zap) and sandboxed frames (nsite, app): see misc.ts.
  it.each(["settings", "zap", "nsite", "app"])("%s documents none", (appId) => {
    expect(documentedWindowKeyActions(appId)).toEqual([]);
  });
});
