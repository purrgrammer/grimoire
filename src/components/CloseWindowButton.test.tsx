// @vitest-environment jsdom
/**
 * Closing a window from its toolbar. Off by default, "Confirm before closing
 * a window" (Settings) turns the X from a one-click close into a confirm
 * dialog: the X sits next to "More actions" and a window is rebuilt from a
 * typed command, so some people want a stray click not to be able to destroy
 * one — and the rest want the X to just close.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { settingsManager } from "@/services/settings";
import { WindowToolbar } from "./WindowToolbar";

const closeButton = () => screen.getByRole("button", { name: "Close window" });
const dialog = () => screen.queryByRole("dialog");
// While the dialog is open the toolbar is aria-hidden, so this is unambiguous.
const confirmButton = () =>
  screen.getByRole("button", { name: "Close window" });

beforeEach(() => {
  settingsManager.reset();
});

afterEach(() => {
  cleanup();
  settingsManager.reset();
  localStorage.removeItem("grimoire-settings-v2");
});

describe("closing a window (default: no confirmation)", () => {
  it("closes on the first click", () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} windowName="nip 01" />);

    expect(closeButton().getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(closeButton());

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });
});

describe("closing a window with confirmation on", () => {
  beforeEach(() => {
    act(() => settingsManager.updateSetting("windows", "confirmClose", true));
  });

  it("opens a dialog naming the window instead of closing, focused on Close", () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} windowName="NIP-01: Basics" />);

    const closeButtonBefore = closeButton();
    expect(closeButtonBefore.getAttribute("aria-label")).toBe("Close window");
    expect(closeButtonBefore.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(closeButtonBefore);

    expect(onClose).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    expect(screen.getByRole("heading").textContent).toBe(
      'Close "NIP-01: Basics"?',
    );
    expect(document.activeElement).toBe(confirmButton());
    expect(confirmButton()).not.toBe(closeButtonBefore);
  });

  it("falls back to a generic title without a window name", () => {
    render(<WindowToolbar onClose={() => {}} />);
    fireEvent.click(closeButton());
    expect(screen.getByRole("heading").textContent).toBe("Close this window?");
  });

  it("closes the window on Close", () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} windowName="nip 01" />);

    fireEvent.click(closeButton());
    fireEvent.click(confirmButton());

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the window on Cancel, and returns focus to the X", async () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} windowName="nip 01" />);

    closeButton().focus();
    fireEvent.click(closeButton());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    // Radix hands focus back on a timer.
    await vi.waitFor(() => expect(document.activeElement).toBe(closeButton()));
  });

  it("keeps the window on Escape", async () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} windowName="nip 01" />);

    fireEvent.click(closeButton());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });

    expect(onClose).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(dialog()).toBeNull());
  });

  it("switching the setting off mid-session makes the X close at once again", () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} windowName="nip 01" />);

    act(() => settingsManager.updateSetting("windows", "confirmClose", false));
    fireEvent.click(closeButton());

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });
});
