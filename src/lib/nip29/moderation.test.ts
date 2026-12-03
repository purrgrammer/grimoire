import { describe, expect, it } from "vitest";
import { nip19 } from "nostr-tools";
import {
  buildDeleteEventTags,
  buildEditMetadataTags,
  buildPutUserTags,
  buildRemoveUserTags,
  canModerateGroup,
  parseMemberInput,
} from "./moderation";

const PK = "ab".repeat(32);
const ID = "cd".repeat(32);

describe("moderation tags", () => {
  it("put-user carries the pubkey and optional roles in one p tag", () => {
    expect(buildPutUserTags("pizza", PK)).toEqual([
      ["h", "pizza"],
      ["p", PK],
    ]);
    expect(
      buildPutUserTags("pizza", PK, ["moderator", " ", "gardener"]),
    ).toEqual([
      ["h", "pizza"],
      ["p", PK, "moderator", "gardener"],
    ]);
  });

  it("remove-user and delete-event name their target", () => {
    expect(buildRemoveUserTags("pizza", PK)).toEqual([
      ["h", "pizza"],
      ["p", PK],
    ]);
    expect(buildDeleteEventTags("pizza", ID)).toEqual([
      ["h", "pizza"],
      ["e", ID],
    ]);
  });
});

describe("buildEditMetadataTags", () => {
  const current = [
    ["d", "pizza"],
    ["name", "Pizza Lovers"],
    ["about", "we love pizza"],
    ["picture", "https://pizza.com/p.png"],
    ["private"],
    ["closed"],
    ["supported_kinds", "9", "11"],
    ["parent", "food"],
    ["child", "margherita"],
    ["child", "calzone"],
  ];

  it("changes only the edited field and sends every other one back", () => {
    const tags = buildEditMetadataTags("pizza", current, { name: "Pizza!" });
    expect(tags).toEqual([
      ["h", "pizza"],
      ["name", "Pizza!"],
      ["about", "we love pizza"],
      ["picture", "https://pizza.com/p.png"],
      ["private"],
      ["closed"],
      ["supported_kinds", "9", "11"],
      ["parent", "food"],
      ["child", "margherita"],
      ["child", "calzone"],
    ]);
  });

  it("keeps a subgroup attached and its children listed, in order", () => {
    // A 9002 without `parent` detaches the group; one missing a `child` MUST
    // be rejected.
    const tags = buildEditMetadataTags("pizza", current, { about: "new" });
    expect(tags.filter((t) => t[0] === "parent")).toEqual([["parent", "food"]]);
    expect(tags.filter((t) => t[0] === "child")).toEqual([
      ["child", "margherita"],
      ["child", "calzone"],
    ]);
  });

  it("removes a field edited to empty", () => {
    const tags = buildEditMetadataTags("pizza", current, { picture: "  " });
    expect(tags.some((t) => t[0] === "picture")).toBe(false);
    expect(tags.some((t) => t[0] === "name")).toBe(true);
  });

  it("names the group with h, never d", () => {
    const tags = buildEditMetadataTags("pizza", current, {});
    expect(tags[0]).toEqual(["h", "pizza"]);
    expect(tags.some((t) => t[0] === "d")).toBe(false);
  });
});

describe("canModerateGroup", () => {
  const participants = [
    { pubkey: "a", role: "admin" as const },
    { pubkey: "m", role: "moderator" as const },
    { pubkey: "u", role: "member" as const },
  ];

  it("offers moderation to staff only", () => {
    expect(canModerateGroup(participants, "a")).toBe(true);
    expect(canModerateGroup(participants, "m")).toBe(true);
    expect(canModerateGroup(participants, "u")).toBe(false);
    expect(canModerateGroup(participants, "stranger")).toBe(false);
    expect(canModerateGroup(participants, undefined)).toBe(false);
  });
});

describe("parseMemberInput", () => {
  it("reads hex, npub, nprofile and a nostr: prefix", () => {
    expect(parseMemberInput(` ${PK.toUpperCase()} `)).toBe(PK);
    expect(parseMemberInput(nip19.npubEncode(PK))).toBe(PK);
    expect(parseMemberInput(`nostr:${nip19.npubEncode(PK)}`)).toBe(PK);
    expect(parseMemberInput(nip19.nprofileEncode({ pubkey: PK }))).toBe(PK);
  });

  it("refuses anything that is not a public key", () => {
    expect(parseMemberInput("alice")).toBeUndefined();
    expect(parseMemberInput(nip19.noteEncode(ID))).toBeUndefined();
    expect(parseMemberInput("")).toBeUndefined();
  });
});
