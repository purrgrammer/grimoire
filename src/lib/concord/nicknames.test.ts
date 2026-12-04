/**
 * Nicknames (CORD-04 §10): kind 3315 Guestbook rumors, folded by
 * `nicknamesOf` against the Roster as it stands.
 *
 * Fixtures are hand-minted from the spec (`src/test/concord-roles-v2.ts`).
 * On `main` nothing reads 3315 at all.
 */

import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} from "./control";
import { bytesToHex, random32 } from "./derive";
import { KIND_NICKNAME, KIND_TIMEOUT } from "./kinds";
import { Permissions } from "./roles";
import { _resetRolesV2ForTests, nicknamesOf, timeoutsOf } from "./roles-v2";
import { buildRumor, type OpenedEvent } from "./stream";
import {
  actor,
  coordinate,
  EVERYONE_DEFAULTS,
  v2Community,
  type Actor,
  type V2Community,
} from "@/test/concord-roles-v2";

const NOW = Math.floor(Date.now() / 1000);

beforeAll(async () => {
  const c = v2Community();
  await prepareControlFold(openControlEditions(setup(c).events), c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
});

/** Owner switches; a Mod (rank "T": MANAGE_NICKNAMES, MODERATE_MEMBERS), a senior (rank "B"). */
function setup(c: V2Community, everyone: bigint = EVERYONE_DEFAULTS) {
  const mod = actor();
  const senior = actor();
  const modRole = random32();
  const seniorRole = random32();
  const role = (id: Uint8Array, rank: string, bits: bigint) =>
    c.edition({
      vsk: "13",
      eid: id,
      content: {
        role_id: bytesToHex(id),
        name: rank,
        rank,
        permissions: bits.toString(),
        color: 0,
      },
      by: c.owner,
    }).event;
  const grantOf = (who: Actor, id: Uint8Array) =>
    c.edition({
      vsk: "3",
      eid: c.grantEid(who.pk),
      content: { member: who.pk, role_ids: [bytesToHex(id)] },
      by: c.owner,
    });
  const modGrant = grantOf(mod, modRole);
  return {
    mod,
    senior,
    vac: ["vac", ...c.vac(mod.pk, 1n, modGrant.hash)],
    events: [
      c.edition({
        vsk: "13",
        eid: c.everyone,
        content: { permissions: everyone.toString() },
        by: c.owner,
      }).event,
      role(
        modRole,
        "T",
        Permissions.MANAGE_NICKNAMES | Permissions.MODERATE_MEMBERS,
      ),
      role(seniorRole, "B", 0n),
      modGrant.event,
      grantOf(senior, seniorRole).event,
    ],
  };
}

function fold(c: V2Community, events: OpenedEvent[]) {
  return foldControlState(
    openControlEditions(events),
    c.cid,
    c.owner.pk,
    undefined,
    undefined,
    true,
    { root: c.root, rootEpoch: 0n },
  );
}

/** A Guestbook rumor (3315 by default), as the store hands it back. */
function gb(
  by: Actor,
  tags: string[][],
  content: string,
  at = NOW - 600,
  kind = KIND_NICKNAME,
): OpenedEvent {
  const rumor = buildRumor({
    kind,
    content,
    tags,
    pubkey: by.pk,
    createdAtSecs: at,
    ms: null,
  });
  return {
    rumorId: rumor.id,
    author: by.pk,
    kind,
    content,
    tags,
    createdAt: at,
    ms: at * 1000,
    sealKind: 20013,
  };
}

describe("nicknamesOf on Roles v2 (CORD-04 §10)", () => {
  it("stands a member's own, on @everyone's CHANGE_NICKNAME", () => {
    const c = v2Community();
    const s = setup(c);
    const me = actor();
    const n = nicknamesOf(fold(c, s.events), [
      gb(me, [["p", me.pk]], "Lamplighter"),
    ]);
    expect(n.get(me.pk)).toBe("Lamplighter");
  });

  it("refuses a member's own when nobody gave them CHANGE_NICKNAME", () => {
    const c = v2Community();
    const s = setup(c, EVERYONE_DEFAULTS & ~Permissions.CHANGE_NICKNAME);
    const me = actor();
    const n = nicknamesOf(fold(c, s.events), [gb(me, [["p", me.pk]], "Nope")]);
    expect(n.size).toBe(0);
  });

  it("stands a moderator's name for someone they outrank, cited", () => {
    const c = v2Community();
    const s = setup(c);
    const target = actor();
    const n = nicknamesOf(fold(c, s.events), [
      gb(s.mod, [["p", target.pk], s.vac], "Newcomer"),
    ]);
    expect(n.get(target.pk)).toBe("Newcomer");
  });

  it("ignores another's name from a non-holder, uncited, for a senior, or for the owner", () => {
    const c = v2Community();
    const s = setup(c);
    const target = actor();
    const n = nicknamesOf(fold(c, s.events), [
      gb(actor(), [["p", target.pk]], "Prank"),
      gb(s.mod, [["p", target.pk]], "Uncited"),
      gb(s.mod, [["p", s.senior.pk], s.vac], "Junior"),
      gb(s.mod, [["p", c.owner.pk], s.vac], "Boss"),
    ]);
    expect(n.size).toBe(0);
  });

  it("drops a control character, cuts past 32 scalar values, and lets '' clear", () => {
    const c = v2Community();
    const s = setup(c);
    const [a, b, d] = [actor(), actor(), actor()];
    const n = nicknamesOf(fold(c, s.events), [
      gb(a, [["p", a.pk]], "bell\u0007"),
      gb(b, [["p", b.pk]], "🦊".repeat(40)),
      gb(d, [["p", d.pk]], "Old", NOW - 900),
      gb(d, [["p", d.pk]], "", NOW - 300),
    ]);
    expect(n.has(a.pk)).toBe(false);
    expect([...n.get(b.pk)!]).toHaveLength(32);
    expect(n.has(d.pk)).toBe(false);
  });

  it("drops a second p, one past the horizon, and a banned signer's", () => {
    const c = v2Community();
    const s = setup(c);
    const [a, b, banned] = [actor(), actor(), actor()];
    const ban = c.edition({
      vsk: "4",
      eid: coordinate(c.cid, "concord/banlist"),
      content: [banned.pk],
      by: c.owner,
    }).event;
    const n = nicknamesOf(fold(c, [...s.events, ban]), [
      gb(
        a,
        [
          ["p", a.pk],
          ["p", b.pk],
        ],
        "Two",
      ),
      gb(b, [["p", b.pk]], "Later", NOW + 2 * 3600),
      gb(banned, [["p", banned.pk]], "Ghost"),
    ]);
    expect(n.size).toBe(0);
  });

  it("names nobody with a member's own while their Timeout runs", () => {
    const c = v2Community();
    const s = setup(c);
    const me = actor();
    const folded = fold(c, s.events);
    const guestbook = [
      gb(
        s.mod,
        [["p", me.pk], ["until", String(NOW + 3600)], s.vac],
        "",
        NOW - 1200,
        KIND_TIMEOUT,
      ),
      gb(me, [["p", me.pk]], "Shouting", NOW - 2400),
    ];
    const n = nicknamesOf(folded, guestbook, timeoutsOf(folded, guestbook));
    expect(n.has(me.pk)).toBe(false);
  });
});

describe("nicknamesOf on the legacy Roster (CORD-04 §10)", () => {
  it("lets every member name themselves, and nobody name anyone else", () => {
    const c = v2Community();
    const me = actor();
    const other = actor();
    const legacy = fold(c, [
      c.edition({
        vsk: "0",
        eid: c.cid,
        content: { name: "Old", relays: [] },
        by: c.owner,
        marked: false,
      }).event,
    ]);
    expect(legacy.rolesV2).toBeUndefined();
    const n = nicknamesOf(legacy, [
      gb(me, [["p", me.pk]], "Me"),
      gb(me, [["p", other.pk]], "You"),
    ]);
    expect([...n]).toEqual([[me.pk, "Me"]]);
  });
});
