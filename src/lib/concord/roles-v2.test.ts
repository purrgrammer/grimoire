/**
 * Roles v2 (CORD-04 §1–§3) through `foldControlState`, the one fold every
 * grimoire reader consumes.
 *
 * Fixtures are hand-minted from the spec (`src/test/concord-roles-v2.ts`),
 * never by the library under test. Every `it` below that expects authority
 * from a vsk 13 Role fails on `main` before this change: grimoire folded the
 * legacy Roster only, so a Roles v2 admin read as roleless.
 */

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  computeEditionHash,
  editionBinding,
  everyoneLocator,
} from "@applesauce/concord/helpers";

import {
  _resetControlMemosForTests,
  citationSatisfied,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} from "./control";
import { bytesToHex, hexToBytes, random32 } from "./derive";
import { citationFromTags } from "./edition";
import {
  canActOnMember,
  effectivePermissions,
  hasPermission,
  isStaff,
  Permissions,
} from "./roles";
import { _resetRolesV2ForTests, needsRolesV2 } from "./roles-v2";
import type { OpenedEvent } from "./stream";
import {
  actor,
  coordinate,
  EVERYONE_DEFAULTS,
  markedHash,
  v2Community,
  type V2Community,
} from "@/test/concord-roles-v2";

beforeAll(async () => {
  // Through the production door: the library loads only for a set that may
  // have switched, exactly as `concord-state.ts` and `concord-join.ts` do.
  const c = v2Community();
  await prepareControlFold(openControlEditions(activated(c).events), c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
});

const ADMIN_BITS =
  Permissions.MANAGE_ROLES |
  Permissions.MANAGE_CHANNELS |
  Permissions.MANAGE_METADATA |
  Permissions.KICK |
  Permissions.BAN |
  Permissions.MANAGE_MESSAGES;

function fold(
  c: V2Community,
  events: OpenedEvent[],
  tracking = false,
  snapshot?: OpenedEvent[],
) {
  return foldControlState(
    openControlEditions(events),
    c.cid,
    c.owner.pk,
    undefined,
    snapshot ? new Set(snapshot.map((e) => e.rumorId)) : undefined,
    tracking,
    { root: c.root, rootEpoch: snapshot ? 1n : 0n },
  );
}

/** Owner switches the Community, mints a Role at `rank`, grants it. */
function activated(
  c: V2Community,
  opts: { rank?: string; bits?: bigint; everyone?: bigint } = {},
) {
  const admin = actor();
  const roleId = random32();
  const everyone = c.edition({
    vsk: "13",
    eid: c.everyone,
    content: {
      permissions: (opts.everyone ?? EVERYONE_DEFAULTS).toString(),
    },
    by: c.owner,
  });
  const role = c.edition({
    vsk: "13",
    eid: roleId,
    content: {
      role_id: bytesToHex(roleId),
      name: "Admins",
      rank: opts.rank ?? "M",
      permissions: (opts.bits ?? ADMIN_BITS).toString(),
      color: 0,
      display: true,
      mentionable: false,
    },
    by: c.owner,
  });
  const grant = c.edition({
    vsk: "3",
    eid: c.grantEid(admin.pk),
    content: { member: admin.pk, role_ids: [bytesToHex(roleId)] },
    by: c.owner,
  });
  return {
    admin,
    roleId,
    grantHash: grant.hash,
    events: [everyone.event, role.event, grant.event],
  };
}

describe("spec vectors the fold rests on", () => {
  it("CORD-02 A.6: everyone and edition-binding coordinates", () => {
    const cid = new Uint8Array(32).fill(1);
    expect(everyoneLocator(cid)).toBe(
      "3fbe677b7b2bbddc50d08a428d4e61c8e4c7fdba586d13f1b0f421ab906eeebd",
    );
    expect(editionBinding(cid)).toBe(
      "d09129fb5961dc61a181cdfaa2c6588396465ebbdb2c45d79b3fae0b9ad71955",
    );
    // The fixture's own derivation agrees, so it can mint what the spec means.
    expect(bytesToHex(coordinate(cid, "concord/everyone"))).toBe(
      everyoneLocator(cid),
    );
  });

  it("CORD-04 §1: unmarked and marked edition hashes", () => {
    const input = {
      vsk: 1,
      eid: "11".repeat(32),
      version: 2,
      prevHash: "22".repeat(32),
      content: '{"name":"Mods"}',
    };
    expect(computeEditionHash(input)).toBe(
      "3c1d4111bff28cea4c1f237dcce34efbc227db6e304cdd1146e1413657972475",
    );
    expect(computeEditionHash({ ...input, signer: "33".repeat(32) })).toBe(
      "462cc81a6f74622e5ff660ab3efcc007527c8d108e8242942f7ba7787a27d0ed",
    );
    expect(
      bytesToHex(
        markedHash(
          hexToBytes(input.eid),
          2n,
          hexToBytes(input.prevHash),
          input.content,
          "33".repeat(32),
        ),
      ),
    ).toBe("462cc81a6f74622e5ff660ab3efcc007527c8d108e8242942f7ba7787a27d0ed");
  });
});

describe("activation (CORD-04 §2)", () => {
  it("folds a vsk 13 Role's authority once the owner publishes @everyone", () => {
    const c = v2Community();
    const { admin, events } = activated(c);
    const folded = fold(c, events);
    expect(folded.rolesV2).toBe(true);
    expect(hasPermission(folded.roster, admin.pk, Permissions.BAN)).toBe(true);
    expect(isStaff(folded.roster, admin.pk, c.owner.pk)).toBe(true);
  });

  it("carries a Role's `mentionable` onto the Roster (CORD-04 §8 role mentions)", () => {
    const c = v2Community();
    const { events, roleId } = activated(c);
    const pingable = random32();
    const folded = fold(c, [
      ...events,
      c.edition({
        vsk: "13",
        eid: pingable,
        content: {
          role_id: bytesToHex(pingable),
          name: "Builders",
          rank: "Z",
          permissions: "0",
          color: 0,
          display: false,
          mentionable: true,
        },
        by: c.owner,
      }).event,
    ]);
    const byId = new Map(folded.roster.roles.map((r) => [r.roleId, r]));
    expect(byId.get(bytesToHex(pingable))?.mentionable).toBe(true);
    expect(byId.get(bytesToHex(roleId))?.mentionable).toBeUndefined();
  });

  it("leaves a Community whose @everyone is forged on the legacy Roster", () => {
    // Anyone holding the control key can publish at the coordinate; only the
    // owner's edition (or one authorized from it) moves the Community.
    const c = v2Community();
    const forger = actor();
    const legacyRoleId = random32();
    const legacyRole = c.edition({
      vsk: "1",
      eid: legacyRoleId,
      content: {
        role_id: bytesToHex(legacyRoleId),
        name: "Mods",
        position: 1,
        permissions: Permissions.KICK.toString(),
        scope: { kind: "server" },
        color: 0,
      },
      by: c.owner,
      marked: false,
    });
    const member = actor();
    const legacyGrant = c.edition({
      vsk: "3",
      eid: c.grantEid(member.pk),
      content: { member: member.pk, role_ids: [bytesToHex(legacyRoleId)] },
      by: c.owner,
      marked: false,
    });
    const forged = c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: ADMIN_BITS.toString() },
      by: forger,
    });
    const folded = fold(c, [legacyRole.event, legacyGrant.event, forged.event]);
    expect(folded.rolesV2).toBeUndefined();
    expect(hasPermission(folded.roster, member.pk, Permissions.KICK)).toBe(
      true,
    );
    expect(hasPermission(folded.roster, forger.pk, Permissions.BAN)).toBe(
      false,
    );
  });

  it("makes legacy vsk 1 Roles stand for nothing after the switch", () => {
    const c = v2Community();
    const { events } = activated(c);
    const legacyRoleId = random32();
    const stale = actor();
    const legacyRole = c.edition({
      vsk: "1",
      eid: legacyRoleId,
      content: {
        role_id: bytesToHex(legacyRoleId),
        name: "Old admins",
        position: 1,
        permissions: Permissions.BAN.toString(),
        scope: { kind: "server" },
        color: 0,
      },
      by: c.owner,
      marked: false,
    });
    const legacyGrant = c.edition({
      vsk: "3",
      eid: c.grantEid(stale.pk),
      content: { member: stale.pk, role_ids: [bytesToHex(legacyRoleId)] },
      by: c.owner,
      marked: false,
    });
    const folded = fold(c, [...events, legacyRole.event, legacyGrant.event]);
    expect(folded.rolesV2).toBe(true);
    expect(hasPermission(folded.roster, stale.pk, Permissions.BAN)).toBe(false);
  });

  it("refuses an unmarked vsk 13 edition (CORD-04 §1)", () => {
    const c = v2Community();
    const { admin, events } = activated(c);
    // Replace the Role with an unmarked copy: no older client wrote vsk 13, so
    // an unmarked one is refused in every Community.
    const unmarked = c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
      marked: false,
    });
    const folded = fold(c, [unmarked.event, events[1], events[2]]);
    expect(folded.rolesV2).toBeUndefined();
    expect(hasPermission(folded.roster, admin.pk, Permissions.BAN)).toBe(false);
  });

  it("stays moved for a tracking reader whose relay later withholds @everyone", () => {
    const c = v2Community();
    const { events } = activated(c);
    expect(fold(c, events, true).rolesV2).toBe(true);
    _resetControlMemosForTests();
    // The same plane minus @everyone: a tracking reader keeps the move.
    expect(fold(c, events.slice(1), true).rolesV2).toBe(true);
    _resetControlMemosForTests();
    // A one-shot reader holding nothing has nothing to stay on.
    expect(fold(c, events.slice(1), false).rolesV2).toBeUndefined();
  });
});

describe("rank and @everyone (CORD-04 §3)", () => {
  it("unions @everyone's bits into every member's effective permissions", () => {
    const c = v2Community();
    const { events } = activated(c);
    const folded = fold(c, events);
    const roleless = actor().pk;
    expect(effectivePermissions(folded.roster, roleless)).toBe(
      EVERYONE_DEFAULTS,
    );
    // ...and @everyone carries no rank, so it lets nobody act on anybody.
    expect(
      canActOnMember(
        folded.roster,
        roleless,
        c.owner.pk,
        actor().pk,
        1n << 14n, // SEND_MESSAGES, an @everyone default
      ),
    ).toBe(false);
  });

  it("orders rank keys bytewise, lower first, and keeps peers peers", () => {
    const c = v2Community();
    const top = activated(c, { rank: "B" });
    const mid = random32();
    const midHolder = actor();
    const peer = actor();
    const role = c.edition({
      vsk: "13",
      eid: mid,
      content: {
        role_id: bytesToHex(mid),
        name: "Mods",
        rank: "a", // 0x61 > 0x42 "B": lower authority than "B"
        permissions: Permissions.KICK.toString(),
        color: 0,
      },
      by: c.owner,
    });
    const g1 = c.edition({
      vsk: "3",
      eid: c.grantEid(midHolder.pk),
      content: { member: midHolder.pk, role_ids: [bytesToHex(mid)] },
      by: c.owner,
    });
    const g2 = c.edition({
      vsk: "3",
      eid: c.grantEid(peer.pk),
      content: { member: peer.pk, role_ids: [bytesToHex(mid)] },
      by: c.owner,
    });
    const folded = fold(c, [...top.events, role.event, g1.event, g2.event]);
    const can = (a: string, t: string) =>
      canActOnMember(folded.roster, a, c.owner.pk, t, Permissions.KICK);
    expect(can(top.admin.pk, midHolder.pk)).toBe(true);
    expect(can(midHolder.pk, top.admin.pk)).toBe(false);
    expect(can(midHolder.pk, peer.pk)).toBe(false);
    expect(can(midHolder.pk, actor().pk)).toBe(true);
  });
});

describe("editions under v2 authority", () => {
  it("honors a v2 admin's Channel edition citing their Grant", () => {
    const c = v2Community();
    const { admin, grantHash, events } = activated(c);
    const channelId = random32();
    const channel = c.edition({
      vsk: "2",
      eid: channelId,
      content: { name: "general", private: false },
      by: admin,
      vac: c.vac(admin.pk, 1n, grantHash),
    });
    const folded = fold(c, [...events, channel.event]);
    expect(folded.channels.get(bytesToHex(channelId))?.name).toBe("general");
  });

  it("satisfies a v2 admin's citation against the marked Grant hash", () => {
    // The Refounding gate (`concord-rekey-watch.ts`) reads `citationSatisfied`
    // against `folded.heads`: the head hash must be the MARKED form, the one
    // a v2 writer cites, or every v2 admin's rotation parks forever.
    const c = v2Community();
    const { admin, grantHash, events } = activated(c);
    const folded = fold(c, events);
    const vac = ["vac", ...c.vac(admin.pk, 1n, grantHash)];
    expect(
      citationSatisfied(folded, c.cid, admin.pk, citationFromTags([vac])),
    ).toBe(true);
  });

  it("drops a banned v2 admin's authority", () => {
    const c = v2Community();
    const { admin, events } = activated(c);
    const banlist = c.edition({
      vsk: "4",
      eid: coordinate(c.cid, "concord/banlist"),
      content: [admin.pk],
      by: c.owner,
    });
    const folded = fold(c, [...events, banlist.event]);
    expect(folded.banned.has(admin.pk)).toBe(true);
    expect(hasPermission(folded.roster, admin.pk, Permissions.BAN)).toBe(false);
  });

  it("refuses a Role that claims a rank at or above its signer", () => {
    const c = v2Community();
    const { admin, grantHash, events } = activated(c, { rank: "M" });
    const selfRole = random32();
    const promoted = c.edition({
      vsk: "13",
      eid: selfRole,
      content: {
        role_id: bytesToHex(selfRole),
        name: "Usurpers",
        rank: "M",
        permissions: Permissions.BAN.toString(),
        color: 0,
      },
      by: admin,
      vac: c.vac(admin.pk, 1n, grantHash),
    });
    const folded = fold(c, [...events, promoted.event]);
    expect(folded.roster.roles.map((r) => r.roleId)).not.toContain(
      bytesToHex(selfRole),
    );
  });
});

describe("the legacy Roster is untouched", () => {
  it("folds a Community that never switched exactly as before", () => {
    const c = v2Community();
    const roleId = random32();
    const member = actor();
    const role = c.edition({
      vsk: "1",
      eid: roleId,
      content: {
        role_id: bytesToHex(roleId),
        name: "Mods",
        position: 1,
        permissions: Permissions.BAN.toString(),
        scope: { kind: "server" },
        color: 0,
      },
      by: c.owner,
      marked: false,
    });
    const grant = c.edition({
      vsk: "3",
      eid: c.grantEid(member.pk),
      content: { member: member.pk, role_ids: [bytesToHex(roleId)] },
      by: c.owner,
      marked: false,
    });
    const folded = fold(c, [role.event, grant.event]);
    expect(folded.rolesV2).toBeUndefined();
    expect(folded.roster.everyone).toBeUndefined();
    expect(hasPermission(folded.roster, member.pk, Permissions.BAN)).toBe(true);
  });
});

describe("a member already on the held Banlist does not head it (CORD-04 §4)", () => {
  // The legacy half is grimoire's own (`control.test.ts`); this pins the
  // library's for a Community on Roles v2, where no Tenure seals the admin.
  it("a banned v2 admin cannot lift their own ban", () => {
    const c = v2Community();
    const { admin, grantHash, events } = activated(c);
    const eid = coordinate(c.cid, "concord/banlist");
    const ban = c.edition({
      vsk: "4",
      eid,
      content: [admin.pk],
      by: c.owner,
    });
    const lift = c.edition({
      vsk: "4",
      eid,
      content: [],
      by: admin,
      version: 2n,
      prev: ban.hash,
      vac: c.vac(admin.pk, 1n, grantHash),
    });
    const folded = fold(c, [...events, ban.event, lift.event]);
    expect([...folded.banned]).toEqual([admin.pk]);
  });
});

describe("rules the library's legacy fold diverges on, held in v2 mode", () => {
  // Differential run of `control.test.ts` through the library's fold found
  // these four disagreeing on the LEGACY Roster, which grimoire keeps folding
  // itself. They are pinned here for the v2 path, the one this adopts.

  it("keeps the first 500 Banlist entries that stand (CORD-04 §4)", () => {
    const c = v2Community();
    const { events } = activated(c);
    const list = [
      c.owner.pk,
      ...Array.from({ length: 501 }, () => bytesToHex(random32())),
    ];
    const banlist = c.edition({
      vsk: "4",
      eid: coordinate(c.cid, "concord/banlist"),
      content: list,
      by: c.owner,
    });
    const folded = fold(c, [...events, banlist.event]);
    expect(folded.banned.size).toBe(500);
    expect(folded.banned.has(c.owner.pk)).toBe(false);
    expect(folded.banned.has(list[501])).toBe(false);
  });

  it("refuses a Role carrying a bit its signer lacks (CORD-04 §3)", () => {
    const c = v2Community();
    const { admin, grantHash, events } = activated(c, {
      bits: Permissions.MANAGE_ROLES,
    });
    const r = random32();
    const role = c.edition({
      vsk: "13",
      eid: r,
      content: {
        role_id: bytesToHex(r),
        name: "Z",
        rank: "Z",
        permissions: Permissions.BAN.toString(),
        color: 0,
      },
      by: admin,
      vac: c.vac(admin.pk, 1n, grantHash),
    });
    const folded = fold(c, [...events, role.event]);
    expect(folded.roster.roles.map((x) => x.roleId)).not.toContain(
      bytesToHex(r),
    );
  });

  it("seats an uncited Role and Grant on rank alone (CORD-04 §5)", () => {
    const c = v2Community();
    const { admin, events } = activated(c, {
      bits: Permissions.MANAGE_ROLES | Permissions.KICK,
    });
    const r = random32();
    const member = actor();
    const role = c.edition({
      vsk: "13",
      eid: r,
      content: {
        role_id: bytesToHex(r),
        name: "Z",
        rank: "Z",
        permissions: Permissions.KICK.toString(),
        color: 0,
      },
      by: admin,
    });
    const grant = c.edition({
      vsk: "3",
      eid: c.grantEid(member.pk),
      content: { member: member.pk, role_ids: [bytesToHex(r)] },
      by: admin,
    });
    const folded = fold(c, [...events, role.event, grant.event]);
    expect(hasPermission(folded.roster, member.pk, Permissions.KICK)).toBe(
      true,
    );
  });

  it("stands a Grant naming an unknown Role, handing out the rest (CORD-04 §3)", () => {
    const c = v2Community();
    const { roleId, events } = activated(c);
    const member = actor();
    const grant = c.edition({
      vsk: "3",
      eid: c.grantEid(member.pk),
      content: {
        member: member.pk,
        role_ids: [bytesToHex(random32()), bytesToHex(roleId)],
      },
      by: c.owner,
    });
    const folded = fold(c, [...events, grant.event]);
    expect(hasPermission(folded.roster, member.pk, Permissions.BAN)).toBe(true);
  });
});

describe("loading the library", () => {
  it("is not needed for a Community that never published @everyone", () => {
    const c = v2Community();
    const roleId = random32();
    const legacy = c.edition({
      vsk: "1",
      eid: roleId,
      content: {
        role_id: bytesToHex(roleId),
        name: "Mods",
        position: 1,
        permissions: "8",
        scope: { kind: "server" },
        color: 0,
      },
      by: c.owner,
      marked: false,
    });
    expect(needsRolesV2(openControlEditions([legacy.event]), c.cid)).toBe(
      false,
    );
  });

  it("is needed once any vsk 13 edition sits at @everyone", () => {
    const c = v2Community();
    expect(needsRolesV2(openControlEditions(activated(c).events), c.cid)).toBe(
      true,
    );
  });
});

describe("deletion and the legacy list (CORD-04 §2)", () => {
  it("takes a deleted Role from every holder", () => {
    const c = v2Community();
    const { admin, roleId, events } = activated(c);
    const prev = markedHashOf(events[1]);
    const deletion = c.edition({
      vsk: "13",
      eid: roleId,
      content: { role_id: bytesToHex(roleId), deleted: true },
      by: c.owner,
      version: 2n,
      prev,
    });
    const folded = fold(c, [...events, deletion.event]);
    expect(folded.rolesV2).toBe(true);
    expect(hasPermission(folded.roster, admin.pk, Permissions.BAN)).toBe(false);
    expect(folded.roster.roles).toHaveLength(0);
  });

  it("counts an unmarked Channel edition only for a Channel the switch listed", () => {
    const c = v2Community();
    const listed = random32();
    const unlisted = random32();
    const genesis = (id: Uint8Array, name: string) =>
      c.edition({
        vsk: "2",
        eid: id,
        content: { name, private: false },
        by: c.owner,
        marked: false,
      }).event;
    const everyone = c.edition({
      vsk: "13",
      eid: c.everyone,
      content: {
        permissions: EVERYONE_DEFAULTS.toString(),
        legacy: [bytesToHex(listed)],
      },
      by: c.owner,
    });
    const folded = fold(c, [
      genesis(listed, "general"),
      // Unmarked and unlisted: a replay from another Community, say.
      genesis(unlisted, "replayed"),
      everyone.event,
    ]);
    expect(folded.rolesV2).toBe(true);
    expect(folded.channels.get(bytesToHex(listed))?.name).toBe("general");
    expect(folded.channels.has(bytesToHex(unlisted))).toBe(false);
  });
});

/** The marked hash of an already-built edition, for chaining the next one. */
function markedHashOf(e: OpenedEvent): Uint8Array {
  const tag = (n: string) => e.tags.find((t) => t[0] === n)?.[1];
  const prev = tag("ep");
  return markedHash(
    hexToBytes(tag("eid")!),
    BigInt(tag("ev")!),
    prev ? hexToBytes(prev) : undefined,
    e.content,
    e.author,
  );
}

describe("inputs the adapter must hand over (review of #476)", () => {
  /** A Writers ledger (vsk 18): the library derives the Control address for it. */
  function writers(c: V2Community, by: { sk: Uint8Array; pk: string }) {
    const channel = random32();
    return c.edition({
      vsk: "18",
      eid: coordinate(c.cid, "concord/writers", channel),
      content: {
        channel: bytesToHex(channel),
        ledger: [{ at: 1_800_000_000_000, open: true }],
      },
      by,
      // The library reads a ledger entry only within ten minutes of its rumor.
      createdAt: 1_800_000_000,
    }).event;
  }

  it("folds a v2 Community whose plane carries a Writers ledger", () => {
    const c = v2Community();
    const { admin, events } = activated(c);
    const folded = fold(c, [...events, writers(c, c.owner)]);
    expect(folded.rolesV2).toBe(true);
    expect(hasPermission(folded.roster, admin.pk, Permissions.BAN)).toBe(true);
  });

  it("keeps a legacy Community on its own fold when a key holder plants @everyone and a ledger", () => {
    const c = v2Community();
    const mallory = actor();
    const roleId = random32();
    const member = actor();
    const legacy = [
      c.edition({
        vsk: "1",
        eid: roleId,
        content: {
          role_id: bytesToHex(roleId),
          name: "Mods",
          position: 1,
          permissions: Permissions.KICK.toString(),
          scope: { kind: "server" },
          color: 0,
        },
        by: c.owner,
        marked: false,
      }).event,
      c.edition({
        vsk: "3",
        eid: c.grantEid(member.pk),
        content: { member: member.pk, role_ids: [bytesToHex(roleId)] },
        by: c.owner,
        marked: false,
      }).event,
    ];
    const planted = [
      c.edition({
        vsk: "13",
        eid: c.everyone,
        content: { permissions: ADMIN_BITS.toString() },
        by: mallory,
      }).event,
      writers(c, mallory),
    ];
    const folded = fold(c, [...legacy, ...planted]);
    expect(folded.rolesV2).toBeUndefined();
    expect(hasPermission(folded.roster, member.pk, Permissions.KICK)).toBe(
      true,
    );
  });

  it("folds a Refounded v2 Community from its snapshot, not older fragments", () => {
    // Old epoch: metadata v1 → v2. The compaction carries v4, whose
    // predecessor v3 nobody serves any more, plus the Roster.
    const c = v2Community();
    const { events } = activated(c);
    const m1 = c.edition({
      vsk: "0",
      eid: c.cid,
      content: { name: "old1", relays: [] },
      by: c.owner,
    });
    const m2 = c.edition({
      vsk: "0",
      eid: c.cid,
      content: { name: "old2", relays: [] },
      by: c.owner,
      version: 2n,
      prev: m1.hash,
    });
    const m4 = c.edition({
      vsk: "0",
      eid: c.cid,
      content: { name: "NEW4", relays: [] },
      by: c.owner,
      version: 4n,
      prev: random32(),
    });
    const snapshot = [...events, m4.event];
    const folded = fold(c, [m1.event, m2.event, ...snapshot], true, snapshot);
    expect(folded.rolesV2).toBe(true);
    expect(folded.metadata?.name).toBe("NEW4");
    expect(folded.incomplete).toEqual([]);
  });

  it("keeps an entity the Refounding has not re-wrapped yet (CORD-06 §5)", () => {
    // Half a compaction: @everyone and the Role made it into the new epoch,
    // the admin's Grant did not. Its old-epoch copy still stands.
    const c = v2Community();
    const { admin, events } = activated(c);
    const folded = fold(c, events, true, [events[0], events[1]]);
    expect(folded.rolesV2).toBe(true);
    expect(hasPermission(folded.roster, admin.pk, Permissions.BAN)).toBe(true);
  });
});
