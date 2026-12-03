import { layoutLeaves, makeBinarySplit, type LayoutNode } from "./layout-tree";

/**
 * A layout preset that can be applied to arrange windows
 */
export interface LayoutPreset {
  /** Unique identifier for the preset */
  id: string;
  /** Display name for the preset */
  name: string;
  /** Description of the layout arrangement */
  description: string;
  /** Minimum number of windows required */
  minSlots: number;
  /** Maximum number of windows (undefined = no limit) */
  maxSlots?: number;
  /** Function to generate layout for given window IDs */
  generate: (windowIds: string[]) => LayoutNode;
}

/**
 * Builds a horizontal row of windows with equal splits
 */
function buildHorizontalRow(windowIds: string[]): LayoutNode {
  if (windowIds.length === 0) {
    throw new Error("Cannot build row with zero windows");
  }
  if (windowIds.length === 1) {
    return windowIds[0];
  }

  // Calculate percentage for first window to make equal splits
  const splitPercent = 100 / windowIds.length;

  return makeBinarySplit(
    "row",
    windowIds[0],
    buildHorizontalRow(windowIds.slice(1)),
    splitPercent,
  );
}

/**
 * Builds a vertical stack of windows with equal splits
 */
function buildVerticalStack(windowIds: string[]): LayoutNode {
  if (windowIds.length === 0) {
    throw new Error("Cannot build stack with zero windows");
  }
  if (windowIds.length === 1) {
    return windowIds[0];
  }

  // Calculate percentage for first window to make equal splits
  const splitPercent = 100 / windowIds.length;

  return makeBinarySplit(
    "column",
    windowIds[0],
    buildVerticalStack(windowIds.slice(1)),
    splitPercent,
  );
}

/**
 * Builds a vertical stack of MosaicNodes with equal splits
 */
function buildVerticalStackOfNodes(nodes: LayoutNode[]): LayoutNode {
  if (nodes.length === 0) {
    throw new Error("Cannot build stack with zero nodes");
  }
  if (nodes.length === 1) {
    return nodes[0];
  }

  // Calculate percentage for first node to make equal splits
  const splitPercent = 100 / nodes.length;

  return makeBinarySplit(
    "column",
    nodes[0],
    buildVerticalStackOfNodes(nodes.slice(1)),
    splitPercent,
  );
}

/**
 * Calculates best grid dimensions for N windows
 * Prefers square-ish grids, slightly favoring more columns than rows
 */
function calculateGridDimensions(windowCount: number): {
  rows: number;
  cols: number;
} {
  const sqrt = Math.sqrt(windowCount);
  const rows = Math.floor(sqrt);
  const cols = Math.ceil(windowCount / rows);
  return { rows, cols };
}

/**
 * Chunks an array into groups of specified size
 */
function chunkArray<T>(array: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

/**
 * Builds a grid layout from window IDs
 */
function buildGridLayout(windowIds: string[]): LayoutNode {
  if (windowIds.length === 0) {
    throw new Error("Cannot build grid with zero windows");
  }
  if (windowIds.length === 1) {
    return windowIds[0];
  }

  const { cols } = calculateGridDimensions(windowIds.length);

  // Split windows into rows
  const rowChunks = chunkArray(windowIds, cols);

  // Build each row as a horizontal split
  const rowNodes = rowChunks.map((chunk) => buildHorizontalRow(chunk));

  // Stack rows vertically
  return buildVerticalStackOfNodes(rowNodes);
}

/**
 * Built-in layout presets
 */
export const BUILT_IN_PRESETS: Record<string, LayoutPreset> = {
  "side-by-side": {
    id: "side-by-side",
    name: "Side by Side",
    description: "All windows in a single row",
    minSlots: 2,
    generate: (windowIds: string[]) => {
      return buildHorizontalRow(windowIds);
    },
  },

  "main-sidebar": {
    id: "main-sidebar",
    name: "Main + Sidebar",
    description: "Large main window with sidebar windows stacked",
    minSlots: 2,
    generate: (windowIds: string[]) => {
      const [main, ...sidebars] = windowIds;

      if (sidebars.length === 0) {
        return main;
      }

      return makeBinarySplit("row", main, buildVerticalStack(sidebars), 70);
    },
  },

  grid: {
    id: "grid",
    name: "Grid",
    description: "All windows in an adaptive grid layout",
    minSlots: 2,
    generate: (windowIds: string[]) => {
      return buildGridLayout(windowIds);
    },
  },
};

/**
 * Collects window IDs from a layout tree in depth-first order
 */
export function collectWindowIds(layout: LayoutNode | null): string[] {
  return layoutLeaves(layout);
}

/**
 * Applies a preset layout to existing windows
 * Uses ALL windows in the adaptive layout
 */
export function applyPresetToLayout(
  currentLayout: LayoutNode | null,
  preset: LayoutPreset,
): LayoutNode {
  // Collect all window IDs from current layout
  const windowIds = collectWindowIds(currentLayout);

  // Check minimum requirement
  if (windowIds.length < preset.minSlots) {
    throw new Error(
      `Preset "${preset.name}" requires at least ${preset.minSlots} windows but only ${windowIds.length} available`,
    );
  }

  // Check maximum limit if defined
  if (preset.maxSlots && windowIds.length > preset.maxSlots) {
    throw new Error(
      `Preset "${preset.name}" supports maximum ${preset.maxSlots} windows but ${windowIds.length} available`,
    );
  }

  // Generate layout using all windows
  return preset.generate(windowIds);
}

/**
 * Get a preset by ID
 */
export function getPreset(presetId: string): LayoutPreset | undefined {
  return BUILT_IN_PRESETS[presetId];
}

/**
 * Get all available presets
 */
export function getAllPresets(): LayoutPreset[] {
  return Object.values(BUILT_IN_PRESETS);
}
