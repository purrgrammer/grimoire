import { describe, expect, it } from "vitest";
import { activeGroupFlags, groupFlags, isGroupMember } from "./flags";
import type { NostrEvent } from "@/types/nostr";

const ME = "aa".repeat(32);

const metadata = (tags: string[][]) =>
  ({ kind: 39000, tags: [["d", "pizza"], ...tags] }) as NostrEvent;
const moderation = (kind: number) =>
  ({
    kind,
    tags: [
      ["h", "pizza"],
      ["p", ME],
    ],
  }) as NostrEvent;

describe("groupFlags", () => {
  it("reads the four valueless tags", () => {
    expect(groupFlags(metadata([["private"], ["closed"]]))).toEqual({
      private: true,
      restricted: false,
      closed: true,
      hidden: false,
    });
    expect(groupFlags(metadata([["restricted"], ["hidden"]]))).toEqual({
      private: false,
      restricted: true,
      closed: false,
      hidden: true,
    });
  });

  it("is permissive when a flag, or the whole event, is absent", () => {
    const open = {
      private: false,
      restricted: false,
      closed: false,
      hidden: false,
    };
    expect(groupFlags(metadata([["name", "Pizza"]]))).toEqual(open);
    expect(groupFlags(undefined)).toEqual(open);
  });

  it("does not mistake a value for a flag", () => {
    // `name` = "private" is a group called private, not a private group.
    expect(groupFlags(metadata([["name", "private"]])).private).toBe(false);
  });

  it("lists the set flags in a fixed order", () => {
    expect(
      activeGroupFlags(groupFlags(metadata([["hidden"], ["private"]]))),
    ).toEqual(["private", "hidden"]);
    expect(activeGroupFlags(undefined)).toEqual([]);
  });
});

describe("isGroupMember", () => {
  it("assumes a reader nothing names is not a member", () => {
    expect(isGroupMember(ME, [], undefined)).toBe(false);
  });

  it("accepts a reader the relay lists", () => {
    expect(isGroupMember(ME, [{ pubkey: ME }], undefined)).toBe(true);
  });

  it("lets the latest put-user or remove-user decide over the lists", () => {
    // 39002 is optional and may be partial: unlisted but added is a member.
    expect(isGroupMember(ME, [], moderation(9000))).toBe(true);
    // And a list not yet regenerated must not outvote a removal.
    expect(isGroupMember(ME, [{ pubkey: ME }], moderation(9001))).toBe(false);
  });
});
