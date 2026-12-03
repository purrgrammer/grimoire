/**
 * The workspace layout tree, and the format it travels in.
 *
 * Two shapes exist and must not be confused:
 *
 * - **In memory and in localStorage** a layout is react-mosaic v7's n-ary
 *   tree: a window id, or `{ type: "split", direction, children,
 *   splitPercentages }`. That is what `<Mosaic>` renders and edits.
 * - **On the wire** — kind 30777 spellbook content — a layout is the v1 binary
 *   tree that react-mosaic v6 used: a window id, or `{ direction, first,
 *   second, splitPercentage }`. Every spellbook already on relays uses it, and
 *   other clients may read it, so it is a protocol format (issue #274).
 *
 * `toWireLayout` and `readLayout` are the only crossings between the two.
 *
 * v7 also has a `{ type: "tabs" }` node. The binary format cannot express it,
 * and Grimoire never creates one (its tabs are workspaces, not mosaic tab
 * groups), so `toWireLayout` refuses it rather than inventing a v2 format:
 * publishing tab groups would be a protocol decision, not a refactor.
 */
import type {
  LegacyMosaicNode,
  MosaicDirection,
  MosaicNode,
  MosaicSplitNode,
} from "react-mosaic-component";

/** A layout as the app holds it: react-mosaic v7's n-ary tree. */
export type LayoutNode = MosaicNode<string>;

/** A split in the in-memory layout. */
export type LayoutSplit = MosaicSplitNode<string>;

/** A layout as spellbooks publish it: the v1 (react-mosaic v6) binary tree. */
export type WireLayoutNode = LegacyMosaicNode<string>;

/** A layout node the v1 wire format has no way to express. */
export class LayoutNotRepresentableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LayoutNotRepresentableError";
  }
}

/** A layout read from storage or the wire that is not a valid tree. */
export class InvalidLayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidLayoutError";
  }
}

/**
 * Builds a split. Omitting `splitPercentages` means equal shares, as in
 * react-mosaic; an explicit array is kept as given.
 */
export function makeSplit(
  direction: MosaicDirection,
  children: LayoutNode[],
  splitPercentages?: number[],
): LayoutSplit {
  return splitPercentages === undefined
    ? { type: "split", direction, children }
    : { type: "split", direction, children, splitPercentages };
}

/** A two-pane split where `first` takes `percentage` of the space. */
export function makeBinarySplit(
  direction: MosaicDirection,
  first: LayoutNode,
  second: LayoutNode,
  percentage: number,
): LayoutSplit {
  return makeSplit(direction, [first, second], [percentage, 100 - percentage]);
}

export function isLayoutSplit(
  node: LayoutNode | null | undefined,
): node is LayoutSplit {
  return typeof node === "object" && node !== null && node.type === "split";
}

/**
 * Each child's share of its split, in percent, summing to 100. Missing or
 * unusable percentages fall back to equal shares — the same thing
 * react-mosaic renders for them.
 */
export function splitShares(split: LayoutSplit): number[] {
  const n = split.children.length;
  const given = split.splitPercentages;
  if (
    !given ||
    given.length !== n ||
    !given.every((p) => Number.isFinite(p) && p >= 0)
  ) {
    return Array<number>(n).fill(100 / n);
  }
  const sum = given.reduce((a, b) => a + b, 0);
  if (sum <= 0) return Array<number>(n).fill(100 / n);
  // Already shares: hand them back exactly, so arithmetic on them (a keyboard
  // resize, the wire round trip) does not pick up float noise from `/ sum`.
  if (Math.abs(sum - 100) < 1e-9) return [...given];
  return given.map((p) => (p / sum) * 100);
}

/** The window ids in a layout, depth first, left to right. */
export function layoutLeaves(node: LayoutNode | null): string[] {
  if (node === null) return [];
  if (typeof node === "string") return [node];
  if (node.type === "tabs") return [...node.tabs];
  return node.children.flatMap(layoutLeaves);
}

/** Replaces every window id through `map`; ids it does not hold stay. */
export function mapLayoutIds(
  node: LayoutNode | null,
  map: (id: string) => string,
): LayoutNode | null {
  if (node === null) return null;
  if (typeof node === "string") return map(node);
  if (node.type === "tabs") return { ...node, tabs: node.tabs.map(map) };
  return { ...node, children: node.children.map((c) => mapLayoutIds(c, map)!) };
}

/**
 * Removes a window from the layout. Its split's other children absorb its
 * share in proportion to their own, and a split left with one child collapses
 * into it. Returns the same object when the window is not in the layout.
 */
export function removeLayoutLeaf(
  node: LayoutNode | null,
  windowId: string,
): LayoutNode | null {
  if (node === null) return null;
  if (typeof node === "string") return node === windowId ? null : node;
  if (node.type === "tabs") {
    const index = node.tabs.indexOf(windowId);
    if (index === -1) return node;
    const tabs = node.tabs.filter((t) => t !== windowId);
    if (tabs.length === 0) return null;
    if (tabs.length === 1) return tabs[0];
    const active = node.activeTabIndex;
    return {
      ...node,
      tabs,
      activeTabIndex:
        index < active ? active - 1 : Math.min(active, tabs.length - 1),
    };
  }

  const results = node.children.map((c) => removeLayoutLeaf(c, windowId));
  if (results.every((r, i) => r === node.children[i])) return node;

  const shares = splitShares(node);
  const children: LayoutNode[] = [];
  const kept: number[] = [];
  results.forEach((r, i) => {
    if (r === null) return;
    children.push(r);
    kept.push(shares[i]);
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  if (children.length === node.children.length) return { ...node, children };
  const total = kept.reduce((a, b) => a + b, 0);
  return makeSplit(
    node.direction,
    children,
    kept.map((p) => (p / total) * 100),
  );
}

// ---------------------------------------------------------------------------
// Wire format (v1 binary) <-> in-memory (n-ary)
// ---------------------------------------------------------------------------

/**
 * Serializes a layout to the v1 binary wire format.
 *
 * A two-child split maps one-to-one, keeping its first percentage exactly (and
 * omitting it when the split had none, as v1 did). A split with more children
 * — react-mosaic v7 makes one when a window is dropped on a root edge — has no
 * single binary equivalent, so it nests to the right: the first child takes
 * its share, the rest share the remainder in the same proportions. The panes
 * end up the same size; only the floating-point arithmetic differs.
 *
 * @throws LayoutNotRepresentableError for a tab group, which v1 cannot express.
 */
export function toWireLayout(node: LayoutNode | null): WireLayoutNode | null {
  if (node === null) return null;
  if (typeof node === "string") return node;
  if (node.type === "tabs") {
    throw new LayoutNotRepresentableError(
      "Tab groups cannot be saved in a spellbook: the published layout format has no way to express them",
    );
  }
  const { children, direction } = node;
  if (children.length === 0) return null;
  if (children.length === 1) return toWireLayout(children[0]);

  const first = toWireLayout(children[0]);
  if (children.length === 2) {
    const second = toWireLayout(children[1]);
    // An empty child (a non-normalized tree) leaves its sibling.
    if (first === null) return second;
    if (second === null) return first;
    if (node.splitPercentages === undefined) {
      return { direction, first, second };
    }
    // Carry a pair read from v1 over untouched, so the round trip is exact;
    // anything else (a resize in v7 can leave a sum like 99.99999) is
    // normalized first.
    const [a, b] = node.splitPercentages;
    const pct =
      isPercentage(a) && isPercentage(b) && Math.abs(a + b - 100) < 1e-9
        ? a
        : splitShares(node)[0];
    return { direction, first, second, splitPercentage: pct };
  }

  const shares = splitShares(node);
  const restShares = shares.slice(1);
  const restTotal = restShares.reduce((a, b) => a + b, 0);
  const rest = toWireLayout(
    makeSplit(
      direction,
      children.slice(1),
      restTotal > 0 ? restShares.map((p) => (p / restTotal) * 100) : undefined,
    ),
  );
  if (first === null) return rest;
  if (rest === null) return first;
  return { direction, first, second: rest, splitPercentage: shares[0] };
}

const MAX_LAYOUT_DEPTH = 256;

function isDirection(value: unknown): value is MosaicDirection {
  return value === "row" || value === "column";
}

function isPercentage(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Reads a layout from untrusted JSON — a spellbook from any relay, or state
 * persisted by an older build — into the in-memory n-ary tree.
 *
 * Accepts the v1 binary tree (every published spellbook, and localStorage
 * before schema v11) and the v7 n-ary tree. A binary split becomes a
 * two-child split with its percentage carried over exactly, so
 * `toWireLayout(readLayout(v1))` reproduces `v1`.
 *
 * @throws InvalidLayoutError when `value` is neither.
 */
export function readLayout(value: unknown): LayoutNode | null {
  return read(value, 0);
}

function read(value: unknown, depth: number): LayoutNode | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (depth > MAX_LAYOUT_DEPTH) {
    throw new InvalidLayoutError("Layout is nested too deeply");
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidLayoutError(`Unexpected layout node: ${typeof value}`);
  }
  const node = value as Record<string, unknown>;

  // v1 binary (react-mosaic v6)
  if ("first" in node || "second" in node) {
    if (!isDirection(node.direction)) {
      throw new InvalidLayoutError("Split has no valid direction");
    }
    const first = read(node.first, depth + 1);
    const second = read(node.second, depth + 1);
    if (first === null) return second;
    if (second === null) return first;
    const pct = node.splitPercentage;
    if (pct === undefined || pct === null) {
      return makeSplit(node.direction, [first, second]);
    }
    if (!isPercentage(pct)) {
      throw new InvalidLayoutError("Split percentage is not a number");
    }
    return makeBinarySplit(node.direction, first, second, pct);
  }

  // v7 n-ary
  if (node.type === "split") {
    if (!isDirection(node.direction) || !Array.isArray(node.children)) {
      throw new InvalidLayoutError("Split has no valid direction or children");
    }
    const pcts = node.splitPercentages;
    if (
      pcts !== undefined &&
      (!Array.isArray(pcts) ||
        pcts.length !== node.children.length ||
        !pcts.every(isPercentage))
    ) {
      throw new InvalidLayoutError("Split percentages do not match children");
    }
    const children: LayoutNode[] = [];
    const kept: number[] = [];
    node.children.forEach((c: unknown, i: number) => {
      const child = read(c, depth + 1);
      if (child === null) return;
      children.push(child);
      if (pcts) kept.push((pcts as number[])[i]);
    });
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    return makeSplit(node.direction, children, pcts ? kept : undefined);
  }

  if (node.type === "tabs") {
    const tabs = node.tabs;
    if (!Array.isArray(tabs) || !tabs.every((t) => typeof t === "string")) {
      throw new InvalidLayoutError("Tab group has invalid tabs");
    }
    if (tabs.length === 0) return null;
    if (tabs.length === 1) return tabs[0];
    const active =
      typeof node.activeTabIndex === "number" &&
      Number.isInteger(node.activeTabIndex) &&
      node.activeTabIndex >= 0 &&
      node.activeTabIndex < tabs.length
        ? node.activeTabIndex
        : 0;
    return { type: "tabs", tabs: [...tabs], activeTabIndex: active };
  }

  throw new InvalidLayoutError("Unrecognized layout node");
}

// ---------------------------------------------------------------------------
// Geometry — what the user actually sees, for comparing layouts
// ---------------------------------------------------------------------------

/** A window's rectangle, in percent of the workspace. */
export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The rectangle every window occupies, in percent of the workspace (gutters
 * ignored). Two layouts that render identically have equal rects, whatever
 * their tree shape — which is how the wire round trip is checked.
 */
export function layoutRects(
  node: LayoutNode | null,
  rect: LayoutRect = { x: 0, y: 0, width: 100, height: 100 },
): Map<string, LayoutRect> {
  const out = new Map<string, LayoutRect>();
  const walk = (n: LayoutNode, r: LayoutRect) => {
    if (typeof n === "string") {
      out.set(n, r);
      return;
    }
    if (n.type === "tabs") {
      for (const t of n.tabs) out.set(t, r);
      return;
    }
    const shares = splitShares(n);
    let offset = 0;
    n.children.forEach((child, i) => {
      const f = shares[i] / 100;
      if (n.direction === "row") {
        walk(child, {
          x: r.x + r.width * offset,
          y: r.y,
          width: r.width * f,
          height: r.height,
        });
      } else {
        walk(child, {
          x: r.x,
          y: r.y + r.height * offset,
          width: r.width,
          height: r.height * f,
        });
      }
      offset += f;
    });
  };
  if (node !== null) walk(node, rect);
  return out;
}

/**
 * `readLayout`, but a layout that cannot be read is rebuilt as one row of
 * `windowIds` instead of failing — for loading a spellbook or migrating
 * stored state, where losing the arrangement beats losing the windows.
 */
export function readLayoutOrRebuild(
  value: unknown,
  windowIds: readonly string[],
): LayoutNode | null {
  try {
    return readLayout(value);
  } catch (error) {
    if (!(error instanceof InvalidLayoutError)) throw error;
    console.warn("[Layout] Unreadable layout, rebuilding as a row:", error);
    const ids = windowIds.filter((id) => typeof id === "string");
    if (ids.length === 0) return null;
    if (ids.length === 1) return ids[0];
    return makeSplit("row", [...ids]);
  }
}
