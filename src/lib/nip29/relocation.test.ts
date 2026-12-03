import { describe, expect, it } from "vitest";
import { findRelocations, moveGroupTag } from "./relocation";
import type { NostrEvent } from "@/types/nostr";

const A1 = "a1".repeat(32);
const A2 = "a2".repeat(32);
const STRANGER = "ff".repeat(32);
const OLD = "wss://old.example.com";
const NEW = "wss://new.example.com/";

const list = (pubkey: string, tags: string[][], created_at = 100) =>
  ({ kind: 10009, pubkey, tags, created_at }) as NostrEvent;

describe("findRelocations", () => {
  it("reports where an admin now lists the group, and who", () => {
    expect(
      findRelocations(
        "pizza",
        OLD,
        [A1, A2],
        [
          list(A1, [["group", "pizza", "wss://new.example.com"]]),
          list(A2, [["group", "pizza", "new.example.com"]]),
        ],
      ),
    ).toEqual([{ relayUrl: NEW, by: [A1, A2] }]);
  });

  it("says nothing while the admins still list the current relay", () => {
    expect(
      findRelocations(
        "pizza",
        OLD,
        [A1],
        [
          // The same relay, spelled differently.
          list(A1, [["group", "pizza", "wss://OLD.example.com/"]]),
        ],
      ),
    ).toEqual([]);
  });

  it("does not read a replica as a move", () => {
    // Listed on both: the admin has not left the current relay.
    expect(
      findRelocations(
        "pizza",
        OLD,
        [A1],
        [
          list(A1, [
            ["group", "pizza", OLD],
            ["group", "pizza", NEW],
          ]),
        ],
      ),
    ).toEqual([]);
  });

  it("ignores lists from anyone who is not an admin", () => {
    expect(
      findRelocations(
        "pizza",
        OLD,
        [A1],
        [list(STRANGER, [["group", "pizza", NEW]])],
      ),
    ).toEqual([]);
  });

  it("ignores other groups, other kinds and unusable relays", () => {
    expect(
      findRelocations(
        "pizza",
        OLD,
        [A1],
        [
          list(A1, [
            ["group", "pasta", NEW],
            ["group", "pizza"],
            ["group", "pizza", "https://not-a-relay.example.com"],
          ]),
          { ...list(A1, [["group", "pizza", NEW]]), kind: 30000 } as NostrEvent,
        ],
      ),
    ).toEqual([]);
  });

  it("uses only each admin's newest list", () => {
    expect(
      findRelocations(
        "pizza",
        OLD,
        [A1],
        [
          list(A1, [["group", "pizza", NEW]], 100),
          // They came back.
          list(A1, [["group", "pizza", OLD]], 200),
        ],
      ),
    ).toEqual([]);
  });

  it("puts the relay most admins point at first — a fork shows as two", () => {
    const fork = "wss://fork.example.com/";
    expect(
      findRelocations(
        "pizza",
        OLD,
        [A1, A2, STRANGER],
        [
          list(A1, [["group", "pizza", NEW]]),
          list(A2, [["group", "pizza", NEW]]),
          list(STRANGER, [["group", "pizza", fork]]),
        ],
      ),
    ).toEqual([
      { relayUrl: NEW, by: [A1, A2] },
      { relayUrl: fork, by: [STRANGER] },
    ]);
  });
});

describe("moveGroupTag", () => {
  it("repoints the entry and keeps everything else", () => {
    expect(
      moveGroupTag(
        [
          ["group", "pasta", OLD],
          ["group", "pizza", "wss://old.example.com/", "Pizza Lovers"],
          ["r", "wss://x.example.com"],
        ],
        "pizza",
        OLD,
        NEW,
      ),
    ).toEqual([
      ["group", "pasta", OLD],
      ["group", "pizza", NEW, "Pizza Lovers"],
      ["r", "wss://x.example.com"],
      ["r", NEW],
    ]);
  });

  it("names the new relay as in use only when the list tracks relays", () => {
    // NIP-51: `r` for each relay in use. A list without any is left without.
    expect(moveGroupTag([["group", "pizza", OLD]], "pizza", OLD, NEW)).toEqual([
      ["group", "pizza", NEW],
    ]);
    // One that has them gains the new relay once, under any spelling, and
    // keeps the old relay — other groups may still be there.
    expect(
      moveGroupTag(
        [
          ["group", "pizza", OLD],
          ["r", OLD],
          ["r", "wss://new.example.com"],
        ],
        "pizza",
        OLD,
        NEW,
      ),
    ).toEqual([
      ["group", "pizza", NEW],
      ["r", OLD],
      ["r", "wss://new.example.com"],
    ]);
  });

  it("does not double an entry already at the destination", () => {
    expect(
      moveGroupTag(
        [
          ["group", "pizza", OLD],
          ["group", "pizza", NEW],
        ],
        "pizza",
        OLD,
        NEW,
      ),
    ).toEqual([["group", "pizza", NEW]]);
  });

  it("has nothing to move when the group is not listed on the old relay", () => {
    expect(
      moveGroupTag([["group", "pasta", OLD]], "pizza", OLD, NEW),
    ).toBeUndefined();
    expect(
      moveGroupTag([["group", "pizza", OLD]], "pizza", OLD, OLD),
    ).toBeUndefined();
  });
});
