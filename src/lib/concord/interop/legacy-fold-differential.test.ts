/**
 * Differential: the legacy Roster, grimoire's fold against the library's.
 *
 * Plan item 3 of the Concord compliance work was to fold legacy Communities
 * (no `@everyone`, Roles at `vsk 1`) through `@applesauce/concord`'s
 * `foldControl`, as Roles v2 Communities already are. This file is why that
 * did not happen at 0.4.0: one plane, two folds, and the spec sentence that
 * decides between them.
 *
 *   - `ours`: grimoire's `foldControlState` (`control.ts`), the legacy fold
 *     every reader consumes;
 *   - `theirs`: the library's `foldControl`, legacy mode, at the version
 *     pinned in package.json.
 *
 * Each case pins BOTH answers. A case that starts failing on `theirs` after a
 * library bump is the signal to re-open the plan item
 * (`docs/concord-compliance.md`, "Plan item 3 outcome").
 *
 * Readings 1–4 are departures an adapter can guard from outside (drop what
 * the library seats, cite what it wants cited). Readings 20–24 are not: the
 * library refuses an edition the spec seats, and nothing a caller holds can
 * make it change its mind short of re-signing the edition as the owner.
 *
 * No keys sign anything here and nothing touches a network: the fold reads
 * opened rumors, whose seals were verified at ingest.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { foldControl } from "@applesauce/concord/helpers";
import type { CommunityState } from "@applesauce/concord";

import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  type FoldedControl,
} from "@/lib/concord/control";
import {
  banlistLocator,
  bytesToHex,
  communityIdOf,
  grantLocator,
  hex32,
  random32,
} from "@/lib/concord/derive";
import { citationToTag } from "@/lib/concord/edition";
import {
  VSK_BANLIST,
  VSK_CHANNEL,
  VSK_GRANT,
  VSK_ROLE,
} from "@/lib/concord/kinds";
import { Permissions, rolesOf } from "@/lib/concord/roles";
import { buildRumor, type OpenedEvent } from "@/lib/concord/stream";
import { editionHash } from "@/lib/concord/version";

const OWNER = getPublicKey(generateSecretKey());
const CID = communityIdOf(hex32(OWNER), random32());
const member = () => getPublicKey(generateSecretKey());

let seq = 0;

interface Entity {
  vsk: string;
  eid: Uint8Array;
}

/** An opened Control edition, as the store hands one to the fold. */
function edition(
  entity: Entity,
  content: unknown,
  opts: {
    author?: string;
    version?: bigint;
    prev?: Uint8Array;
    /** The signer's own Grant this edition cites (`vac`). */
    cite?: { eid: Uint8Array; version: bigint; hash: Uint8Array };
  } = {},
): OpenedEvent {
  const author = opts.author ?? OWNER;
  const body = JSON.stringify(content);
  const tags: string[][] = [
    ["vsk", entity.vsk],
    ["eid", bytesToHex(entity.eid)],
    ["ev", (opts.version ?? 1n).toString()],
    ...(opts.prev ? [["ep", bytesToHex(opts.prev)]] : []),
    ...(opts.cite
      ? [
          citationToTag({
            entityId: opts.cite.eid,
            version: opts.cite.version,
            editionHash: opts.cite.hash,
          }),
        ]
      : []),
  ];
  const createdAt = 1_700_000_000 + seq++;
  const rumor = buildRumor({
    kind: 3308,
    content: body,
    tags,
    pubkey: author,
    createdAtSecs: createdAt,
    ms: null,
  });
  return {
    rumorId: rumor.id,
    author,
    kind: rumor.kind,
    content: body,
    tags,
    createdAt,
    ms: createdAt * 1000,
    sealKind: 20014,
  };
}

const hashOf = (
  entity: Entity,
  version: bigint,
  content: unknown,
  prev?: Uint8Array,
) =>
  editionHash(
    entity.eid,
    version,
    prev,
    new TextEncoder().encode(JSON.stringify(content)),
  );

const roleEntity = (): Entity => ({ vsk: VSK_ROLE, eid: random32() });
const grantEntity = (who: string): Entity => ({
  vsk: VSK_GRANT,
  eid: grantLocator(CID, hex32(who)),
});
const BANLIST: Entity = { vsk: VSK_BANLIST, eid: banlistLocator(CID) };

const role = (entity: Entity, position: number, permissions: bigint) => ({
  role_id: bytesToHex(entity.eid),
  name: `role-${position}`,
  position,
  permissions: permissions.toString(),
  scope: { kind: "server" },
  color: 0,
});

/** Grimoire's legacy fold. */
function ours(events: OpenedEvent[]): FoldedControl {
  const folded = foldControlState(openControlEditions(events), CID, OWNER);
  expect(folded.rolesV2).toBeUndefined();
  return folded;
}

/** The library's fold over the same opened rumors (as `roles-v2.ts` maps them). */
function theirs(events: OpenedEvent[]): CommunityState {
  const state = foldControl(
    events.map((o) => ({
      rumor: {
        id: o.rumorId,
        pubkey: o.author,
        created_at: o.createdAt,
        kind: o.kind,
        tags: o.tags,
        content: o.content,
      },
      author: o.author,
      wrapId: o.rumorId,
      sealKind: 20014,
      ms: o.ms,
    })),
    {
      community_id: bytesToHex(CID),
      owner: OWNER,
      owner_salt: "",
      community_root: "",
      root_epoch: 0,
      channels: [],
      relays: [],
      name: "",
    },
  );
  expect(state.everyone).toBeUndefined();
  return state;
}

/** The names of the Roles a member holds, by each fold. */
const heldOurs = (f: FoldedControl, who: string) =>
  rolesOf(f.roster, who)
    .map((r) => r.name)
    .sort();
const heldTheirs = (s: CommunityState, who: string) =>
  (s.grants.get(who) ?? [])
    .map((id) => s.roles.find((r) => r.role_id === id && !r.deleted)?.name)
    .filter((name): name is string => name !== undefined)
    .sort();
const seatedOurs = (f: FoldedControl, e: Entity) =>
  f.roster.roles.some((r) => r.roleId === bytesToHex(e.eid));
const seatedTheirs = (s: CommunityState, e: Entity) =>
  s.roles.some((r) => r.role_id === bytesToHex(e.eid) && !r.deleted);

/**
 * An admin the owner seated at `position`, holding `permissions`: the signer
 * most cases judge. `cite` is the citation of that Grant an action carries.
 */
function seatedAdmin(position: number, permissions: bigint) {
  const pk = member();
  const adminRole = roleEntity();
  const grant = grantEntity(pk);
  const body = { member: pk, role_ids: [bytesToHex(adminRole.eid)] };
  return {
    pk,
    adminRole,
    grant,
    body,
    cite: { eid: grant.eid, version: 1n, hash: hashOf(grant, 1n, body) },
    base: [
      edition(adminRole, role(adminRole, position, permissions)),
      edition(grant, body),
    ],
  };
}

beforeEach(() => {
  _resetControlMemosForTests();
});

describe("legacy fold, readings 1–4: departures a guard could close from outside", () => {
  it("1. CORD-04 §4 'a reader keeps the first 500 entries that stand': the library keeps all 501", () => {
    const list = Array.from({ length: 501 }, member);
    const events = [edition(BANLIST, list)];
    expect(ours(events).banned.size).toBe(500);
    expect(ours(events).banned.has(list[500])).toBe(false);
    expect(theirs(events).banlist.size).toBe(501);
  });

  it("2. CORD-04 §3 'a Role carries only bits its signer holds': the library seats one carrying BAN from a signer without it", () => {
    const admin = seatedAdmin(1, Permissions.MANAGE_ROLES);
    const minted = roleEntity();
    const events = [
      ...admin.base,
      edition(
        minted,
        role(minted, 5, Permissions.MANAGE_ROLES | Permissions.BAN),
        { author: admin.pk, cite: admin.cite },
      ),
    ];
    expect(seatedOurs(ours(events), minted)).toBe(false);
    expect(seatedTheirs(theirs(events), minted)).toBe(true);
  });

  it("3. CORD-04 §5 a Role edition 'MAY omit vac and is then judged on rank alone': the library drops it", () => {
    const admin = seatedAdmin(1, Permissions.MANAGE_ROLES);
    const minted = roleEntity();
    const events = [
      ...admin.base,
      edition(minted, role(minted, 5, Permissions.MANAGE_ROLES), {
        author: admin.pk,
      }),
    ];
    expect(seatedOurs(ours(events), minted)).toBe(true);
    expect(seatedTheirs(theirs(events), minted)).toBe(false);
  });

  it("3. CORD-04 §5 the same for a Grant handing out a Role", () => {
    const admin = seatedAdmin(1, Permissions.MANAGE_ROLES);
    const mod = roleEntity();
    const who = member();
    const events = [
      ...admin.base,
      edition(mod, role(mod, 5, Permissions.MANAGE_MESSAGES)),
      edition(
        grantEntity(who),
        { member: who, role_ids: [bytesToHex(mod.eid)] },
        { author: admin.pk },
      ),
    ];
    expect(heldOurs(ours(events), who)).toEqual(["role-5"]);
    expect(heldTheirs(theirs(events), who)).toEqual([]);
  });

  it("4. CORD-04 §3 'a bit held through a Role beneath what you act on lends nothing there': the library counts it", () => {
    // The admin holds MANAGE_ROLES at position 1 and BAN at position 8. BAN
    // supports a Role at 9, never one at 5.
    const pk = member();
    const top = roleEntity();
    const low = roleEntity();
    const grant = grantEntity(pk);
    const body = {
      member: pk,
      role_ids: [bytesToHex(top.eid), bytesToHex(low.eid)],
    };
    const cite = { eid: grant.eid, version: 1n, hash: hashOf(grant, 1n, body) };
    const above = roleEntity();
    const below = roleEntity();
    const events = [
      edition(top, role(top, 1, Permissions.MANAGE_ROLES)),
      edition(low, role(low, 8, Permissions.BAN)),
      edition(grant, body),
      edition(above, role(above, 5, Permissions.BAN), { author: pk, cite }),
      edition(below, role(below, 9, Permissions.BAN), { author: pk, cite }),
    ];
    const g = ours(events);
    expect(seatedOurs(g, above)).toBe(false);
    expect(seatedOurs(g, below)).toBe(true);
    const l = theirs(events);
    expect(seatedTheirs(l, above)).toBe(true);
    expect(seatedTheirs(l, below)).toBe(true);
  });
});

describe("legacy fold, readings 20–24: editions the spec seats and the library refuses", () => {
  it("20. CORD-04 §1 'Folding across a Refounding': a compacted admin Grant (v2, dangling prev) is the fresh joiner's baseline; the library drops it", () => {
    // A compaction re-wraps each entity's current head only (CORD-06 §3), so
    // a reader that joined after the Refounding holds no v1 to link it to.
    const admin = seatedAdmin(1, Permissions.MANAGE_ROLES);
    const mod = roleEntity();
    const who = member();
    const events = [
      ...admin.base,
      edition(mod, role(mod, 5, Permissions.MANAGE_ROLES)),
      edition(
        grantEntity(who),
        { member: who, role_ids: [bytesToHex(mod.eid)] },
        { author: admin.pk, version: 2n, prev: random32(), cite: admin.cite },
      ),
    ];
    expect(heldOurs(ours(events), who)).toEqual(["role-5"]);
    expect(heldTheirs(theirs(events), who)).toEqual([]);
  });

  it("21. CORD-04 §1 the same for a compacted admin Role (v3, dangling prev)", () => {
    const admin = seatedAdmin(1, Permissions.MANAGE_ROLES);
    const edited = roleEntity();
    const events = [
      ...admin.base,
      edition(edited, role(edited, 5, Permissions.MANAGE_ROLES), {
        author: admin.pk,
        version: 3n,
        prev: random32(),
        cite: admin.cite,
      }),
    ];
    expect(seatedOurs(ours(events), edited)).toBe(true);
    expect(seatedTheirs(theirs(events), edited)).toBe(false);
  });

  it("22. CORD-04 §3 'the fold resolves top-down from the owner and has exactly one answer': an admin granting a member the Role that member minted", () => {
    // Senior admin (position 1), junior admin (position 2). The junior mints
    // a Role at 5; the senior then hands it to the junior and to a member.
    // Each edition rests on Roles strictly above what it touches. The library
    // sees a cycle (the Role rests on the junior's Grant entity, whose v2
    // names the Role), parks the Role and everything granting it.
    const senior = seatedAdmin(1, Permissions.MANAGE_ROLES);
    const junior = seatedAdmin(2, Permissions.MANAGE_ROLES);
    const minted = roleEntity();
    const who = member();
    const juniorV2 = {
      member: junior.pk,
      role_ids: [bytesToHex(junior.adminRole.eid), bytesToHex(minted.eid)],
    };
    const events = [
      ...senior.base,
      ...junior.base,
      edition(minted, role(minted, 5, Permissions.MANAGE_ROLES), {
        author: junior.pk,
        cite: junior.cite,
      }),
      edition(junior.grant, juniorV2, {
        author: senior.pk,
        version: 2n,
        prev: junior.cite.hash,
        cite: senior.cite,
      }),
      edition(
        grantEntity(who),
        { member: who, role_ids: [bytesToHex(minted.eid)] },
        { author: senior.pk, cite: senior.cite },
      ),
    ];
    const g = ours(events);
    expect(heldOurs(g, junior.pk)).toEqual(["role-2", "role-5"]);
    expect(heldOurs(g, who)).toEqual(["role-5"]);
    const l = theirs(events);
    expect(seatedTheirs(l, minted)).toBe(false);
    expect(heldTheirs(l, junior.pk)).toEqual(["role-2"]);
    expect(heldTheirs(l, who)).toEqual([]);
  });

  it("23. CORD-04 §3 'A Grant naming a Role that resolves to nothing still stands, handing out the rest': the library falls back to its predecessor", () => {
    const admin = seatedAdmin(1, Permissions.MANAGE_ROLES);
    const mod = roleEntity();
    const who = member();
    const grant = grantEntity(who);
    const v1 = { member: who, role_ids: [] as string[] };
    const ghost = bytesToHex(random32());
    const events = [
      ...admin.base,
      edition(mod, role(mod, 5, Permissions.MANAGE_MESSAGES)),
      edition(grant, v1),
      edition(
        grant,
        { member: who, role_ids: [ghost, bytesToHex(mod.eid)] },
        {
          author: admin.pk,
          version: 2n,
          prev: hashOf(grant, 1n, v1),
          cite: admin.cite,
        },
      ),
    ];
    expect(heldOurs(ours(events), who)).toEqual(["role-5"]);
    expect(heldTheirs(theirs(events), who)).toEqual([]);
  });

  it("24. CORD-03 §2 'A reader cuts a name past 64 bytes to the last whole character within 64': the library refuses the Channel", () => {
    const channel: Entity = { vsk: VSK_CHANNEL, eid: random32() };
    const events = [edition(channel, { name: "€".repeat(30), private: false })];
    expect(ours(events).channels.get(bytesToHex(channel.eid))?.name).toBe(
      "€".repeat(21),
    );
    expect(theirs(events).channels).toEqual([]);
  });
});

describe("legacy fold, readings 25–26: editions the spec refuses and the library seats", () => {
  it("25. CORD-04 §4 the list is 'replaced entire on every edit', its 'removals no rank checks': the library carries an entry the editor could not have banned", () => {
    // The owner bans a roleless member and a position-1 admin. A position-2
    // moderator then replaces the list. The moderator's list is the list;
    // the library keeps the admin banned because the moderator ranks below.
    const admin = seatedAdmin(1, Permissions.MANAGE_ROLES);
    const moderator = seatedAdmin(2, Permissions.BAN);
    const roleless = member();
    const next = member();
    const v1 = [roleless, admin.pk];
    const events = [
      ...admin.base,
      ...moderator.base,
      edition(BANLIST, v1),
      edition(BANLIST, [next], {
        author: moderator.pk,
        version: 2n,
        prev: hashOf(BANLIST, 1n, v1),
        cite: moderator.cite,
      }),
    ];
    expect([...ours(events).banned]).toEqual([next]);
    expect([...theirs(events).banlist].sort()).toEqual([next, admin.pk].sort());
  });

  it("26. CORD-04 §3 a Grant is 'never to the signer themselves': the library lets an admin strip their own Roles", () => {
    const admin = seatedAdmin(1, Permissions.MANAGE_ROLES);
    const events = [
      ...admin.base,
      edition(
        admin.grant,
        { member: admin.pk, role_ids: [] },
        {
          author: admin.pk,
          version: 2n,
          prev: admin.cite.hash,
          cite: admin.cite,
        },
      ),
    ];
    expect(heldOurs(ours(events), admin.pk)).toEqual(["role-1"]);
    expect(theirs(events).grants.get(admin.pk)).toEqual([]);
  });
});

describe("legacy fold: where the library had a rule grimoire lacked", () => {
  it("CORD-04 §4 'a member already on the held Banlist heads it only on a sealed standing': both keep a banned moderator banned", () => {
    // Was a hole on grimoire's side (docs/concord-compliance.md, "Plan item 3
    // outcome"): the owner bans a moderator without stripping their Grant, the
    // moderator publishes the next version, empty, and grimoire's fold took
    // the newest edition from any BAN holder. The library did not.
    const moderator = seatedAdmin(2, Permissions.BAN);
    const v1 = [moderator.pk];
    const events = [
      ...moderator.base,
      edition(BANLIST, v1),
      edition(BANLIST, [], {
        author: moderator.pk,
        version: 2n,
        prev: hashOf(BANLIST, 1n, v1),
        cite: moderator.cite,
      }),
    ];
    expect([...ours(events).banned]).toEqual([moderator.pk]);
    expect([...theirs(events).banlist]).toEqual([moderator.pk]);
  });
});
