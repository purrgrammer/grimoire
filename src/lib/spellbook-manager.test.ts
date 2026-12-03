import { describe, it, expect } from "vitest";
import {
  createSpellbook,
  parseSpellbook,
  loadSpellbook,
  slugify,
} from "./spellbook-manager";
import { GrimoireState, WindowInstance, Workspace } from "@/types/app";
import {
  SPELLBOOK_KIND,
  SpellbookEvent,
  type SpellbookWorkspace,
} from "@/types/spell";
import {
  LayoutNotRepresentableError,
  isLayoutSplit,
  layoutRects,
  makeSplit,
  toWireLayout,
} from "./layout-tree";
import { GRIMOIRE_CLIENT_TAG } from "@/constants/app";

// Mock Data
const mockWindow1: WindowInstance = {
  id: "win-1",
  appId: "profile",
  props: { pubkey: "abc" },
  spellId: "spell-1",
};

const mockWindow2: WindowInstance = {
  id: "win-2",
  appId: "kind",
  props: { kind: 1 },
};

// REQ window with filter.kinds for k tag extraction
const mockReqWindow: WindowInstance = {
  id: "win-req",
  appId: "req",
  props: {
    filter: {
      kinds: [1, 6, 7, 30023],
      authors: ["abc"],
    },
  },
};

const mockReqWindow2: WindowInstance = {
  id: "win-req-2",
  appId: "req",
  props: {
    filter: {
      kinds: [1, 4], // kind 1 duplicated to test dedup
    },
  },
};

const mockWorkspace1: Workspace = {
  id: "ws-1",
  number: 1,
  layout: "win-1",
  windowIds: ["win-1"],
};

const mockWorkspace2: Workspace = {
  id: "ws-2",
  number: 2,
  layout: makeSplit("row", ["win-2", "win-1"]),
  windowIds: ["win-1", "win-2"],
};

const mockWorkspaceWithReq: Workspace = {
  id: "ws-req",
  number: 3,
  layout: makeSplit("row", ["win-req", "win-req-2"]),
  windowIds: ["win-req", "win-req-2"],
};

const mockState: GrimoireState = {
  __version: 6,
  windows: {
    "win-1": mockWindow1,
    "win-2": mockWindow2,
  },
  workspaces: {
    "ws-1": mockWorkspace1,
    "ws-2": mockWorkspace2,
  },
  activeWorkspaceId: "ws-1",
  layoutConfig: {
    insertionMode: "smart",
    splitPercentage: 50,
    insertionPosition: "second",
  },
};

const mockStateWithReq: GrimoireState = {
  __version: 6,
  windows: {
    "win-req": mockReqWindow,
    "win-req-2": mockReqWindow2,
  },
  workspaces: {
    "ws-req": mockWorkspaceWithReq,
  },
  activeWorkspaceId: "ws-req",
  layoutConfig: {
    insertionMode: "smart",
    splitPercentage: 50,
    insertionPosition: "second",
  },
};

/** A workspace as a published spellbook carries it: v1 binary layout */
const wire = (ws: Workspace): SpellbookWorkspace => ({
  ...ws,
  layout: toWireLayout(ws.layout),
});

describe("Spellbook Manager", () => {
  describe("slugify", () => {
    it("converts titles to slugs", () => {
      expect(slugify("Hello World")).toBe("hello-world");
      expect(slugify("My Cool Dashboard!")).toBe("my-cool-dashboard");
      expect(slugify("  Trim Me  ")).toBe("trim-me");
      expect(slugify("Mixed Case Title")).toBe("mixed-case-title");
    });
  });

  describe("createSpellbook", () => {
    it("creates a valid spellbook from state", () => {
      const result = createSpellbook({
        state: mockState,
        title: "My Backup",
        description: "Test description",
        workspaceIds: ["ws-1"],
      });

      const { eventProps, referencedSpells } = result;
      const content = JSON.parse(eventProps.content);

      // Check event props
      expect(eventProps.kind).toBe(SPELLBOOK_KIND);
      expect(eventProps.tags).toContainEqual(["d", "my-backup"]);
      expect(eventProps.tags).toContainEqual(["title", "My Backup"]);
      expect(eventProps.tags).toContainEqual([
        "description",
        "Test description",
      ]);
      expect(eventProps.tags).toContainEqual(GRIMOIRE_CLIENT_TAG);

      // Check referenced spells (e tags)
      expect(referencedSpells).toContain("spell-1");
      expect(eventProps.tags).toContainEqual(["e", "spell-1", "", "mention"]);

      // Check content structure
      expect(content.version).toBe(1);
      expect(Object.keys(content.workspaces)).toHaveLength(1);
      expect(content.workspaces["ws-1"]).toBeDefined();

      // Should only include windows referenced in the workspace
      expect(Object.keys(content.windows)).toHaveLength(1);
      expect(content.windows["win-1"]).toBeDefined();
      expect(content.windows["win-2"]).toBeUndefined();
    });

    it("includes all workspaces if no IDs provided", () => {
      const result = createSpellbook({
        state: mockState,
        title: "Full Backup",
      });

      const content = JSON.parse(result.eventProps.content);
      expect(Object.keys(content.workspaces)).toHaveLength(2);
      expect(Object.keys(content.windows)).toHaveLength(2);
    });

    it("extracts k tags from REQ windows and deduplicates", () => {
      const result = createSpellbook({
        state: mockStateWithReq,
        title: "REQ Dashboard",
      });

      const kTags = result.eventProps.tags.filter((t) => t[0] === "k");

      // Should have k tags for kinds: 1, 4, 6, 7, 30023 (deduped and sorted)
      expect(kTags).toContainEqual(["k", "1"]);
      expect(kTags).toContainEqual(["k", "4"]);
      expect(kTags).toContainEqual(["k", "6"]);
      expect(kTags).toContainEqual(["k", "7"]);
      expect(kTags).toContainEqual(["k", "30023"]);

      // Should be sorted by kind number
      expect(kTags).toHaveLength(5);
      expect(kTags[0]).toEqual(["k", "1"]);
      expect(kTags[kTags.length - 1]).toEqual(["k", "30023"]);
    });

    it("does not include k tags for non-REQ windows", () => {
      const result = createSpellbook({
        state: mockState,
        title: "No REQ",
        workspaceIds: ["ws-1"],
      });

      const kTags = result.eventProps.tags.filter((t) => t[0] === "k");
      expect(kTags).toHaveLength(0);
    });
  });

  describe("layout wire format (#274)", () => {
    const naryState = (layout: Workspace["layout"]): GrimoireState => ({
      ...mockState,
      windows: {
        a: { id: "a", appId: "nip", props: {} },
        b: { id: "b", appId: "nip", props: {} },
        c: { id: "c", appId: "nip", props: {} },
      },
      workspaces: {
        ws: { id: "ws", number: 1, layout, windowIds: ["a", "b", "c"] },
      },
    });

    it("publishes v7 layouts as v1 binary trees, still version 1", () => {
      // A three-way split, as a drop on a root edge makes in react-mosaic v7.
      const state = naryState(makeSplit("row", ["a", "b", "c"], [50, 25, 25]));
      const { eventProps } = createSpellbook({ state, title: "N-ary" });
      const content = JSON.parse(eventProps.content);

      expect(content.version).toBe(1);
      expect(content.workspaces.ws.layout).toEqual({
        direction: "row",
        first: "a",
        second: {
          direction: "row",
          first: "b",
          second: "c",
          splitPercentage: 50,
        },
        splitPercentage: 50,
      });
    });

    it("round-trips publish → parse → load with every window in place", () => {
      const layout = makeSplit(
        "column",
        ["a", makeSplit("row", ["b", "c"], [70, 30])],
        [40, 60],
      );
      const { eventProps } = createSpellbook({
        state: naryState(layout),
        title: "Round trip",
      });
      const parsed = parseSpellbook({
        id: "e",
        pubkey: "p",
        created_at: 1,
        sig: "s",
        ...eventProps,
      } as SpellbookEvent);
      const loaded = loadSpellbook(mockState, parsed);
      const ws = Object.values(loaded.workspaces)[0];

      // Ids are regenerated on load; map them back by the window record.
      const byOldId = new Map(
        Object.values(loaded.windows).map((w) => [
          w.id,
          Object.keys(parsed.content.windows).find(
            (old) => parsed.content.windows[old].appId === w.appId,
          )!,
        ]),
      );
      expect(byOldId.size).toBe(3);
      expect(layoutRects(ws.layout).size).toBe(3);
      expect([...layoutRects(layout).values()]).toEqual([
        ...layoutRects(ws.layout).values(),
      ]);
      expect(isLayoutSplit(ws.layout)).toBe(true);
    });

    it("refuses to publish a tab group", () => {
      const state = naryState({
        type: "tabs",
        tabs: ["a", "b", "c"],
        activeTabIndex: 0,
      });
      expect(() => createSpellbook({ state, title: "Tabs" })).toThrow(
        LayoutNotRepresentableError,
      );
    });

    it("loads a book whose layout is garbage as a row of its windows", () => {
      const loaded = loadSpellbook(mockState, {
        slug: "bad",
        title: "Bad",
        content: {
          version: 1,
          workspaces: {
            ws: {
              id: "ws",
              number: 1,
              layout: { nonsense: true } as never,
              windowIds: ["win-1", "win-2"],
            },
          },
          windows: { "win-1": mockWindow1, "win-2": mockWindow2 },
        },
        referencedSpells: [],
      });
      const ws = Object.values(loaded.workspaces)[0];
      expect(isLayoutSplit(ws.layout)).toBe(true);
      expect(ws.windowIds).toHaveLength(2);
    });
  });

  describe("parseSpellbook", () => {
    it("keeps the JSON.parse failure as the cause", () => {
      const event: SpellbookEvent = {
        id: "evt-bad",
        pubkey: "pub-1",
        created_at: 123456,
        kind: SPELLBOOK_KIND,
        tags: [["d", "bad"]],
        content: "{not json",
        sig: "sig",
      };

      let thrown: unknown;
      try {
        parseSpellbook(event);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe(
        "Failed to parse spellbook content: Invalid JSON",
      );
      expect((thrown as Error).cause).toBeInstanceOf(SyntaxError);
    });

    it("parses a valid spellbook event", () => {
      const content = {
        version: 1,
        workspaces: { "ws-1": wire(mockWorkspace1) },
        windows: { "win-1": mockWindow1 },
      };

      const event: SpellbookEvent = {
        id: "evt-1",
        pubkey: "pub-1",
        created_at: 123456,
        kind: SPELLBOOK_KIND,
        tags: [
          ["d", "my-slug"],
          ["title", "My Title"],
          ["description", "Desc"],
          ["e", "spell-1"],
        ],
        content: JSON.stringify(content),
        sig: "sig",
      };

      const parsed = parseSpellbook(event);

      expect(parsed.slug).toBe("my-slug");
      expect(parsed.title).toBe("My Title");
      expect(parsed.description).toBe("Desc");
      expect(parsed.content).toEqual(content);
      expect(parsed.referencedSpells).toContain("spell-1");
    });

    it("handles parsing errors gracefully", () => {
      const event = {
        kind: SPELLBOOK_KIND,
        content: "invalid json",
        tags: [],
      } as any;

      expect(() => parseSpellbook(event)).toThrow(
        "Failed to parse spellbook content",
      );
    });

    // Anyone can publish a kind 30777. Content that is valid JSON but the
    // wrong shape used to survive parseSpellbook and then throw during render.
    it.each([
      ["no workspaces or windows", '{"version":1}'],
      ["empty object", "{}"],
      ["a JSON string", '"hello"'],
      ["a JSON number", "42"],
      ["null", "null"],
      ["null workspaces", '{"version":1,"workspaces":null,"windows":{}}'],
      ["an array for windows", '{"version":1,"workspaces":{},"windows":[]}'],
    ])("rejects content that is %s", (_label, content) => {
      const event = {
        kind: SPELLBOOK_KIND,
        content,
        tags: [],
      } as any;

      expect(() => parseSpellbook(event)).toThrow(
        "Failed to parse spellbook content",
      );
    });

    it("accepts content with empty but present workspaces and windows", () => {
      const event = {
        kind: SPELLBOOK_KIND,
        content: '{"version":1,"workspaces":{},"windows":{}}',
        tags: [["d", "empty"]],
      } as any;

      expect(parseSpellbook(event).slug).toBe("empty");
    });
  });

  describe("loadSpellbook", () => {
    it("does not throw on malformed content from a stale local row", () => {
      const parsed = {
        slug: "broken",
        title: "Broken",
        content: {} as any,
        referencedSpells: [],
      };

      const newState = loadSpellbook(mockState, parsed);

      expect(Object.keys(newState.workspaces)).toHaveLength(0);
      expect(Object.keys(newState.windows)).toHaveLength(0);
    });

    it("replaces all workspaces with imported ones and regenerates IDs", () => {
      const spellbookContent = {
        version: 1,
        workspaces: { "ws-1": wire(mockWorkspace1) },
        windows: { "win-1": mockWindow1 },
      };

      const parsed = {
        slug: "test",
        title: "Test",
        content: spellbookContent,
        referencedSpells: [],
        event: {} as any,
      };

      const newState = loadSpellbook(mockState, parsed);

      // Should have only 1 workspace (replaces all existing)
      expect(Object.keys(newState.workspaces)).toHaveLength(1);

      // Get the new workspace
      const newWs = Object.values(newState.workspaces)[0];

      // IDs should be regenerated
      expect(newWs.id).not.toBe("ws-1");

      // Number should be 1 (sequential assignment)
      expect(newWs.number).toBe(1);

      // Window IDs should be regenerated
      const newWinId = newWs.windowIds[0];
      expect(newWinId).not.toBe("win-1");
      expect(newState.windows[newWinId]).toBeDefined();
      expect(newState.windows[newWinId].appId).toBe("profile");

      // Layout should reference new window ID
      expect(newWs.layout).toBe(newWinId);
    });

    it("updates layout tree with new window IDs", () => {
      const spellbookContent = {
        version: 1,
        workspaces: { "ws-2": wire(mockWorkspace2) },
        windows: { "win-1": mockWindow1, "win-2": mockWindow2 },
      };

      const parsed = {
        slug: "test",
        title: "Test",
        content: spellbookContent,
        referencedSpells: [],
        event: {} as any,
      };

      const newState = loadSpellbook(mockState, parsed);
      // Since loadSpellbook replaces all workspaces, the imported workspace gets number 1
      const newWs = Object.values(newState.workspaces).find(
        (w) => w.number === 1,
      )!;

      expect(isLayoutSplit(newWs.layout)).toBe(true);
      if (isLayoutSplit(newWs.layout)) {
        const [first, second] = newWs.layout.children;
        // Check that leaf nodes are new UUIDs, not old IDs
        expect(first).not.toBe("win-2");
        expect(second).not.toBe("win-1");

        // Check that they match the windowIds list
        expect(newWs.windowIds).toContain(first);
        expect(newWs.windowIds).toContain(second);
      }
    });

    it("sets activeSpellbook with source tracking from network event", () => {
      const spellbookContent = {
        version: 1,
        workspaces: { "ws-1": wire(mockWorkspace1) },
        windows: { "win-1": mockWindow1 },
      };

      const event: SpellbookEvent = {
        id: "event-123",
        pubkey: "author-pubkey",
        created_at: 123456,
        kind: SPELLBOOK_KIND,
        tags: [["d", "test"]],
        content: JSON.stringify(spellbookContent),
        sig: "sig",
      };

      const parsed = {
        slug: "test",
        title: "Test Title",
        description: "Test Description",
        content: spellbookContent,
        referencedSpells: [],
        event,
        // Simulating network-loaded spellbook (no localId)
        source: "network" as const,
        isPublished: true,
      };

      const newState = loadSpellbook(mockState, parsed);

      // Check activeSpellbook has enhanced fields
      expect(newState.activeSpellbook).toBeDefined();
      expect(newState.activeSpellbook?.slug).toBe("test");
      expect(newState.activeSpellbook?.title).toBe("Test Title");
      expect(newState.activeSpellbook?.description).toBe("Test Description");
      expect(newState.activeSpellbook?.pubkey).toBe("author-pubkey");
      expect(newState.activeSpellbook?.source).toBe("network");
      expect(newState.activeSpellbook?.isPublished).toBe(true);
      expect(newState.activeSpellbook?.localId).toBeUndefined();
    });

    it("sets activeSpellbook with source tracking from local spellbook", () => {
      const spellbookContent = {
        version: 1,
        workspaces: { "ws-1": wire(mockWorkspace1) },
        windows: { "win-1": mockWindow1 },
      };

      const parsed = {
        slug: "local-test",
        title: "Local Test",
        content: spellbookContent,
        referencedSpells: [],
        // Simulating local-loaded spellbook
        localId: "local-uuid-123",
        source: "local" as const,
        isPublished: false,
      };

      const newState = loadSpellbook(mockState, parsed);

      // Check activeSpellbook has enhanced fields
      expect(newState.activeSpellbook).toBeDefined();
      expect(newState.activeSpellbook?.slug).toBe("local-test");
      expect(newState.activeSpellbook?.source).toBe("local");
      expect(newState.activeSpellbook?.isPublished).toBe(false);
      expect(newState.activeSpellbook?.localId).toBe("local-uuid-123");
      expect(newState.activeSpellbook?.pubkey).toBeUndefined();
    });

    it("infers source from event presence when not provided", () => {
      const spellbookContent = {
        version: 1,
        workspaces: { "ws-1": wire(mockWorkspace1) },
        windows: { "win-1": mockWindow1 },
      };

      const event: SpellbookEvent = {
        id: "event-abc",
        pubkey: "some-pubkey",
        created_at: 123456,
        kind: SPELLBOOK_KIND,
        tags: [],
        content: JSON.stringify(spellbookContent),
        sig: "sig",
      };

      const parsed = {
        slug: "inferred",
        title: "Inferred",
        content: spellbookContent,
        referencedSpells: [],
        event, // Has event, so should infer network
        // No source, localId, or isPublished provided
      };

      const newState = loadSpellbook(mockState, parsed);

      // Should infer source as "network" and isPublished as true from event presence
      expect(newState.activeSpellbook?.source).toBe("network");
      expect(newState.activeSpellbook?.isPublished).toBe(true);
    });
  });
});
