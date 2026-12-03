import { describe, expect, it } from "vitest";
import { parseGroupRoles, rolesOfAdminTag } from "./roles";
import type { NostrEvent } from "@/types/nostr";

const roles = (tags: string[][]) =>
  ({ kind: 39003, tags: [["d", "pizza"], ...tags] }) as NostrEvent;

describe("parseGroupRoles", () => {
  it("reads each role with its optional description, in order", () => {
    expect(
      parseGroupRoles(
        roles([
          ["role", "ceo", "runs the place"],
          ["role", "gardener"],
        ]),
      ),
    ).toEqual([
      { name: "ceo", description: "runs the place" },
      { name: "gardener" },
    ]);
  });

  it("skips nameless and repeated roles", () => {
    expect(
      parseGroupRoles(
        roles([
          ["role"],
          ["role", "  "],
          ["role", "ceo", "first"],
          ["role", "ceo", "second"],
          ["p", "not-a-role"],
        ]),
      ),
    ).toEqual([{ name: "ceo", description: "first" }]);
  });

  it("is empty for a relay that publishes none", () => {
    expect(parseGroupRoles(undefined)).toEqual([]);
    expect(parseGroupRoles(roles([]))).toEqual([]);
  });
});

describe("rolesOfAdminTag", () => {
  const supported = [{ name: "ceo", description: "runs the place" }];

  it("keeps every role the relay gave the user, described where it can", () => {
    expect(rolesOfAdminTag(["p", "pk", "ceo", "gardener"], supported)).toEqual([
      { name: "ceo", description: "runs the place" },
      // Not advertised in 39003, and kept: relays may accept other names.
      { name: "gardener" },
    ]);
  });

  it("drops blanks and repeats", () => {
    expect(rolesOfAdminTag(["p", "pk", "", "ceo", "ceo"])).toEqual([
      { name: "ceo" },
    ]);
  });

  it("is empty for a bare p tag", () => {
    expect(rolesOfAdminTag(["p", "pk"])).toEqual([]);
  });
});
