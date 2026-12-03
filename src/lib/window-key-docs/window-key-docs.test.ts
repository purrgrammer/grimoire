import { describe, expect, it } from "vitest";
import { manPages } from "@/types/man";
import {
  WINDOW_KEY_DOCS,
  documentedWindowKeyActions,
  windowKeyShortcuts,
} from "./index";

describe("window key docs", () => {
  it("documents only window types a command can open", () => {
    const appIds = new Set(Object.values(manPages).map((page) => page.appId));
    for (const appId of Object.keys(WINDOW_KEY_DOCS)) {
      expect(appIds, appId).toContain(appId);
    }
  });

  it("never documents a window type with nothing in it", () => {
    for (const [appId, docs] of Object.entries(WINDOW_KEY_DOCS)) {
      expect(Object.keys(docs).length, appId).toBeGreaterThan(0);
      // Enter needs a selection to act on.
      if (docs.open) expect(docs.items, appId).toBeTruthy();
    }
  });

  it("lists a window's keys in a fixed order, with Esc only for lists", () => {
    expect(windowKeyShortcuts("req").map((s) => s.keys.join(" "))).toEqual([
      "↑ ↓",
      "Enter",
      "I",
      "C",
      "R",
      "Esc",
    ]);
    expect(windowKeyShortcuts("open").map((s) => s.keys.join(" "))).toEqual([
      "I",
      "C",
    ]);
  });

  it("has nothing for a window type without keys", () => {
    expect(windowKeyShortcuts("no-such-window")).toEqual([]);
    expect(documentedWindowKeyActions("no-such-window")).toEqual([]);
  });

  it("derives the registered actions from the docs", () => {
    expect(documentedWindowKeyActions("open")).toEqual(["copy", "info"]);
    expect(documentedWindowKeyActions("count")).toEqual([
      "clearItem",
      "copy",
      "nextItem",
      "openItem",
      "previousItem",
      "refresh",
    ]);
  });
});
