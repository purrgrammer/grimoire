import type { LayoutConfig } from "@/types/app";
import { makeBinarySplit, type LayoutNode } from "./layout-tree";

/**
 * Statistics about the layout tree structure
 */
export interface LayoutStats {
  /** Number of horizontal splits in the tree */
  rowSplits: number;
  /** Number of vertical splits in the tree */
  columnSplits: number;
  /** Maximum depth of the tree */
  depth: number;
  /** Total number of windows (leaf nodes) */
  windowCount: number;
}

/**
 * Information about a leaf node in the layout tree
 */
export interface LeafInfo {
  /** The window ID (leaf node value) */
  leafId: string;
  /** Depth of this leaf in the tree (root = 0) */
  depth: number;
  /** Direction of the parent split (null if no parent) */
  parentDirection: "row" | "column" | null;
}

/**
 * Analyzes the layout tree and returns statistics
 * Used by smart direction algorithm to balance splits
 */
export function analyzeLayoutStats(node: LayoutNode | null): LayoutStats {
  if (node === null) {
    return { rowSplits: 0, columnSplits: 0, depth: 0, windowCount: 0 };
  }

  if (typeof node === "string") {
    // Leaf node (window ID)
    return { rowSplits: 0, columnSplits: 0, depth: 0, windowCount: 1 };
  }

  // Tab group - its tabs share one pane
  if (node.type === "tabs") {
    return {
      rowSplits: 0,
      columnSplits: 0,
      depth: 0,
      windowCount: node.tabs.length,
    };
  }

  // Split - recursively analyze children. An n-way split counts as n-1
  // splits, the number of binary splits it stands for.
  const childStats = node.children.map(analyzeLayoutStats);
  const sum = (key: "rowSplits" | "columnSplits" | "windowCount") =>
    childStats.reduce((acc, s) => acc + s[key], 0);
  const ownSplits = Math.max(node.children.length - 1, 0);

  return {
    rowSplits: sum("rowSplits") + (node.direction === "row" ? ownSplits : 0),
    columnSplits:
      sum("columnSplits") + (node.direction === "column" ? ownSplits : 0),
    depth: Math.max(0, ...childStats.map((s) => s.depth)) + 1,
    windowCount: sum("windowCount"),
  };
}

/**
 * Finds all leaf nodes in the tree with their depth and parent direction
 */
export function findAllLeaves(
  node: LayoutNode | null,
  depth: number = 0,
  parentDirection: "row" | "column" | null = null,
): LeafInfo[] {
  if (node === null) {
    return [];
  }

  // Leaf node - return info
  if (typeof node === "string") {
    return [{ leafId: node, depth, parentDirection }];
  }

  // Tab group - every tab sits in the same pane
  if (node.type === "tabs") {
    return node.tabs.map((leafId) => ({ leafId, depth, parentDirection }));
  }

  // Split - recursively find leaves in children
  return node.children.flatMap((child) =>
    findAllLeaves(child, depth + 1, node.direction),
  );
}

/**
 * Finds the shallowest leaf in the tree as a heuristic for largest screen space
 * Accurate for balanced splits (default 50%), may be suboptimal for very unbalanced splits
 * If multiple leaves at same depth, returns first one encountered (deterministic)
 */
export function findShallowstLeaf(node: LayoutNode | null): LeafInfo | null {
  const leaves = findAllLeaves(node);

  if (leaves.length === 0) return null;

  // Find minimum depth
  const minDepth = Math.min(...leaves.map((leaf) => leaf.depth));

  // Return first leaf at minimum depth
  return leaves.find((leaf) => leaf.depth === minDepth) || null;
}

/**
 * Replaces a specific leaf node with a split containing the leaf + new window
 *
 * @param node - Current node in tree traversal
 * @param targetLeafId - ID of leaf to replace
 * @param newWindowId - ID of new window to insert
 * @param direction - Direction of the new split
 * @param splitPercentage - Split percentage for new split
 * @param position - Where to place new window ('first' or 'second')
 * @returns New tree with split at target leaf, or original tree if leaf not found
 */
export function replaceLeafWithSplit(
  node: LayoutNode | null,
  targetLeafId: string,
  newWindowId: string,
  direction: "row" | "column",
  splitPercentage: number,
  position: "first" | "second" = "second",
): LayoutNode | null {
  if (node === null) return null;

  // Leaf node - check if this is our target
  if (typeof node === "string") {
    if (node === targetLeafId) {
      // Found target! Replace with split
      const [first, second] =
        position === "first"
          ? [newWindowId, targetLeafId] // New window first
          : [targetLeafId, newWindowId]; // New window second (default)

      return makeBinarySplit(direction, first, second, splitPercentage);
    }

    // Not our target, return unchanged
    return node;
  }

  // A tab group is one pane; the window is not split out of it
  if (node.type === "tabs") return node;

  // Split - recursively check children
  const children = node.children.map((child) =>
    replaceLeafWithSplit(
      child,
      targetLeafId,
      newWindowId,
      direction,
      splitPercentage,
      position,
    )!,
  );
  return children.every((c, i) => c === node.children[i])
    ? node
    : { ...node, children };
}

/**
 * Calculates split direction for balanced insertion
 * Rotates parent direction 90° (row→column, column→row)
 * This creates a checkerboard pattern for more balanced layouts
 */
export function calculateBalancedDirection(
  parentDirection: "row" | "column" | null,
): "row" | "column" {
  if (parentDirection === null) {
    return "row"; // Default to horizontal for first split
  }

  // Rotate 90 degrees
  return parentDirection === "row" ? "column" : "row";
}

/**
 * Inserts a new window into the layout tree according to the layout configuration
 *
 * Smart mode uses shallowest-leaf algorithm for balanced/dwindle-style layouts:
 * - Finds the leaf node at minimum depth (heuristic for largest visual space)
 * - Splits that leaf with direction rotated 90° from parent (row→column, column→row)
 * - Creates checkerboard-like balanced layouts, progressively equalizing space
 * - Works best with balanced split percentages (default 50%)
 *
 * This is NOT a spiral/fibonacci layout (which maintains a main window).
 * It creates equal-ish space distribution similar to "dwindle" mode in other WMs.
 *
 * @param currentLayout - The current layout tree (null if no windows yet)
 * @param newWindowId - The ID of the new window to insert
 * @param config - Layout configuration specifying how to insert the window
 * @returns The new layout tree with the window inserted
 */
export function insertWindow(
  currentLayout: LayoutNode | null,
  newWindowId: string,
  config: LayoutConfig,
): LayoutNode {
  // First window - just return the window ID as leaf node
  if (currentLayout === null) {
    return newWindowId;
  }

  // Smart mode: Use improved shallowest-leaf algorithm
  if (config.insertionMode === "smart") {
    // Find shallowest leaf to split (largest screen space)
    const leafInfo = findShallowstLeaf(currentLayout);

    if (!leafInfo) {
      // Shouldn't happen, but fallback to simple root insertion
      console.warn("[Layout] No leaf found, falling back to root insertion");
      return makeBinarySplit(
        "row",
        currentLayout,
        newWindowId,
        config.splitPercentage,
      );
    }

    // Determine split direction by rotating parent's direction
    const direction = calculateBalancedDirection(leafInfo.parentDirection);

    // Replace that leaf with a split
    const newLayout = replaceLeafWithSplit(
      currentLayout,
      leafInfo.leafId,
      newWindowId,
      direction,
      config.splitPercentage,
      config.insertionPosition,
    );

    // Unchanged means the leaf sits in a tab group, which is never split:
    // wrap the root instead so the window is not lost.
    if (newLayout === currentLayout || newLayout === null) {
      return makeBinarySplit(
        direction,
        currentLayout,
        newWindowId,
        config.splitPercentage,
      );
    }
    return newLayout;
  }

  // Row/Column modes: Simple root-level wrapping (old behavior)
  const direction =
    config.insertionMode === "row"
      ? "row"
      : config.insertionMode === "column"
        ? "column"
        : "row";

  // Determine which side gets the new window
  const [firstNode, secondNode] =
    config.insertionPosition === "first"
      ? [newWindowId, currentLayout] // New window on left/top
      : [currentLayout, newWindowId]; // New window on right/bottom (default)

  // Create split node with new window
  return makeBinarySplit(
    direction,
    firstNode,
    secondNode,
    config.splitPercentage,
  );
}

/**
 * Swaps the positions of two windows in the layout tree.
 *
 * Only the two leaves change places: every split, direction and percentage
 * stays as it was, so the result is the same shape of tree the layout already
 * is (and already is on the wire, in a spellbook). Returns the input untouched
 * when either window is missing or both are the same.
 */
export function swapLeaves(
  layout: MosaicNode<string> | null,
  a: string,
  b: string,
): MosaicNode<string> | null {
  if (layout === null || a === b) return layout;
  const leaves = findAllLeaves(layout).map((leaf) => leaf.leafId);
  if (!leaves.includes(a) || !leaves.includes(b)) return layout;

  const swap = (node: MosaicNode<string>): MosaicNode<string> => {
    if (typeof node === "string") {
      if (node === a) return b;
      if (node === b) return a;
      return node;
    }
    return { ...node, first: swap(node.first), second: swap(node.second) };
  };
  return swap(layout);
}

/** How far one resize step moves a divider, in percentage points. */
export const RESIZE_STEP = 5;
/** A split never leaves either side smaller than this. */
export const MIN_SPLIT_PERCENTAGE = 10;

/**
 * Moves the divider nearest to a window, along one axis.
 *
 * `direction` is where the divider goes: "right" and "down" grow whatever is
 * on its first (left/top) side, "left" and "up" shrink it. The divider is that
 * of the closest enclosing split on the matching axis — a row split for
 * left/right, a column split for up/down — which is the one a user would drag.
 * The percentage is clamped so neither side collapses.
 *
 * Returns the input untouched when the window is not in the tree, has no
 * enclosing split on that axis, or the divider is already at its limit.
 */
export function resizeLeaf(
  layout: MosaicNode<string> | null,
  windowId: string,
  direction: "left" | "right" | "up" | "down",
  step: number = RESIZE_STEP,
): MosaicNode<string> | null {
  if (layout === null) return layout;
  const axis = direction === "left" || direction === "right" ? "row" : "column";
  const delta = direction === "right" || direction === "down" ? step : -step;

  let changed = false;

  // Returns the rewritten subtree, whether the window is inside it, and
  // whether a divider below this point has already been moved.
  const visit = (
    node: MosaicNode<string>,
  ): { node: MosaicNode<string>; found: boolean; done: boolean } => {
    if (typeof node === "string") {
      return { node, found: node === windowId, done: false };
    }
    const first = visit(node.first);
    const second = first.found ? null : visit(node.second);
    const child = first.found ? first : second!;
    if (!child.found) return { node, found: false, done: false };

    const next = first.found
      ? { ...node, first: child.node }
      : { ...node, second: child.node };
    if (child.done || node.direction !== axis) {
      return { node: child.done ? next : node, found: true, done: child.done };
    }

    const current = node.splitPercentage ?? 50;
    const moved = Math.min(
      100 - MIN_SPLIT_PERCENTAGE,
      Math.max(MIN_SPLIT_PERCENTAGE, current + delta),
    );
    changed = moved !== current;
    return {
      node: { ...node, splitPercentage: moved },
      found: true,
      done: true,
    };
  };

  const result = visit(layout);
  // Unchanged (no such divider, or at its limit): hand back the same object,
  // so nothing re-renders or is persisted.
  return changed ? result.node : layout;
}
