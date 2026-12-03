import { describe, it, expect } from "vitest";
import { migrateState, validateState, CURRENT_VERSION } from "./migrations";
import {
  makeSplit,
  readLayout,
  toWireLayout,
  type WireLayoutNode,
} from "./layout-tree";
import publishedLayouts from "./__fixtures__/published-spellbook-layouts.json";

describe("migrations", () => {
  describe("v6 to v8 migration (v6→v7→v8)", () => {
    it("should convert numeric labels to number field and add global layoutConfig", () => {
      const oldState = {
        __version: 6,
        windows: {},
        activeWorkspaceId: "ws1",
        workspaces: {
          ws1: {
            id: "ws1",
            label: "1",
            layout: null,
            windowIds: [],
          },
          ws2: {
            id: "ws2",
            label: "2",
            layout: null,
            windowIds: [],
          },
        },
      };

      const migrated = migrateState(oldState);

      // Should migrate to v8
      expect(migrated.__version).toBe(CURRENT_VERSION);

      // v6→v7: numeric labels converted to number
      expect(migrated.workspaces.ws1.number).toBe(1);
      expect(migrated.workspaces.ws1.label).toBeUndefined();
      expect(migrated.workspaces.ws2.number).toBe(2);
      expect(migrated.workspaces.ws2.label).toBeUndefined();

      // v7→v8: global layoutConfig added
      expect(migrated.layoutConfig).toEqual({
        insertionMode: "smart",
        splitPercentage: 50,
        insertionPosition: "second",
        autoPreset: undefined,
      });
    });

    it("should convert non-numeric labels to number with label and add global layoutConfig", () => {
      const oldState = {
        __version: 6,
        windows: {},
        activeWorkspaceId: "ws1",
        workspaces: {
          ws1: {
            id: "ws1",
            label: "Main",
            layout: null,
            windowIds: [],
          },
          ws2: {
            id: "ws2",
            label: "Development",
            layout: null,
            windowIds: [],
          },
        },
      };

      const migrated = migrateState(oldState);

      expect(migrated.__version).toBe(CURRENT_VERSION);

      // v6→v7: non-numeric labels preserved
      expect(migrated.workspaces.ws1.number).toBe(1);
      expect(migrated.workspaces.ws1.label).toBe("Main");
      expect(migrated.workspaces.ws2.number).toBe(2);
      expect(migrated.workspaces.ws2.label).toBe("Development");

      // v7→v8: global layoutConfig added
      expect(migrated.layoutConfig).toBeDefined();
    });

    it("should handle mixed numeric and text labels and add global layoutConfig", () => {
      const oldState = {
        __version: 6,
        windows: {},
        activeWorkspaceId: "ws1",
        workspaces: {
          ws1: {
            id: "ws1",
            label: "1",
            layout: null,
            windowIds: [],
          },
          ws2: {
            id: "ws2",
            label: "Main",
            layout: null,
            windowIds: [],
          },
          ws3: {
            id: "ws3",
            label: "3",
            layout: null,
            windowIds: [],
          },
        },
      };

      const migrated = migrateState(oldState);

      expect(migrated.__version).toBe(CURRENT_VERSION);

      // v6→v7: mixed labels handled correctly
      expect(migrated.workspaces.ws1.number).toBe(1);
      expect(migrated.workspaces.ws1.label).toBeUndefined();
      expect(migrated.workspaces.ws2.number).toBe(2);
      expect(migrated.workspaces.ws2.label).toBe("Main");
      expect(migrated.workspaces.ws3.number).toBe(3);
      expect(migrated.workspaces.ws3.label).toBeUndefined();

      // v7→v8: global layoutConfig added
      expect(migrated.layoutConfig).toBeDefined();
    });

    it("should validate migrated state", () => {
      const oldState = {
        __version: 6,
        windows: {},
        activeWorkspaceId: "ws1",
        workspaces: {
          ws1: {
            id: "ws1",
            label: "1",
            layout: null,
            windowIds: [],
          },
        },
      };

      const migrated = migrateState(oldState);
      expect(validateState(migrated)).toBe(true);
    });
  });

  describe("v10 → v11: react-mosaic v7 layouts (#274)", () => {
    const v10 = (layouts: Record<string, unknown>) => ({
      __version: 10,
      windows: {
        a: { id: "a", appId: "nip", props: {} },
        b: { id: "b", appId: "nip", props: {} },
        c: { id: "c", appId: "nip", props: {} },
      },
      activeWorkspaceId: Object.keys(layouts)[0],
      layoutConfig: {
        insertionMode: "smart",
        splitPercentage: 50,
        insertionPosition: "second",
      },
      workspaces: Object.fromEntries(
        Object.entries(layouts).map(([id, layout], i) => [
          id,
          { id, number: i + 1, layout, windowIds: ["a", "b", "c"] },
        ]),
      ),
    });

    it("converts every binary layout losslessly", () => {
      // Real layouts, as v6 persisted them: each must come back unchanged
      // when written out again for a spellbook.
      const layouts = publishedLayouts as unknown as WireLayoutNode[];
      const before = v10(
        Object.fromEntries(layouts.map((l, i) => [`ws-${i}`, l])),
      );
      const migrated = migrateState(structuredClone(before));

      expect(migrated.__version).toBe(11);
      expect(validateState(migrated)).toBe(true);
      layouts.forEach((v1, i) => {
        const ws = migrated.workspaces[`ws-${i}`];
        expect(ws.layout).toEqual(readLayout(v1));
        expect(toWireLayout(ws.layout)).toEqual(v1);
        // Everything but the layout is untouched.
        expect({ ...ws, layout: v1 }).toEqual(before.workspaces[`ws-${i}`]);
      });
    });

    it("keeps empty and single-window workspaces as they were", () => {
      const migrated = migrateState(v10({ empty: null, single: "a" }));
      expect(migrated.workspaces.empty.layout).toBeNull();
      expect(migrated.workspaces.single.layout).toBe("a");
    });

    it("leaves an already n-ary layout alone", () => {
      const nary = makeSplit("row", ["a", "b", "c"], [20, 30, 50]);
      const migrated = migrateState(v10({ ws: nary }));
      expect(migrated.workspaces.ws.layout).toEqual(nary);
    });

    it("rebuilds a corrupt layout from the windows instead of resetting state", () => {
      const migrated = migrateState(v10({ ws: { direction: "sideways" } }));
      expect(migrated.workspaces.ws.layout).toEqual(
        makeSplit("row", ["a", "b", "c"]),
      );
    });

    it("migrates a v6 state all the way through", () => {
      const migrated = migrateState({
        __version: 6,
        windows: {
          a: { id: "a", appId: "nip", props: {} },
          b: { id: "b", appId: "nip", props: {} },
        },
        activeWorkspaceId: "w",
        workspaces: {
          w: {
            id: "w",
            label: "1",
            windowIds: ["a", "b"],
            layout: { direction: "row", first: "a", second: "b" },
          },
        },
      });
      expect(migrated.__version).toBe(CURRENT_VERSION);
      expect(migrated.workspaces.w.layout).toEqual(
        makeSplit("row", ["a", "b"]),
      );
    });
  });

  describe("validateState", () => {
    it("should validate correct state structure", () => {
      const state = {
        __version: CURRENT_VERSION,
        windows: {},
        activeWorkspaceId: "default",
        layoutConfig: {
          insertionMode: "smart",
          splitPercentage: 50,
          insertionPosition: "second",
          autoPreset: undefined,
        },
        workspaces: {
          default: {
            id: "default",
            number: 1,
            layout: null,
            windowIds: [],
          },
        },
      };

      expect(validateState(state)).toBe(true);
    });

    it("should reject state without __version", () => {
      const state = {
        windows: {},
        activeWorkspaceId: "default",
        layoutConfig: {
          insertionMode: "smart",
          splitPercentage: 50,
          insertionPosition: "second",
        },
        workspaces: {
          default: {
            id: "default",
            number: 1,
            layout: null,
            windowIds: [],
          },
        },
      };

      expect(validateState(state)).toBe(false);
    });

    it("should reject state with missing workspaces", () => {
      const state = {
        __version: CURRENT_VERSION,
        windows: {},
        activeWorkspaceId: "default",
        layoutConfig: {
          insertionMode: "smart",
          splitPercentage: 50,
          insertionPosition: "second",
        },
      };

      expect(validateState(state)).toBe(false);
    });

    it("should reject state without layoutConfig", () => {
      const state = {
        __version: CURRENT_VERSION,
        windows: {},
        activeWorkspaceId: "default",
        workspaces: {
          default: {
            id: "default",
            number: 1,
            layout: null,
            windowIds: [],
          },
        },
      };

      expect(validateState(state)).toBe(false);
    });
  });
});
