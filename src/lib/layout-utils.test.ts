import { describe, it, expect } from "vitest";
import { analyzeLayoutStats, insertWindow } from "./layout-utils";
import {
  makeSplit,
  readLayout,
  toWireLayout,
  type WireLayoutNode,
} from "./layout-tree";
import type { LayoutConfig } from "@/types/app";

// The cases below are written in the v1 binary format every published
// spellbook uses: the input is read into the in-memory tree and the result
// written back, so each expectation also pins the wire output.
const stats = (layout: WireLayoutNode | null) =>
  analyzeLayoutStats(readLayout(layout));
const insert = (
  layout: WireLayoutNode | null,
  windowId: string,
  config: LayoutConfig,
) => toWireLayout(insertWindow(readLayout(layout), windowId, config));

describe("analyzeLayoutStats", () => {
  describe("empty and single window layouts", () => {
    it("should return zeros for null layout", () => {
      const result = stats(null);
      expect(result).toEqual({
        rowSplits: 0,
        columnSplits: 0,
        depth: 0,
        windowCount: 0,
      });
    });

    it("should return single window stats for leaf node", () => {
      const result = stats("window-1");
      expect(result).toEqual({
        rowSplits: 0,
        columnSplits: 0,
        depth: 0,
        windowCount: 1,
      });
    });
  });

  describe("horizontal splits", () => {
    it("should count single horizontal split", () => {
      const layout: WireLayoutNode = {
        direction: "row",
        first: "window-1",
        second: "window-2",
        splitPercentage: 50,
      };
      const result = stats(layout);
      expect(result).toEqual({
        rowSplits: 1,
        columnSplits: 0,
        depth: 1,
        windowCount: 2,
      });
    });

    it("should count nested horizontal splits", () => {
      const layout: WireLayoutNode = {
        direction: "row",
        first: {
          direction: "row",
          first: "window-1",
          second: "window-2",
          splitPercentage: 50,
        },
        second: "window-3",
        splitPercentage: 50,
      };
      const result = stats(layout);
      expect(result).toEqual({
        rowSplits: 2,
        columnSplits: 0,
        depth: 2,
        windowCount: 3,
      });
    });
  });

  describe("vertical splits", () => {
    it("should count single vertical split", () => {
      const layout: WireLayoutNode = {
        direction: "column",
        first: "window-1",
        second: "window-2",
        splitPercentage: 50,
      };
      const result = stats(layout);
      expect(result).toEqual({
        rowSplits: 0,
        columnSplits: 1,
        depth: 1,
        windowCount: 2,
      });
    });

    it("should count nested vertical splits", () => {
      const layout: WireLayoutNode = {
        direction: "column",
        first: {
          direction: "column",
          first: "window-1",
          second: "window-2",
          splitPercentage: 50,
        },
        second: "window-3",
        splitPercentage: 50,
      };
      const result = stats(layout);
      expect(result).toEqual({
        rowSplits: 0,
        columnSplits: 2,
        depth: 2,
        windowCount: 3,
      });
    });
  });

  describe("mixed splits", () => {
    it("should count mixed horizontal and vertical splits", () => {
      const layout: WireLayoutNode = {
        direction: "row",
        first: {
          direction: "column",
          first: "window-1",
          second: "window-2",
          splitPercentage: 50,
        },
        second: "window-3",
        splitPercentage: 50,
      };
      const result = stats(layout);
      expect(result).toEqual({
        rowSplits: 1,
        columnSplits: 1,
        depth: 2,
        windowCount: 3,
      });
    });

    it("should handle complex nested mixed splits", () => {
      // Layout: row split with column split on left and row split on right
      const layout: WireLayoutNode = {
        direction: "row",
        first: {
          direction: "column",
          first: "window-1",
          second: "window-2",
          splitPercentage: 50,
        },
        second: {
          direction: "row",
          first: "window-3",
          second: "window-4",
          splitPercentage: 50,
        },
        splitPercentage: 50,
      };
      const result = stats(layout);
      expect(result).toEqual({
        rowSplits: 2,
        columnSplits: 1,
        depth: 2,
        windowCount: 4,
      });
    });

    it("should handle quad layout (2x2 grid)", () => {
      // Quad layout: row split, each side has column split
      const layout: WireLayoutNode = {
        direction: "row",
        first: {
          direction: "column",
          first: "window-1",
          second: "window-2",
          splitPercentage: 50,
        },
        second: {
          direction: "column",
          first: "window-3",
          second: "window-4",
          splitPercentage: 50,
        },
        splitPercentage: 50,
      };
      const result = stats(layout);
      expect(result).toEqual({
        rowSplits: 1,
        columnSplits: 2,
        depth: 2,
        windowCount: 4,
      });
    });
  });

  describe("depth calculation", () => {
    it("should calculate correct depth for unbalanced tree", () => {
      // Deep on one side, shallow on other
      const layout: WireLayoutNode = {
        direction: "row",
        first: {
          direction: "row",
          first: {
            direction: "row",
            first: "window-1",
            second: "window-2",
            splitPercentage: 50,
          },
          second: "window-3",
          splitPercentage: 50,
        },
        second: "window-4",
        splitPercentage: 50,
      };
      const result = stats(layout);
      expect(result.depth).toBe(3);
      expect(result.windowCount).toBe(4);
    });
  });
});

describe("insertWindow", () => {
  describe("first window insertion", () => {
    it("should return window ID for null layout", () => {
      const config: LayoutConfig = {
        insertionMode: "smart",
        splitPercentage: 50,
        insertionPosition: "second",
      };
      const result = insert(null, "new-window", config);
      expect(result).toBe("new-window");
    });
  });

  describe("row mode insertion", () => {
    it("should create horizontal split in row mode", () => {
      const config: LayoutConfig = {
        insertionMode: "row",
        splitPercentage: 50,
        insertionPosition: "second",
      };
      const result = insert("window-1", "window-2", config);
      expect(result).toEqual({
        direction: "row",
        first: "window-1",
        second: "window-2",
        splitPercentage: 50,
      });
    });

    it("should respect custom split percentage in row mode", () => {
      const config: LayoutConfig = {
        insertionMode: "row",
        splitPercentage: 70,
        insertionPosition: "second",
      };
      const result = insert("window-1", "window-2", config);
      expect(result).toEqual({
        direction: "row",
        first: "window-1",
        second: "window-2",
        splitPercentage: 70,
      });
    });

    it("should place new window on left when position is first", () => {
      const config: LayoutConfig = {
        insertionMode: "row",
        splitPercentage: 50,
        insertionPosition: "first",
      };
      const result = insert("window-1", "window-2", config);
      expect(result).toEqual({
        direction: "row",
        first: "window-2", // New window on left
        second: "window-1",
        splitPercentage: 50,
      });
    });
  });

  describe("column mode insertion", () => {
    it("should create vertical split in column mode", () => {
      const config: LayoutConfig = {
        insertionMode: "column",
        splitPercentage: 50,
        insertionPosition: "second",
      };
      const result = insert("window-1", "window-2", config);
      expect(result).toEqual({
        direction: "column",
        first: "window-1",
        second: "window-2",
        splitPercentage: 50,
      });
    });

    it("should respect custom split percentage in column mode", () => {
      const config: LayoutConfig = {
        insertionMode: "column",
        splitPercentage: 30,
        insertionPosition: "second",
      };
      const result = insert("window-1", "window-2", config);
      expect(result).toEqual({
        direction: "column",
        first: "window-1",
        second: "window-2",
        splitPercentage: 30,
      });
    });

    it("should place new window on top when position is first", () => {
      const config: LayoutConfig = {
        insertionMode: "column",
        splitPercentage: 50,
        insertionPosition: "first",
      };
      const result = insert("window-1", "window-2", config);
      expect(result).toEqual({
        direction: "column",
        first: "window-2", // New window on top
        second: "window-1",
        splitPercentage: 50,
      });
    });
  });

  describe("smart mode insertion", () => {
    it("should use smart direction for single window", () => {
      const config: LayoutConfig = {
        insertionMode: "smart",
        splitPercentage: 50,
        insertionPosition: "second",
      };
      const result = insert("window-1", "window-2", config);
      expect(result).toEqual({
        direction: "row", // Smart defaults to row for first split
        first: "window-1",
        second: "window-2",
        splitPercentage: 50,
      });
    });

    it("should balance horizontal splits by adding vertical", () => {
      // Existing layout: 2 horizontal splits
      const existingLayout: WireLayoutNode = {
        direction: "row",
        first: {
          direction: "row",
          first: "window-1",
          second: "window-2",
          splitPercentage: 50,
        },
        second: "window-3",
        splitPercentage: 50,
      };
      const config: LayoutConfig = {
        insertionMode: "smart",
        splitPercentage: 50,
        insertionPosition: "second",
      };
      const result = insert(existingLayout, "window-4", config);

      // NEW IMPROVED BEHAVIOR: Splits shallowest leaf (window-3 at depth 1)
      // Parent direction is row, so rotates to column for the split
      expect(result).toHaveProperty("direction", "row");

      // window-3 should be replaced with [column: window-3 | window-4]
      const secondNode = (result as any).second;
      expect(secondNode).toHaveProperty("direction", "column");
      expect(secondNode).toHaveProperty("first", "window-3");
      expect(secondNode).toHaveProperty("second", "window-4");
    });

    it("should balance vertical splits by adding horizontal", () => {
      // Existing layout: 2 vertical splits
      const existingLayout: WireLayoutNode = {
        direction: "column",
        first: {
          direction: "column",
          first: "window-1",
          second: "window-2",
          splitPercentage: 50,
        },
        second: "window-3",
        splitPercentage: 50,
      };
      const config: LayoutConfig = {
        insertionMode: "smart",
        splitPercentage: 50,
        insertionPosition: "second",
      };
      const result = insert(existingLayout, "window-4", config);

      // NEW IMPROVED BEHAVIOR: Splits shallowest leaf (window-3 at depth 1)
      // Parent direction is column, so rotates to row for the split
      expect(result).toHaveProperty("direction", "column");

      // window-3 should be replaced with [row: window-3 | window-4]
      const secondNode = (result as any).second;
      expect(secondNode).toHaveProperty("direction", "row");
      expect(secondNode).toHaveProperty("first", "window-3");
      expect(secondNode).toHaveProperty("second", "window-4");
    });
  });

  describe("complex layout insertion", () => {
    it("should handle insertion into complex nested layout", () => {
      // Quad layout (1 row, 2 column splits)
      const quadLayout: WireLayoutNode = {
        direction: "row",
        first: {
          direction: "column",
          first: "window-1",
          second: "window-2",
          splitPercentage: 50,
        },
        second: {
          direction: "column",
          first: "window-3",
          second: "window-4",
          splitPercentage: 50,
        },
        splitPercentage: 50,
      };
      const config: LayoutConfig = {
        insertionMode: "smart",
        splitPercentage: 50,
        insertionPosition: "second",
      };
      const result = insert(quadLayout, "window-5", config);

      // NEW IMPROVED BEHAVIOR: All 4 windows at depth 2 (equal depth)
      // Algorithm picks first shallowest leaf (window-1)
      // Parent is column, so rotates to row for the split
      expect(result).toHaveProperty("direction", "row");

      const firstNode = (result as any).first;
      expect(firstNode).toHaveProperty("direction", "column");

      // window-1 should be replaced with [row: window-1 | window-5]
      const window1Split = firstNode.first;
      expect(window1Split).toHaveProperty("direction", "row");
      expect(window1Split).toHaveProperty("first", "window-1");
      expect(window1Split).toHaveProperty("second", "window-5");
    });
  });

  describe("split percentage edge cases", () => {
    it("should handle minimum split percentage", () => {
      const config: LayoutConfig = {
        insertionMode: "row",
        splitPercentage: 10,
        insertionPosition: "second",
      };
      const result = insert("window-1", "window-2", config);
      expect(result).toHaveProperty("splitPercentage", 10);
    });

    it("should handle maximum split percentage", () => {
      const config: LayoutConfig = {
        insertionMode: "row",
        splitPercentage: 90,
        insertionPosition: "second",
      };
      const result = insert("window-1", "window-2", config);
      expect(result).toHaveProperty("splitPercentage", 90);
    });
  });
});

describe("n-ary layouts (react-mosaic v7)", () => {
  const smart: LayoutConfig = {
    insertionMode: "smart",
    splitPercentage: 50,
    insertionPosition: "second",
  };

  it("counts a three-way split as the two splits it stands for", () => {
    expect(analyzeLayoutStats(makeSplit("row", ["a", "b", "c"]))).toEqual({
      rowSplits: 2,
      columnSplits: 0,
      depth: 1,
      windowCount: 3,
    });
  });

  it("splits the first shallowest leaf of a three-way split", () => {
    const layout = makeSplit("row", ["a", "b", "c"], [20, 30, 50]);
    expect(insertWindow(layout, "d", smart)).toEqual(
      makeSplit(
        "row",
        [makeSplit("column", ["a", "d"], [50, 50]), "b", "c"],
        [20, 30, 50],
      ),
    );
  });

  it("never drops a window when the only leaves sit in a tab group", () => {
    const tabs = { type: "tabs" as const, tabs: ["a", "b"], activeTabIndex: 0 };
    const result = insertWindow(tabs, "c", smart);
    expect(result).toEqual(makeSplit("row", [tabs, "c"], [50, 50]));
  });
});

// ---------------------------------------------------------------------------
// Keyboard move / resize (issue #21)
// ---------------------------------------------------------------------------

import {
  MIN_SPLIT_PERCENTAGE,
  RESIZE_STEP,
  findAllLeaves,
  resizeLeaf,
  swapLeaves,
} from "./layout-utils";
import { layoutLeaves, type LayoutNode, type LayoutSplit } from "./layout-tree";

/** The tree with every share removed: what a move or resize must not touch. */
const shape = (n: LayoutNode | null): unknown =>
  n === null || typeof n === "string"
    ? n
    : n.type === "tabs"
      ? { tabs: n.tabs }
      : { direction: n.direction, children: n.children.map(shape) };

describe("swapLeaves", () => {
  //  +-----+-----+
  //  |     |  b  |
  //  |  a  +-----+   row 60/40, right column 30/70 (read from the v1 wire)
  //  |     |  c  |
  //  +-----+-----+
  const layout = readLayout({
    direction: "row",
    first: "a",
    second: {
      direction: "column",
      first: "b",
      second: "c",
      splitPercentage: 30,
    },
    splitPercentage: 60,
  })!;

  it("swaps two windows and leaves every split as it was", () => {
    const swapped = swapLeaves(layout, "a", "c");
    expect(swapped).toEqual(
      readLayout({
        direction: "row",
        first: "c",
        second: {
          direction: "column",
          first: "b",
          second: "a",
          splitPercentage: 30,
        },
        splitPercentage: 60,
      }),
    );
    // and the wire form is the same tree with the two ids exchanged
    expect(toWireLayout(swapped)).toEqual({
      direction: "row",
      first: "c",
      second: {
        direction: "column",
        first: "b",
        second: "a",
        splitPercentage: 30,
      },
      splitPercentage: 60,
    });
  });

  it("swaps inside a split with more than two panes", () => {
    const wide = makeSplit("row", ["a", "b", "c"], [20, 30, 50]);
    expect(swapLeaves(wide, "a", "c")).toEqual(
      makeSplit("row", ["c", "b", "a"], [20, 30, 50]),
    );
  });

  it("swaps a window that sits in a tab group", () => {
    const tabbed: LayoutNode = makeSplit("row", [
      "a",
      { type: "tabs", tabs: ["b", "c"], activeTabIndex: 1 },
    ]);
    expect(swapLeaves(tabbed, "a", "c")).toEqual(
      makeSplit("row", [
        "c",
        { type: "tabs", tabs: ["b", "a"], activeTabIndex: 1 },
      ]),
    );
  });

  it("keeps the same set of windows", () => {
    const swapped = swapLeaves(layout, "b", "c");
    expect(
      findAllLeaves(swapped)
        .map((l) => l.leafId)
        .sort(),
    ).toEqual(["a", "b", "c"]);
  });

  it("does not mutate its input", () => {
    const before = JSON.stringify(layout);
    swapLeaves(layout, "a", "b");
    expect(JSON.stringify(layout)).toBe(before);
  });

  it("returns the input itself when there is nothing to swap", () => {
    expect(swapLeaves(layout, "a", "a")).toBe(layout);
    expect(swapLeaves(layout, "a", "missing")).toBe(layout);
    expect(swapLeaves(null, "a", "b")).toBeNull();
    expect(swapLeaves("a", "a", "b")).toBe("a");
  });
});

describe("resizeLeaf", () => {
  //  +-----+-----+
  //  |     |  b  |
  //  |  a  +-----+   row 60/40, right column 30/70
  //  |     |  c  |
  //  +-----+-----+
  const layout = readLayout({
    direction: "row",
    first: "a",
    second: {
      direction: "column",
      first: "b",
      second: "c",
      splitPercentage: 30,
    },
    splitPercentage: 60,
  })!;
  const shares = (n: LayoutNode | null) =>
    n !== null && typeof n !== "string" && n.type === "split"
      ? n.splitPercentages
      : undefined;
  const row = (n: LayoutNode | null) => shares(n)?.[0];
  const column = (n: LayoutNode | null) =>
    n !== null && typeof n !== "string" && n.type === "split"
      ? shares(n.children[1])?.[0]
      : undefined;

  it("moves the vertical divider right and left", () => {
    expect(row(resizeLeaf(layout, "a", "right"))).toBe(60 + RESIZE_STEP);
    expect(row(resizeLeaf(layout, "a", "left"))).toBe(60 - RESIZE_STEP);
  });

  it("moves the same divider the same way from either side of it", () => {
    expect(row(resizeLeaf(layout, "b", "right"))).toBe(60 + RESIZE_STEP);
    expect(row(resizeLeaf(layout, "c", "left"))).toBe(60 - RESIZE_STEP);
  });

  it("keeps a two-pane split summing to 100 on the wire", () => {
    const resized = resizeLeaf(layout, "a", "right");
    expect(shares(resized)).toEqual([60 + RESIZE_STEP, 40 - RESIZE_STEP]);
    expect(toWireLayout(resized)).toMatchObject({
      splitPercentage: 60 + RESIZE_STEP,
    });
  });

  it("moves the nearest divider on the arrow's axis only", () => {
    const down = resizeLeaf(layout, "b", "down");
    expect(column(down)).toBe(30 + RESIZE_STEP);
    expect(row(down)).toBe(60);

    const up = resizeLeaf(layout, "c", "up");
    expect(column(up)).toBe(30 - RESIZE_STEP);
    expect(row(up)).toBe(60);
  });

  it("returns the input itself when the window has no divider on that axis", () => {
    expect(resizeLeaf(layout, "a", "down")).toBe(layout);
    expect(resizeLeaf(layout, "a", "up")).toBe(layout);
    expect(resizeLeaf("a", "a", "right")).toBe("a");
    expect(resizeLeaf(layout, "missing", "right")).toBe(layout);
    expect(resizeLeaf(null, "a", "right")).toBeNull();
  });

  it("treats a split with no shares as equal", () => {
    const even = makeSplit("row", ["a", "b"]);
    expect(shares(resizeLeaf(even, "a", "right"))).toEqual([
      50 + RESIZE_STEP,
      50 - RESIZE_STEP,
    ]);
  });

  it("stops at the limits and then returns the input itself", () => {
    let current: LayoutNode | null = layout;
    for (let i = 0; i < 40; i++) current = resizeLeaf(current, "a", "right");
    expect(row(current)).toBe(100 - MIN_SPLIT_PERCENTAGE);
    expect(resizeLeaf(current, "a", "right")).toBe(current);

    for (let i = 0; i < 40; i++) current = resizeLeaf(current, "a", "left");
    expect(row(current)).toBe(MIN_SPLIT_PERCENTAGE);
    expect(resizeLeaf(current, "a", "left")).toBe(current);
  });

  it("changes only the shares: same windows, same shape", () => {
    const resized = resizeLeaf(layout, "c", "up")!;
    expect(shape(resized)).toEqual(shape(layout));
    expect(layoutLeaves(resized)).toEqual(layoutLeaves(layout));
    expect(Object.keys(resized as object).sort()).toEqual(
      Object.keys(layout as object).sort(),
    );
  });

  it("does not mutate its input", () => {
    const before = JSON.stringify(layout);
    resizeLeaf(layout, "b", "down");
    expect(JSON.stringify(layout)).toBe(before);
  });

  describe("in a split with more than two panes", () => {
    // | a 20 | b 30 | c 50 |  (what v7 makes when a window is dropped on an edge)
    const wide = makeSplit("row", ["a", "b", "c"], [20, 30, 50]);

    it("moves the divider on the window's side in that direction", () => {
      // b → right: the b|c divider moves right
      expect(shares(resizeLeaf(wide, "b", "right"))).toEqual([20, 35, 45]);
      // b → left: the a|b divider moves left
      expect(shares(resizeLeaf(wide, "b", "left"))).toEqual([15, 35, 50]);
    });

    it("uses the divider behind the window at either end of the split", () => {
      // c has nothing on its right: the b|c divider moves right, c shrinks
      expect(shares(resizeLeaf(wide, "c", "right"))).toEqual([20, 35, 45]);
      // a has nothing on its left: the a|b divider moves left, a shrinks
      expect(shares(resizeLeaf(wide, "a", "left"))).toEqual([15, 35, 50]);
    });

    it("moves only the two panes either side of the divider", () => {
      const resized = resizeLeaf(wide, "a", "right")!;
      expect(shares(resized)).toEqual([25, 25, 50]);
      expect(shape(resized)).toEqual(shape(wide));
      expect(toWireLayout(resized)).toEqual(
        toWireLayout(makeSplit("row", ["a", "b", "c"], [25, 25, 50])),
      );
    });

    it("clamps each pane beside the divider at the minimum", () => {
      let current: LayoutNode | null = wide;
      for (let i = 0; i < 40; i++) current = resizeLeaf(current, "a", "right");
      // a grew into b until b hit the floor; c is untouched
      expect(shares(current)).toEqual([
        50 - MIN_SPLIT_PERCENTAGE,
        MIN_SPLIT_PERCENTAGE,
        50,
      ]);
      expect(resizeLeaf(current, "a", "right")).toBe(current);
    });

    it("uses equal shares when the split has none", () => {
      const even = makeSplit("row", ["a", "b", "c"]);
      expect(shares(resizeLeaf(even, "a", "right"))?.map(Math.round)).toEqual([
        38, 28, 33,
      ]);
    });

    it("finds the nearest split on the axis through a nested one", () => {
      // column [ row[a,b,c] , d ] — "down" from b moves the column divider
      const nested = makeSplit("column", [wide, "d"], [70, 30]);
      const down = resizeLeaf(nested, "b", "down")!;
      expect(shares(down)).toEqual([75, 25]);
      expect(shape(down)).toEqual(shape(nested));
      expect((down as LayoutSplit).children[0]).toBe(wide);
    });

    it("resizes around a tab group as around a window", () => {
      const tabbed = makeSplit(
        "row",
        ["a", { type: "tabs", tabs: ["b", "c"], activeTabIndex: 0 }],
        [40, 60],
      );
      expect(shares(resizeLeaf(tabbed, "c", "left"))).toEqual([35, 65]);
    });
  });
});
