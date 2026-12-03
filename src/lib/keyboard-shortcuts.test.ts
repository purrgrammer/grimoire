// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  SHORTCUT_GROUPS,
  isApplePlatform,
  isLeaveFieldKey,
  matchShortcut,
  pickWindowInDirection,
  shouldIgnoreShortcut,
  type ShortcutKeyEvent,
  type WindowRect,
} from "./keyboard-shortcuts";

const key = (k: string, mods: Partial<ShortcutKeyEvent> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("matchShortcut", () => {
  it("maps the single keys", () => {
    expect(matchShortcut(key("?", { shiftKey: true }))).toBe("help");
    expect(matchShortcut(key("n"))).toBe("new-window");
    expect(matchShortcut(key("e"))).toBe("edit-window");
    expect(matchShortcut(key("d"))).toBe("duplicate-window");
    expect(matchShortcut(key("k"))).toBe("close-window");
  });

  it("matches letters typed with Caps Lock or Shift", () => {
    expect(matchShortcut(key("E"))).toBe("edit-window");
    expect(matchShortcut(key("N", { shiftKey: true }))).toBe("new-window");
  });

  it("leaves modified letters to the browser and OS", () => {
    // Cmd+N new window, Ctrl+D bookmark, Cmd+E use selection for find, Alt+D
    // address bar …
    for (const mod of ["metaKey", "ctrlKey", "altKey"] as const) {
      for (const k of ["n", "e", "d", "k", "?"]) {
        expect(matchShortcut(key(k, { [mod]: true }))).toBeNull();
      }
    }
  });

  it("does not repeat a letter while it is held", () => {
    expect(matchShortcut(key("n", { repeat: true }))).toBeNull();
    // Held `k` must not arm and confirm a close in one press.
    expect(matchShortcut(key("k", { repeat: true }))).toBeNull();
  });

  it("ignores keys pressed during IME composition", () => {
    expect(matchShortcut(key("e", { isComposing: true }))).toBeNull();
  });

  it("moves focus on Cmd or Ctrl + arrow", () => {
    expect(matchShortcut(key("ArrowLeft", { metaKey: true }))).toBe(
      "focus-left",
    );
    expect(matchShortcut(key("ArrowRight", { ctrlKey: true }))).toBe(
      "focus-right",
    );
    expect(matchShortcut(key("ArrowUp", { metaKey: true }))).toBe("focus-up");
    expect(
      matchShortcut(key("ArrowDown", { metaKey: true, repeat: true })),
    ).toBe("focus-down");
  });

  it("moves the window on Alt + Cmd/Ctrl + arrow", () => {
    expect(
      matchShortcut(key("ArrowLeft", { metaKey: true, altKey: true })),
    ).toBe("move-left");
    expect(
      matchShortcut(key("ArrowDown", { ctrlKey: true, altKey: true })),
    ).toBe("move-down");
  });

  it("resizes on Shift + Alt + Cmd/Ctrl + arrow, and repeats while held", () => {
    const mods = { metaKey: true, altKey: true, shiftKey: true };
    expect(matchShortcut(key("ArrowRight", mods))).toBe("resize-right");
    expect(matchShortcut(key("ArrowUp", { ...mods, repeat: true }))).toBe(
      "resize-up",
    );
    expect(
      matchShortcut(
        key("ArrowLeft", { ctrlKey: true, altKey: true, shiftKey: true }),
      ),
    ).toBe("resize-left");
  });

  it("leaves bare arrows, Alt+arrows and Shift+Cmd+arrows alone", () => {
    // Scrolling, word movement, and select-to-line-end respectively.
    expect(matchShortcut(key("ArrowDown"))).toBeNull();
    expect(matchShortcut(key("ArrowLeft", { altKey: true }))).toBeNull();
    expect(
      matchShortcut(key("ArrowLeft", { altKey: true, shiftKey: true })),
    ).toBeNull();
    expect(
      matchShortcut(key("ArrowLeft", { metaKey: true, shiftKey: true })),
    ).toBeNull();
  });

  it("ignores everything else", () => {
    for (const k of ["j", "x", "Enter", "Escape", "Tab", " ", "1"]) {
      expect(matchShortcut(key(k))).toBeNull();
    }
    // Existing shortcuts keep their own handlers.
    expect(matchShortcut(key("k", { metaKey: true }))).toBeNull();
    expect(matchShortcut(key("1", { metaKey: true }))).toBeNull();
  });
});

describe("shouldIgnoreShortcut", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  const mount = (html: string) => {
    document.body.innerHTML = html;
    return document.getElementById("t")!;
  };

  it("lets a press on the page or a button through", () => {
    expect(shouldIgnoreShortcut(document.body, document)).toBe(false);
    expect(
      shouldIgnoreShortcut(mount('<button id="t">x</button>'), document),
    ).toBe(false);
    expect(shouldIgnoreShortcut(null, document)).toBe(false);
  });

  it.each([
    '<input id="t" />',
    '<input id="t" type="checkbox" />',
    '<textarea id="t"></textarea>',
    '<select id="t"></select>',
    '<div id="t" contenteditable="true"></div>',
    '<div id="t" contenteditable=""></div>',
    '<div contenteditable="true"><p><span id="t">in the editor</span></p></div>',
    '<div id="t" role="textbox"></div>',
    '<button id="t" role="combobox"></button>',
  ])("ignores typing targets: %s", (html) => {
    expect(shouldIgnoreShortcut(mount(html), document)).toBe(true);
  });

  it('does not treat contenteditable="false" as a field', () => {
    expect(
      shouldIgnoreShortcut(
        mount('<div id="t" contenteditable="false"></div>'),
        document,
      ),
    ).toBe(false);
  });

  it.each(["dialog", "alertdialog", "menu"])(
    "ignores everything while a %s is open, wherever focus is",
    (role) => {
      mount(`<button id="t">x</button><div role="${role}"></div>`);
      expect(shouldIgnoreShortcut(document.body, document)).toBe(true);
      expect(shouldIgnoreShortcut(document.getElementById("t"), document)).toBe(
        true,
      );
    },
  );
});

describe("isLeaveFieldKey", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  const field = () => {
    document.body.innerHTML = '<input id="t" /><button id="b">x</button>';
    return document.getElementById("t")!;
  };

  it("is a bare Escape typed into a field", () => {
    expect(isLeaveFieldKey(key("Escape"), field(), document)).toBe(true);
  });

  it("is not Escape anywhere else, or any other key", () => {
    const input = field();
    expect(
      isLeaveFieldKey(key("Escape"), document.getElementById("b"), document),
    ).toBe(false);
    expect(isLeaveFieldKey(key("Escape"), document.body, document)).toBe(false);
    expect(isLeaveFieldKey(key("e"), input, document)).toBe(false);
    expect(
      isLeaveFieldKey(key("Escape", { shiftKey: true }), input, document),
    ).toBe(false);
    expect(
      isLeaveFieldKey(key("Escape", { isComposing: true }), input, document),
    ).toBe(false);
  });

  it("leaves Escape to an open dialog or menu", () => {
    document.body.innerHTML = '<div role="dialog"><input id="t" /></div>';
    expect(
      isLeaveFieldKey(key("Escape"), document.getElementById("t"), document),
    ).toBe(false);
  });
});

describe("pickWindowInDirection", () => {
  const rect = (
    id: string,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): WindowRect => ({ id, left, top, right, bottom });

  //  +-----+-----+
  //  |     |  b  |
  //  |  a  +-----+
  //  |     |  c  |
  //  +-----+-----+
  const split = [
    rect("a", 0, 0, 498, 600),
    rect("b", 502, 0, 1000, 298),
    rect("c", 502, 302, 1000, 600),
  ];

  it("moves across a vertical split", () => {
    expect(pickWindowInDirection(split, "b", "left")).toBe("a");
    expect(pickWindowInDirection(split, "c", "left")).toBe("a");
  });

  it("picks the tile level with the current one's top edge", () => {
    expect(pickWindowInDirection(split, "a", "right")).toBe("b");
  });

  it("moves within a stack", () => {
    expect(pickWindowInDirection(split, "b", "down")).toBe("c");
    expect(pickWindowInDirection(split, "c", "up")).toBe("b");
  });

  it("returns null at an edge", () => {
    expect(pickWindowInDirection(split, "a", "left")).toBeNull();
    expect(pickWindowInDirection(split, "a", "up")).toBeNull();
    expect(pickWindowInDirection(split, "a", "down")).toBeNull();
    expect(pickWindowInDirection(split, "b", "right")).toBeNull();
    expect(pickWindowInDirection(split, "b", "up")).toBeNull();
  });

  it("prefers the nearest of several tiles in a row", () => {
    const row = [
      rect("a", 0, 0, 330, 600),
      rect("b", 334, 0, 664, 600),
      rect("c", 668, 0, 1000, 600),
    ];
    expect(pickWindowInDirection(row, "a", "right")).toBe("b");
    expect(pickWindowInDirection(row, "c", "left")).toBe("b");
    expect(pickWindowInDirection(row, "b", "right")).toBe("c");
  });

  it("prefers a tile that shares the edge over a nearer diagonal one", () => {
    //  +---+---+-------+
    //  | a | x |       |
    //  +---+---+   y   |
    //  |   z   |       |
    //  +-------+-------+
    const rects = [
      rect("a", 0, 0, 248, 298),
      rect("x", 252, 0, 498, 298),
      rect("z", 0, 302, 498, 600),
      rect("y", 502, 0, 1000, 600),
    ];
    expect(pickWindowInDirection(rects, "z", "right")).toBe("y");
    expect(pickWindowInDirection(rects, "z", "up")).toBe("a");
    expect(pickWindowInDirection(rects, "y", "left")).toBe("x");
    expect(pickWindowInDirection(rects, "a", "down")).toBe("z");
  });

  it("tolerates sub-pixel overlap between neighbours", () => {
    const rects = [rect("a", 0, 0, 500.4, 600), rect("b", 500, 0, 1000, 600)];
    expect(pickWindowInDirection(rects, "a", "right")).toBe("b");
    expect(pickWindowInDirection(rects, "b", "left")).toBe("a");
  });

  it("starts at the top-left window when nothing is focused", () => {
    const shuffled = [split[2], split[1], split[0]];
    expect(pickWindowInDirection(shuffled, null, "right")).toBe("a");
    expect(pickWindowInDirection(shuffled, "gone", "up")).toBe("a");
  });

  it("has nowhere to go with no windows or one window", () => {
    expect(pickWindowInDirection([], null, "right")).toBeNull();
    expect(pickWindowInDirection([split[0]], "a", "right")).toBeNull();
  });
});

describe("cheat sheet", () => {
  it("documents every action the matcher can produce", () => {
    const documented = SHORTCUT_GROUPS.flatMap((g) =>
      g.shortcuts.map((s) => s.keys.join("+")),
    );
    expect(documented).toEqual(
      expect.arrayContaining(["?", "N", "E", "D", "K", "mod+←↑↓→"]),
    );
  });

  it("documents moving and resizing", () => {
    const documented = SHORTCUT_GROUPS.flatMap((g) =>
      g.shortcuts.map((s) => s.keys.join("+")),
    );
    expect(documented).toEqual(
      expect.arrayContaining(["alt+mod+←↑↓→", "shift+alt+mod+←↑↓→"]),
    );
  });

  it("labels the modifier per platform", () => {
    expect(isApplePlatform({ platform: "MacIntel", userAgent: "" })).toBe(true);
    expect(isApplePlatform({ platform: "Linux x86_64", userAgent: "" })).toBe(
      false,
    );
    expect(
      isApplePlatform({ platform: "", userAgent: "Mozilla/5.0 (iPhone; …)" }),
    ).toBe(true);
    expect(
      isApplePlatform({
        platform: "Linux armv81",
        userAgent: "Mozilla/5.0 (Linux; Android 14)",
      }),
    ).toBe(false);
  });
});
