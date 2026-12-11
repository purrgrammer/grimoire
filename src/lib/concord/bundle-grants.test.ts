/**
 * CORD-03 §5 Delivery (Path 1) on a Community on Roles v2, folded by the
 * library: which Channel grants of an invite bundle a reader keeps. The fold
 * is hand-minted from the spec (`src/test/concord-roles-v2.ts`).
 *
 * "A delivered key is adopted only by a member the reader's own fold says is
 * entitled, from a deliverer it says holds the key's Channel and hasn't
 * banned, at an epoch no more than 1024 past the one it holds."
 */

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";

import { entitledBundle } from "./bundle-grants";
import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} from "./control";
import { bytesToHex, random32 } from "./derive";
import type { InviteBundle } from "./invite";
import { Permissions } from "./roles";
import { _resetRolesV2ForTests, isRolesV2Fold } from "./roles-v2";
import {
  actor,
  coordinate,
  EVERYONE_DEFAULTS,
  v2Community,
  type V2Community,
} from "@/test/concord-roles-v2";

function aclEid(cid: Uint8Array, scope: Uint8Array, target: Uint8Array) {
  const k = new TextEncoder().encode("role");
  const inner = new Uint8Array(k.length + 32);
  inner.set(k, 0);
  inner.set(target, k.length);
  const outer = new Uint8Array(64);
  outer.set(scope, 0);
  outer.set(sha256(inner), 32);
  return coordinate(cid, "concord/acl", sha256(outer));
}

/** Owner switches; "Staff" may read #staff (private); two Staff, one outsider. */
function community(c: V2Community) {
  const role = random32();
  const channel = random32();
  const staff = actor();
  const staff2 = actor();
  const outsider = actor();
  const grant = (m: string) =>
    c.edition({
      vsk: "3",
      eid: c.grantEid(m),
      content: { member: m, role_ids: [bytesToHex(role)] },
      by: c.owner,
    }).event;
  const events = [
    c.edition({
      vsk: "0",
      eid: c.cid,
      content: { name: "Lantern Club" },
      by: c.owner,
    }).event,
    c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    }).event,
    c.edition({
      vsk: "13",
      eid: role,
      content: {
        role_id: bytesToHex(role),
        name: "Staff",
        rank: "S",
        permissions: "0",
        color: 0,
      },
      by: c.owner,
    }).event,
    grant(staff.pk),
    grant(staff2.pk),
    c.edition({
      vsk: "2",
      eid: channel,
      content: { name: "staff", private: true },
      by: c.owner,
    }).event,
    c.edition({
      vsk: "14",
      eid: aclEid(c.cid, channel, role),
      content: {
        scope: bytesToHex(channel),
        target: { kind: "role", id: bytesToHex(role) },
        allow: (
          Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY
        ).toString(),
        deny: "0",
      },
      by: c.owner,
    }).event,
  ];
  const folded = foldControlState(
    openControlEditions(events),
    c.cid,
    c.owner.pk,
    undefined,
    undefined,
    false,
    { root: c.root, rootEpoch: 0n },
  );
  return { folded, channel: bytesToHex(channel), staff, staff2, outsider };
}

function bundleOf(
  c: V2Community,
  channel: string,
  epoch: number | string = 1,
): InviteBundle {
  return {
    community_id: c.cidHex,
    owner: c.owner.pk,
    owner_salt: bytesToHex(random32()),
    community_root: bytesToHex(c.root),
    root_epoch: 0,
    name: "Lantern Club",
    relays: [],
    channels: [
      {
        id: channel,
        key: bytesToHex(random32()),
        epoch: epoch as number,
        name: "staff",
      },
    ],
  };
}

const kept = (r: { bundle: InviteBundle }) => (r.bundle.channels ?? []).length;

beforeAll(async () => {
  const c = v2Community();
  const editions = openControlEditions([
    c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    }).event,
  ]);
  await prepareControlFold(editions, c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
});

describe("invite bundle grants on Roles v2 (CORD-03 §5, CORD-04 §8)", () => {
  it("folds as Roles v2", () => {
    const c = v2Community();
    expect(isRolesV2Fold(community(c).folded)).toBe(true);
  });

  it("keeps a Staff member's key from the owner or another Staff member", () => {
    const c = v2Community();
    const x = community(c);
    for (const sender of [c.owner.pk, x.staff2.pk, undefined]) {
      const r = entitledBundle(
        bundleOf(c, x.channel),
        x.folded,
        x.staff.pk,
        sender,
      );
      expect([kept(r), r.refused]).toEqual([1, 0]);
    }
  });

  it("refuses the key for a reader the Channel's ACL does not let read it", () => {
    const c = v2Community();
    const x = community(c);
    const r = entitledBundle(
      bundleOf(c, x.channel),
      x.folded,
      x.outsider.pk,
      c.owner.pk,
    );
    expect([kept(r), r.refused]).toEqual([0, 1]);
  });

  it("refuses a key from a sender the fold does not say holds the Channel", () => {
    const c = v2Community();
    const x = community(c);
    const r = entitledBundle(
      bundleOf(c, x.channel),
      x.folded,
      x.staff.pk,
      x.outsider.pk,
    );
    expect([kept(r), r.refused]).toEqual([0, 1]);
  });

  it("refuses an epoch more than 1024 past the held one, or not an integer", () => {
    const c = v2Community();
    const x = community(c);
    for (const epoch of [1025, Number.MAX_SAFE_INTEGER, "x", -1, 1.5]) {
      const r = entitledBundle(
        bundleOf(c, x.channel, epoch),
        x.folded,
        x.staff.pk,
        c.owner.pk,
      );
      expect([kept(r), r.refused]).toEqual([0, 1]);
    }
    const held = new Map([[x.channel, 10]]);
    const near = entitledBundle(
      bundleOf(c, x.channel, 1034),
      x.folded,
      x.staff.pk,
      c.owner.pk,
      held,
    );
    expect([kept(near), near.refused]).toEqual([1, 0]);
    // At or below the held epoch it adds nothing, and isn't a refusal.
    const stale = entitledBundle(
      bundleOf(c, x.channel, 10),
      x.folded,
      x.staff.pk,
      c.owner.pk,
      held,
    );
    expect([kept(stale), stale.refused]).toEqual([0, 0]);
  });

  it("judges nothing on a fold with no genesis metadata: every private grant is refused", () => {
    const c = v2Community();
    const x = community(c);
    const empty = foldControlState([], c.cid, c.owner.pk);
    const r = entitledBundle(
      bundleOf(c, x.channel),
      empty,
      x.staff.pk,
      c.owner.pk,
    );
    expect([kept(r), r.refused]).toEqual([0, 1]);
  });
});
