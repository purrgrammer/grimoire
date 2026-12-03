import { describe, expect, it } from "vitest";
import {
  arrangeGroupTree,
  groupLinks,
  relaySupportsSubgroups,
  type GroupLinks,
} from "./tree";
import type { NostrEvent } from "@/types/nostr";

const metadata = (d: string, tags: string[][]) =>
  ({ kind: 39000, tags: [["d", d], ...tags] }) as NostrEvent;

describe("groupLinks", () => {
  it("reads the parent and the ordered children", () => {
    expect(
      groupLinks(
        metadata("nostr", [
          ["parent", "tech"],
          ["child", "nip29"],
          ["child", "nip17"],
        ]),
      ),
    ).toEqual({ parent: "tech", children: ["nip29", "nip17"] });
  });

  it("is a childless root without the tags", () => {
    expect(groupLinks(metadata("tech", [["name", "Tech"]]))).toEqual({
      children: [],
    });
    expect(groupLinks(undefined)).toEqual({ children: [] });
  });

  it("takes one parent, and never the group itself", () => {
    expect(
      groupLinks(
        metadata("a", [
          ["parent", "b"],
          ["parent", "c"],
        ]),
      ).parent,
    ).toBe("b");
    expect(groupLinks(metadata("a", [["parent", "a"]])).parent).toBeUndefined();
    expect(
      groupLinks(
        metadata("a", [
          ["child", "a"],
          ["child", "b"],
          ["child", "b"],
        ]),
      ).children,
    ).toEqual(["b"]);
  });
});

describe("relaySupportsSubgroups", () => {
  it("is true only for an explicit true", () => {
    expect(relaySupportsSubgroups({ nip29: { subgroups: true } })).toBe(true);
    expect(relaySupportsSubgroups({ nip29: {} })).toBe(false);
    expect(relaySupportsSubgroups({})).toBe(false);
    expect(relaySupportsSubgroups(null)).toBe(false);
    // Untrusted JSON: a truthy string is not the flag.
    expect(
      relaySupportsSubgroups({ nip29: { subgroups: "yes" as never } }),
    ).toBe(false);
  });
});

describe("arrangeGroupTree", () => {
  const R = "wss://relay.example.com/";
  const g = (groupId: string, relayUrl = R) => ({ groupId, relayUrl });
  const arrange = (
    groups: Array<{ groupId: string; relayUrl: string }>,
    links: Record<string, Partial<GroupLinks>>,
  ) =>
    arrangeGroupTree(groups, (group) => {
      const found =
        links[`${group.relayUrl}|${group.groupId}`] ?? links[group.groupId];
      return found ? { children: [], ...found } : undefined;
    }).map((row) => `${"  ".repeat(row.depth)}${row.group.groupId}`);

  it("hangs subgroups under their parent, to any depth", () => {
    expect(
      arrange([g("nip29"), g("tech"), g("nostr")], {
        nostr: { parent: "tech" },
        nip29: { parent: "nostr" },
      }),
    ).toEqual(["tech", "  nostr", "    nip29"]);
  });

  it("keeps roots in the order they arrived", () => {
    expect(
      arrange([g("b"), g("a-child"), g("a")], { "a-child": { parent: "a" } }),
    ).toEqual(["b", "a", "  a-child"]);
  });

  it("orders children by the parent's child tags, unlisted ones after", () => {
    expect(
      arrange([g("x"), g("z"), g("y"), g("new"), g("p")], {
        p: { children: ["y", "z", "x"] },
        x: { parent: "p" },
        y: { parent: "p" },
        z: { parent: "p" },
        new: { parent: "p" },
      }),
    ).toEqual(["p", "  y", "  z", "  x", "  new"]);
  });

  it("leaves a group whose parent is not in the list as a root", () => {
    expect(arrange([g("nostr")], { nostr: { parent: "tech" } })).toEqual([
      "nostr",
    ]);
  });

  it("does not hang a group under a same-named parent on another relay", () => {
    const other = "wss://other.example.com/";
    expect(
      arrange([g("tech", other), g("nostr")], { nostr: { parent: "tech" } }),
    ).toEqual(["tech", "nostr"]);
  });

  it("matches a relay spelled with and without its trailing slash", () => {
    expect(
      arrange([g("tech", "wss://relay.example.com"), g("nostr")], {
        nostr: { parent: "tech" },
      }),
    ).toEqual(["tech", "  nostr"]);
  });

  it("shows every group once when the relay sends a cycle", () => {
    const rows = arrange([g("a"), g("b")], {
      a: { parent: "b" },
      b: { parent: "a" },
    });
    expect([...rows].map((r) => r.trim()).sort()).toEqual(["a", "b"]);
  });

  it("is flat when nothing declares a parent", () => {
    expect(arrange([g("a"), g("b")], {})).toEqual(["a", "b"]);
  });
});
