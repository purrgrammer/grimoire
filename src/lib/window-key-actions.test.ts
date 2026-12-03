// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShortcutKeyEvent } from "./keyboard-shortcuts";
import {
  matchWindowKey,
  registerWindowKeyActions,
  runWindowKeyAction,
  stepSelection,
  targetOwnsKey,
} from "./window-key-actions";

const key = (k: string, mods: Partial<ShortcutKeyEvent> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("matchWindowKey", () => {
  it("maps the bare keys", () => {
    expect(matchWindowKey(key("r"))).toBe("refresh");
    expect(matchWindowKey(key("i"))).toBe("info");
    expect(matchWindowKey(key("c"))).toBe("copy");
    expect(matchWindowKey(key("ArrowDown"))).toBe("nextItem");
    expect(matchWindowKey(key("ArrowUp"))).toBe("previousItem");
    expect(matchWindowKey(key("Enter"))).toBe("openItem");
    expect(matchWindowKey(key("Escape"))).toBe("clearItem");
  });

  it("matches letters typed with Caps Lock", () => {
    expect(matchWindowKey(key("R"))).toBe("refresh");
  });

  it("leaves reload, copy and the window-focus arrows to their owners", () => {
    for (const mod of ["metaKey", "ctrlKey", "altKey"] as const) {
      for (const k of ["r", "i", "c", "ArrowDown", "ArrowUp", "Enter"]) {
        expect(matchWindowKey(key(k, { [mod]: true }))).toBeNull();
      }
    }
  });

  it("leaves Shift+arrows (text selection) and Shift+Enter alone", () => {
    expect(matchWindowKey(key("ArrowDown", { shiftKey: true }))).toBeNull();
    expect(matchWindowKey(key("Enter", { shiftKey: true }))).toBeNull();
  });

  it("repeats arrows while held, and nothing else", () => {
    expect(matchWindowKey(key("ArrowDown", { repeat: true }))).toBe("nextItem");
    expect(matchWindowKey(key("ArrowUp", { repeat: true }))).toBe(
      "previousItem",
    );
    for (const k of ["r", "i", "c", "Enter", "Escape"]) {
      expect(matchWindowKey(key(k, { repeat: true }))).toBeNull();
    }
  });

  it("ignores IME composition and unrelated keys", () => {
    expect(matchWindowKey(key("r", { isComposing: true }))).toBeNull();
    for (const k of ["x", "ArrowLeft", "ArrowRight", "Tab", " ", "PageDown"]) {
      expect(matchWindowKey(key(k))).toBeNull();
    }
  });
});

describe("targetOwnsKey", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });
  const el = (html: string) => {
    document.body.innerHTML = html;
    return document.getElementById("t")!;
  };

  it.each([
    '<button id="t">x</button>',
    '<a id="t" href="#x">x</a>',
    '<button><span id="t">inside a button</span></button>',
    '<div id="t" role="button"></div>',
    '<div id="t" role="tab"></div>',
    '<details><summary id="t">x</summary></details>',
  ])("Enter belongs to %s", (html) => {
    expect(targetOwnsKey("openItem", el(html))).toBe(true);
  });

  it.each([
    '<div role="tablist"><button id="t" role="tab">x</button></div>',
    '<span id="t" role="slider"></span>',
    '<div role="radiogroup"><button id="t" role="radio">x</button></div>',
    '<video id="t"></video>',
  ])("arrows belong to %s", (html) => {
    expect(targetOwnsKey("nextItem", el(html))).toBe(true);
    expect(targetOwnsKey("previousItem", el(html))).toBe(true);
  });

  it("gives the viewer everything else", () => {
    const plain = el('<div id="t" tabindex="-1"></div>');
    expect(targetOwnsKey("openItem", plain)).toBe(false);
    expect(targetOwnsKey("nextItem", plain)).toBe(false);
    expect(targetOwnsKey("openItem", document.body)).toBe(false);
    expect(targetOwnsKey("openItem", null)).toBe(false);
    // A plain button does not use arrows, and letters are never "owned".
    const button = el('<button id="t">x</button>');
    expect(targetOwnsKey("nextItem", button)).toBe(false);
    expect(targetOwnsKey("refresh", button)).toBe(false);
  });
});

describe("the registry", () => {
  it("runs the named action of the named window only", () => {
    const a = { refresh: vi.fn() };
    const b = { refresh: vi.fn() };
    const offA = registerWindowKeyActions("a", () => a);
    const offB = registerWindowKeyActions("b", () => b);

    expect(runWindowKeyAction("a", "refresh")).toBe(true);
    expect(a.refresh).toHaveBeenCalledTimes(1);
    expect(b.refresh).not.toHaveBeenCalled();

    offA();
    offB();
  });

  it("reports unhandled: no window, no such action, or the action declined", () => {
    const off = registerWindowKeyActions("a", () => ({ copy: () => false }));

    expect(runWindowKeyAction("nobody", "copy")).toBe(false);
    expect(runWindowKeyAction("a", "refresh")).toBe(false);
    expect(runWindowKeyAction("a", "copy")).toBe(false);

    off();
  });

  it("reads the actions at call time", () => {
    let current = { info: vi.fn() };
    const off = registerWindowKeyActions("a", () => current);
    const later = { info: vi.fn() };
    current = later;

    runWindowKeyAction("a", "info");
    expect(later.info).toHaveBeenCalledTimes(1);

    off();
  });

  it("a stale cleanup does not remove a newer registration", () => {
    const offOld = registerWindowKeyActions("a", () => ({}));
    const fresh = { info: vi.fn() };
    const offNew = registerWindowKeyActions("a", () => fresh);

    offOld();
    expect(runWindowKeyAction("a", "info")).toBe(true);

    offNew();
    expect(runWindowKeyAction("a", "info")).toBe(false);
  });
});

describe("stepSelection", () => {
  const ids = ["a", "b", "c"];

  it("starts at the first item, whichever way", () => {
    expect(stepSelection(ids, null, 1)).toBe("a");
    expect(stepSelection(ids, null, -1)).toBe("a");
  });

  it("steps and stops at the ends without wrapping", () => {
    expect(stepSelection(ids, "a", 1)).toBe("b");
    expect(stepSelection(ids, "c", -1)).toBe("b");
    expect(stepSelection(ids, "c", 1)).toBe("c");
    expect(stepSelection(ids, "a", -1)).toBe("a");
  });

  it("restarts when the selected item has left the list", () => {
    expect(stepSelection(ids, "gone", 1)).toBe("a");
  });

  it("selects nothing in an empty list", () => {
    expect(stepSelection([], null, 1)).toBeNull();
    expect(stepSelection([], "a", -1)).toBeNull();
  });
});
