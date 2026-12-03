/**
 * The NIP-29 rows of the kind table, held to the spec's own moderation list
 * (#305). Read from nostr-protocol/nips master at 7b2b4633 — 29.md last
 * changed in 656cecc7.
 *
 * The table had drifted by two kinds: 9006 was labelled `create-invite` and
 * 9007 `join request`, so a `create-group` event rendered as someone asking to
 * join, and 9008/9009 had no name at all.
 */

import { describe, expect, it } from "vitest";
import { EVENT_KINDS, getKindName } from "./kinds";

/** kind → the action name in the NIP's moderation table. */
const SPEC_MODERATION: Record<number, string> = {
  9000: "put-user",
  9001: "remove-user",
  9002: "edit-metadata",
  9005: "delete-event",
  9007: "create-group",
  9008: "delete-group",
  9009: "create-invite",
  9010: "update-pin-list",
};

/** Words of the spec's action name that the table's name must carry. */
const NAMES: Record<number, string> = {
  9000: "Group Put User",
  9001: "Group Remove User",
  9002: "Group Edit Metadata",
  9005: "Group Delete Event",
  9007: "Group Create",
  9008: "Group Delete",
  9009: "Group Create Invite",
  9010: "Group Pin List",
};

describe("NIP-29 kind table", () => {
  it.each(Object.keys(SPEC_MODERATION).map(Number))(
    "names kind %i as the spec does",
    (kind) => {
      expect(EVENT_KINDS[kind]?.nip).toBe("29");
      expect(getKindName(kind)).toBe(NAMES[kind]);
    },
  );

  it("does not give a current name to a kind the spec dropped", () => {
    // Still on relays, so still named — but marked, and never as an action
    // the spec assigns elsewhere.
    for (const kind of [9003, 9004, 9006]) {
      expect(EVENT_KINDS[kind]?.description).toMatch(/deprecated/);
    }
    expect(getKindName(9006)).not.toMatch(/invite/i);
    expect(getKindName(9007)).not.toMatch(/join/i);
  });

  it("keeps join and leave requests on 9021 and 9022", () => {
    expect(getKindName(9021)).toBe("Group Join Request");
    expect(getKindName(9022)).toBe("Group Leave Request");
  });

  it("gives no two NIP-29 kinds the same name", () => {
    const names = Object.values(EVENT_KINDS)
      .filter((k) => k.nip === "29")
      .map((k) => k.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
