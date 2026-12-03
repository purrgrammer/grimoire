import { describe, it, expect } from "vitest";
import { convertLegacyToNary } from "react-mosaic-component";
import {
  InvalidLayoutError,
  LayoutNotRepresentableError,
  layoutLeaves,
  layoutRects,
  makeSplit,
  readLayout,
  readLayoutOrRebuild,
  removeLayoutLeaf,
  toWireLayout,
  type LayoutNode,
  type WireLayoutNode,
} from "./layout-tree";
import { BUILT_IN_PRESETS } from "./layout-presets";
import publishedLayouts from "./__fixtures__/published-spellbook-layouts.json";

/**
 * Round-trip tolerance, in percentage points of the workspace's width or
 * height. A split with more than two children becomes nested binary splits
 * whose percentages are recomputed (p / remainder * 100), so window edges can
 * move by floating-point error — about 1e-13 in practice. 1e-6 points is
 * 0.00002px on a 2000px screen: far below anything that renders.
 *
 * The v1 → n-ary → v1 direction needs no tolerance: it is exact.
 */
const TOLERANCE = 1e-6;

/** Deterministic PRNG (mulberry32) so a failure reproduces. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random v1 binary tree, percentages as v6 wrote them (often non-integer). */
function randomWire(rand: () => number, leaves: number, next: () => string) {
  if (leaves === 1) return next();
  const left = 1 + Math.floor(rand() * (leaves - 1));
  const node: Record<string, unknown> = {
    direction: rand() < 0.5 ? "row" : "column",
    first: randomWire(rand, left, next),
    second: randomWire(rand, leaves - left, next),
  };
  const r = rand();
  if (r < 0.2) {
    // no splitPercentage: v1 means 50/50
  } else if (r < 0.5) {
    node.splitPercentage = Math.round(rand() * 80 + 10);
  } else {
    node.splitPercentage = rand() * 100;
  }
  return node as unknown as WireLayoutNode;
}

/** A random n-ary tree, as react-mosaic v7 drops and resizes produce. */
function randomNary(
  rand: () => number,
  leaves: number,
  next: () => string,
): LayoutNode {
  if (leaves === 1) return next();
  const n = Math.min(leaves, 2 + Math.floor(rand() * 4));
  const sizes = Array<number>(n).fill(1);
  for (let i = n; i < leaves; i++) sizes[Math.floor(rand() * n)]++;
  const children = sizes.map((s) => randomNary(rand, s, next));
  const direction = rand() < 0.5 ? "row" : "column";
  if (rand() < 0.2) return makeSplit(direction, children);
  const raw = children.map(() => rand() + 0.05);
  const sum = raw.reduce((a, b) => a + b, 0);
  return makeSplit(
    direction,
    children,
    raw.map((p) => (p / sum) * 100),
  );
}

const ids = () => {
  let i = 0;
  return () => `w${i++}`;
};

function expectSameGeometry(a: LayoutNode | null, b: LayoutNode | null) {
  const ra = layoutRects(a);
  const rb = layoutRects(b);
  expect([...rb.keys()].sort()).toEqual([...ra.keys()].sort());
  for (const [id, r] of ra) {
    const s = rb.get(id)!;
    expect(Math.abs(r.x - s.x)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs(r.y - s.y)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs(r.width - s.width)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs(r.height - s.height)).toBeLessThanOrEqual(TOLERANCE);
  }
}

/**
 * The preset generators as they were before react-mosaic v7, emitting v1
 * binary trees. Freezes the wire output: a spellbook published after the
 * upgrade must be byte-identical to one published before it.
 */
const legacyPresets: Record<string, (w: string[]) => WireLayoutNode> = (() => {
  const chain = (dir: "row" | "column", nodes: WireLayoutNode[]) => {
    const build = (ns: WireLayoutNode[]): WireLayoutNode =>
      ns.length === 1
        ? ns[0]
        : {
            direction: dir,
            first: ns[0],
            second: build(ns.slice(1)),
            splitPercentage: 100 / ns.length,
          };
    return build(nodes);
  };
  return {
    "side-by-side": (w) => chain("row", w),
    "main-sidebar": ([main, ...rest]) =>
      rest.length === 0
        ? main
        : {
            direction: "row",
            first: main,
            second: chain("column", rest),
            splitPercentage: 70,
          },
    grid: (w) => {
      if (w.length === 1) return w[0];
      const cols = Math.ceil(w.length / Math.floor(Math.sqrt(w.length)));
      const rows: WireLayoutNode[] = [];
      for (let i = 0; i < w.length; i += cols) {
        rows.push(chain("row", w.slice(i, i + cols)));
      }
      return chain("column", rows);
    },
  };
})();

describe("layout wire format (v1 binary) round trip", () => {
  describe("v1 → n-ary → v1 is exact", () => {
    it("for every layout in published spellbooks", () => {
      // 165 workspace layouts from the 25 Grimoire spellbooks found on public
      // relays (REQ kind 30777, December 2026), window ids anonymized.
      const layouts = publishedLayouts as unknown as WireLayoutNode[];
      expect(layouts.length).toBeGreaterThan(100);
      for (const v1 of layouts) {
        expect(toWireLayout(readLayout(v1))).toEqual(v1);
        // Byte-identical, so a republished book does not churn.
        expect(JSON.stringify(toWireLayout(readLayout(v1)))).toBe(
          JSON.stringify(v1),
        );
      }
    });

    it("for every preset at 1-16 windows", () => {
      for (const [id, preset] of Object.entries(BUILT_IN_PRESETS)) {
        for (let n = 1; n <= 16; n++) {
          const windows = Array.from({ length: n }, (_, i) => `w${i}`);
          const v1 = legacyPresets[id](windows);
          expect(toWireLayout(readLayout(v1))).toEqual(v1);
          // And the upgraded generator publishes exactly what v6 did.
          expect(toWireLayout(preset.generate(windows))).toEqual(v1);
        }
      }
    });

    it("for 2000 random v1 trees", () => {
      const rand = rng(274);
      for (let i = 0; i < 2000; i++) {
        const v1 = randomWire(rand, 1 + Math.floor(rand() * 12), ids());
        expect(toWireLayout(readLayout(v1))).toEqual(v1);
      }
    });

    it("matches react-mosaic's own legacy conversion", () => {
      const rand = rng(7);
      for (let i = 0; i < 200; i++) {
        const v1 = randomWire(rand, 1 + Math.floor(rand() * 10), ids());
        expect(readLayout(v1)).toEqual(convertLegacyToNary(v1));
      }
    });
  });

  describe("n-ary → v1 → n-ary keeps every window where it was", () => {
    it(`for 2000 random n-ary trees, within ${TOLERANCE} points`, () => {
      const rand = rng(21);
      for (let i = 0; i < 2000; i++) {
        const tree = randomNary(rand, 1 + Math.floor(rand() * 14), ids());
        const back = readLayout(toWireLayout(tree));
        expect(layoutLeaves(back)).toEqual(layoutLeaves(tree));
        expectSameGeometry(tree, back);
        // Stable from here on: a second trip changes nothing.
        expect(readLayout(toWireLayout(back))).toEqual(back);
      }
    });

    it("nests a three-way split to the right with recomputed shares", () => {
      const tree = makeSplit("row", ["a", "b", "c"], [20, 30, 50]);
      expect(toWireLayout(tree)).toEqual({
        direction: "row",
        first: "a",
        second: {
          direction: "row",
          first: "b",
          second: "c",
          splitPercentage: 37.5,
        },
        splitPercentage: 20,
      });
    });

    it("writes equal shares for a split with no percentages", () => {
      const wire = toWireLayout(makeSplit("column", ["a", "b", "c", "d"]));
      expectSameGeometry(
        readLayout(wire),
        makeSplit("column", ["a", "b", "c", "d"], [25, 25, 25, 25]),
      );
    });

    it("keeps a two-way split without percentages free of one, as v1 did", () => {
      expect(toWireLayout(makeSplit("row", ["a", "b"]))).toEqual({
        direction: "row",
        first: "a",
        second: "b",
      });
    });
  });

  it("refuses a tab group rather than inventing a format", () => {
    const tabs: LayoutNode = {
      type: "tabs",
      tabs: ["a", "b"],
      activeTabIndex: 0,
    };
    expect(() => toWireLayout(tabs)).toThrow(LayoutNotRepresentableError);
    expect(() => toWireLayout(makeSplit("row", ["c", tabs]))).toThrow(
      LayoutNotRepresentableError,
    );
  });
});

describe("readLayout", () => {
  it("reads null, a leaf and the v7 shape", () => {
    expect(readLayout(null)).toBeNull();
    expect(readLayout(undefined)).toBeNull();
    expect(readLayout("w")).toBe("w");
    const nary = makeSplit("row", ["a", "b", "c"], [10, 20, 70]);
    expect(readLayout(nary)).toEqual(nary);
  });

  it("collapses empty branches", () => {
    expect(readLayout({ direction: "row", first: "a", second: null })).toBe(
      "a",
    );
    expect(
      readLayout({
        type: "split",
        direction: "row",
        children: [null, "b", "c"],
        splitPercentages: [50, 25, 25],
      }),
    ).toEqual(makeSplit("row", ["b", "c"], [25, 25]));
  });

  it.each([
    ["a number", 5],
    ["an array", ["a"]],
    ["a split without direction", { first: "a", second: "b" }],
    [
      "a non-numeric percentage",
      { direction: "row", first: "a", second: "b", splitPercentage: "50" },
    ],
    [
      "mismatched percentages",
      {
        type: "split",
        direction: "row",
        children: ["a", "b"],
        splitPercentages: [100],
      },
    ],
    ["an unknown node", { kind: "grid" }],
  ])("rejects %s", (_, value) => {
    expect(() => readLayout(value)).toThrow(InvalidLayoutError);
  });

  it("rejects a pathologically deep tree instead of overflowing", () => {
    let node: unknown = "leaf";
    for (let i = 0; i < 1000; i++) {
      node = { direction: "row", first: node, second: `w${i}` };
    }
    expect(() => readLayout(node)).toThrow(InvalidLayoutError);
  });

  it("rebuilds an unreadable layout from the workspace's windows", () => {
    expect(readLayoutOrRebuild({ bogus: true }, ["a", "b", "c"])).toEqual(
      makeSplit("row", ["a", "b", "c"]),
    );
    expect(readLayoutOrRebuild(42, ["a"])).toBe("a");
    expect(readLayoutOrRebuild(42, [])).toBeNull();
  });
});

describe("removeLayoutLeaf", () => {
  it("collapses a binary split into the sibling", () => {
    expect(removeLayoutLeaf(makeSplit("row", ["a", "b"], [30, 70]), "a")).toBe(
      "b",
    );
  });

  it("gives a removed child's share to its siblings in proportion", () => {
    expect(
      removeLayoutLeaf(makeSplit("row", ["a", "b", "c"], [20, 30, 50]), "c"),
    ).toEqual(makeSplit("row", ["a", "b"], [40, 60]));
  });

  it("returns the same tree when the window is not in it", () => {
    const tree = makeSplit("row", ["a", makeSplit("column", ["b", "c"])]);
    expect(removeLayoutLeaf(tree, "zzz")).toBe(tree);
  });

  it("empties the layout when the last window goes", () => {
    expect(removeLayoutLeaf("a", "a")).toBeNull();
  });
});
