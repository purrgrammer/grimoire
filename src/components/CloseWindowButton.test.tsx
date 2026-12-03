// @vitest-environment jsdom
/**
 * Closing a window takes two activations (issue #18): the X sits next to
 * "More actions" and a window is rebuilt from a typed command, so a single
 * stray click must not be able to destroy one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { CLOSE_CONFIRM_TIMEOUT_MS } from "./CloseWindowButton";
import { WindowToolbar } from "./WindowToolbar";

const closeButton = () => screen.getByRole("button", { name: /close window/i });

describe("window close confirmation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("does not close on the first click, only arms the confirmation", () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} />);

    fireEvent.click(closeButton());

    expect(onClose).not.toHaveBeenCalled();
    expect(closeButton().getAttribute("aria-label")).toBe(
      "Confirm close window",
    );
    expect(closeButton().textContent).toContain("Close?");
    expect(screen.getByRole("status").textContent).not.toBe("");
  });

  it("closes on the second click", () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} />);

    fireEvent.click(closeButton());
    fireEvent.click(closeButton());

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reverts to the plain X when the confirmation is not taken in time", () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} />);

    fireEvent.click(closeButton());
    act(() => {
      vi.advanceTimersByTime(CLOSE_CONFIRM_TIMEOUT_MS - 1);
    });
    expect(closeButton().getAttribute("aria-label")).toBe(
      "Confirm close window",
    );

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(closeButton().getAttribute("aria-label")).toBe("Close window");
    expect(closeButton().textContent).not.toContain("Close?");
    expect(screen.getByRole("status").textContent).toBe("");

    // A click after the revert arms again rather than closing.
    fireEvent.click(closeButton());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the same focused element, so the keyboard can confirm", () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} />);

    const before = closeButton();
    before.focus();
    fireEvent.click(before);

    expect(closeButton()).toBe(before);
    expect(document.activeElement).toBe(before);
  });

  it("disarms on Escape without letting the key travel further", () => {
    const onClose = vi.fn();
    const onOuterKeyDown = vi.fn();
    render(
      <div onKeyDown={onOuterKeyDown}>
        <WindowToolbar onClose={onClose} />
      </div>,
    );

    // Not armed: Escape is not ours.
    fireEvent.keyDown(closeButton(), { key: "Escape" });
    expect(onOuterKeyDown).toHaveBeenCalledTimes(1);

    fireEvent.click(closeButton());
    fireEvent.keyDown(closeButton(), { key: "Escape" });

    expect(onOuterKeyDown).toHaveBeenCalledTimes(1);
    expect(closeButton().getAttribute("aria-label")).toBe("Close window");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("disarms when focus leaves the button", () => {
    const onClose = vi.fn();
    render(<WindowToolbar onClose={onClose} />);

    fireEvent.click(closeButton());
    fireEvent.blur(closeButton());

    expect(closeButton().getAttribute("aria-label")).toBe("Close window");
    expect(onClose).not.toHaveBeenCalled();
  });
});
