/**
 * Property run for the Banlist fold (CORD-04 §1, §3, §4): random planes with
 * an honest chain and a banned moderator who publishes whatever they like —
 * lifts on any version and `prev`, through a second key they seated, beside
 * re-signed copies of the honest Roster.
 *
 * Two properties, on a plane before and behind a Refounding:
 *   1. every reader reads one list — a fresh one, and one whose floors come
 *      from folding the whole plane as it arrived, in any order;
 *   2. the moderator stays banned.
 *
 * The planes are random (keys included), so a failure prints the plane.
 */
import { describe, expect, it } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import {
  banlistLocator,
  bytesToHex,
  communityIdOf,
  grantLocator,
  hex32,
  random32,
} from "./derive";
import { citationToTag, type AuthorityCitation } from "./edition";
import { VSK_BANLIST, VSK_GRANT, VSK_ROLE } from "./kinds";
import { Permissions } from "./roles";
import { buildRumor } from "./stream";
import type { OpenedEvent } from "./stream";
import { editionHash } from "./version";
import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  type EntityHead,
} from "./control";

const OWNER = getPublicKey(generateSecretKey());
const CID = communityIdOf(hex32(OWNER), random32());
const banEid = banlistLocator(CID);
const banKey = bytesToHex(banEid);
let seq = 0;
let rngState = 12345;
const rnd = () => {
  rngState = (rngState * 1103515245 + 12345) & 0x7fffffff;
  return rngState / 0x7fffffff;
};
const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
function edition(o: {
  vsk: string;
  entityId: Uint8Array;
  content: unknown;
  author?: string;
  version?: bigint;
  prevHash?: Uint8Array;
  authority?: AuthorityCitation;
}): OpenedEvent {
  const version = o.version ?? 1n;
  const author = o.author ?? OWNER;
  const content = JSON.stringify(o.content);
  const tags: string[][] = [
    ["vsk", o.vsk],
    ["eid", bytesToHex(o.entityId)],
    ["ev", version.toString()],
    ...(o.prevHash ? [["ep", bytesToHex(o.prevHash)]] : []),
    ...(o.authority ? [citationToTag(o.authority)] : []),
  ];
  const createdAt = 1_700_000_000 + seq++;
  const rumor = buildRumor({
    kind: 3308,
    content,
    tags,
    pubkey: author,
    createdAtSecs: createdAt,
    ms: null,
  });
  return {
    rumorId: rumor.id,
    author,
    kind: rumor.kind,
    content,
    tags,
    createdAt,
    ms: createdAt * 1000,
    sealKind: 20014,
  };
}
/** The same edition bytes (so the same edition hash) under another signer. */
function copyOf(e: OpenedEvent, author: string): OpenedEvent {
  const rumor = buildRumor({
    kind: 3308,
    content: e.content,
    tags: e.tags,
    pubkey: author,
    createdAtSecs: e.createdAt,
    ms: null,
  });
  return { ...e, rumorId: rumor.id, author };
}
const hashOf = (e: Uint8Array, v: bigint, c: unknown, p?: Uint8Array) =>
  editionHash(e, v, p, new TextEncoder().encode(JSON.stringify(c)));
const seat = (position: number, permissions: bigint) => {
  const pk = getPublicKey(generateSecretKey());
  const roleId = random32();
  const role = {
    role_id: bytesToHex(roleId),
    name: `R${position}`,
    position,
    permissions: permissions.toString(),
  };
  const grantEid = grantLocator(CID, hex32(pk));
  const grant = { member: pk, role_ids: [role.role_id] };
  const grantHash = hashOf(grantEid, 1n, grant);
  return {
    pk,
    cite: { entityId: grantEid, version: 1n, editionHash: grantHash },
    events: [
      edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
      edition({ vsk: VSK_GRANT, entityId: grantEid, content: grant }),
    ],
  };
};
describe("the Banlist fold on random planes", () => {
  const run = (SNAP: boolean) => {
    let bad = 0;
    for (let n = 0; n < Number(process.env.BANLIST_PLANES ?? 80); n++) {
      const mods = [
        seat(1, Permissions.BAN | Permissions.MANAGE_ROLES),
        seat(2, Permissions.BAN | Permissions.MANAGE_ROLES),
        seat(2, Permissions.BAN),
        seat(3, Permissions.BAN),
      ];
      const M = mods[1];
      const stranger = getPublicKey(generateSecretKey());
      const members = [
        ...mods.map((m) => m.pk),
        getPublicKey(generateSecretKey()),
        getPublicKey(generateSecretKey()),
      ];
      const nodes: { version: bigint; hash: Uint8Array }[] = [];
      const ban: OpenedEvent[] = [];
      const base = SNAP ? BigInt(3 + Math.floor(rnd() * 3)) : 1n;
      const len = 3 + Math.floor(rnd() * 8);
      const banAt = Math.floor(rnd() * len);
      let tip: { version: bigint; hash: Uint8Array } | undefined = SNAP
        ? { version: base - 1n, hash: random32() }
        : undefined;
      const push = (
        list: string[],
        by: (typeof mods)[0] | undefined,
        on: typeof tip,
        author?: string,
      ) => {
        const version = (on?.version ?? 0n) + 1n;
        ban.push(
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: list,
            version,
            prevHash: on?.hash,
            ...(by
              ? { author: author ?? by.pk, authority: by.cite }
              : author
                ? { author }
                : {}),
          }),
        );
        const node = { version, hash: hashOf(banEid, version, list, on?.hash) };
        nodes.push(node);
        return node;
      };
      for (let i = 0; i < len; i++) {
        const after = i >= banAt;
        const by = after
          ? pick([undefined, mods[0]])
          : pick([undefined, undefined, mods[0], mods[2], mods[3], M]);
        let list = members.filter(
          (k) => k !== M.pk && k !== mods[0].pk && rnd() < 0.3,
        );
        if (after) list = [M.pk, ...list];
        const parent = tip;
        tip = push(list, by, parent);
        // an honest fork sibling now and then
        if (rnd() < 0.2) {
          const by2 = after
            ? pick([undefined, mods[0]])
            : pick([mods[0], mods[2], mods[3]]);
          const l2 = after ? [M.pk, members[4]] : [members[5]];
          const sib = push(l2, by2, parent);
          if (rnd() < 0.5) tip = sib;
        }
        // the attacker
        for (let k = 0; k < 2; k++) {
          if (rnd() < 0.5) continue;
          const r = rnd();
          const on =
            r < 0.4
              ? tip
              : r < 0.6
                ? pick(nodes)
                : r < 0.8
                  ? parent
                  : {
                      version: base + BigInt(Math.floor(rnd() * 14)),
                      hash: random32(),
                    };
          const who = rnd() < 0.8 ? M : undefined;
          push(
            members.filter((x) => x !== M.pk && rnd() < 0.2),
            who ?? mods[0],
            on,
            who ? undefined : stranger,
          );
        }
      }
      const roster = mods.flatMap((m) => m.events);
      // A second key the moderator seats, and its lifts.
      const puppet = getPublicKey(generateSecretKey());
      const puppetRoleId = random32();
      const puppetEid = grantLocator(CID, hex32(puppet));
      const puppetGrant = {
        member: puppet,
        role_ids: [bytesToHex(puppetRoleId)],
      };
      roster.push(
        edition({
          vsk: VSK_ROLE,
          entityId: puppetRoleId,
          content: {
            role_id: bytesToHex(puppetRoleId),
            name: "puppet",
            position: 3,
            permissions: Permissions.BAN.toString(),
          },
          author: M.pk,
          authority: M.cite,
        }),
        edition({
          vsk: VSK_GRANT,
          entityId: puppetEid,
          content: puppetGrant,
          author: M.pk,
          authority: M.cite,
        }),
      );
      const puppetSeat = {
        ...M,
        pk: puppet,
        cite: {
          entityId: puppetEid,
          version: 1n,
          editionHash: hashOf(puppetEid, 1n, puppetGrant),
        },
      };
      push([], puppetSeat, tip);
      push([], puppetSeat, {
        version: base + BigInt(Math.floor(rnd() * 14)),
        hash: random32(),
      });
      // Copies of honest Roster editions, re-signed by a key with no rank.
      for (const e of [...roster]) {
        if (rnd() < 0.15) roster.push(copyOf(e, stranger));
        else if (rnd() < 0.1) roster.push(copyOf(e, M.pk));
      }
      const all = [...roster, ...ban];
      const snap = SNAP
        ? new Set(
            ban
              .filter((e) => e.author !== M.pk || rnd() < 0.8)
              .map((e) => e.rumorId)
              .concat(rnd() < 0.5 ? roster.map((e) => e.rumorId) : []),
          )
        : undefined;
      if (snap && snap.size === 0) snap.add(ban[0].rumorId);
      _resetControlMemosForTests();
      const fresh = foldControlState(
        openControlEditions(all),
        CID,
        OWNER,
        undefined,
        snap,
      );
      for (let t = 0; t < 3; t++) {
        const order = [...all].sort(() => rnd() - 0.5);
        const floors = new Map<string, EntityHead>();
        const seen: OpenedEvent[] = [];
        for (const e of order) {
          seen.push(e);
          _resetControlMemosForTests();
          const partial = foldControlState(
            openControlEditions(seen),
            CID,
            OWNER,
            new Map(floors),
            snap,
          );
          for (const [eid, head] of partial.heads) {
            const p = floors.get(eid);
            if (!p || head.version > p.version) floors.set(eid, head);
          }
        }
        // Steady state: the floors that last fold raised, and nothing new.
        _resetControlMemosForTests();
        const folded = foldControlState(
          openControlEditions(seen),
          CID,
          OWNER,
          new Map(floors),
          snap,
        );
        const a = [...fresh.banned].sort().join(),
          b = [...folded.banned].sort().join();
        const ha = fresh.heads.get(banKey)?.version,
          hb = folded.heads.get(banKey)?.version;
        const mOut = !fresh.banned.has(M.pk) || !folded.banned.has(M.pk);
        if (a !== b || ha !== hb || folded.incomplete.length || mOut) {
          if (bad++ < 3)
            console.log("MISMATCH", n, t, {
              mOut,
              banAt,
              ha,
              hb,
              inc: folded.incomplete.length,
              fresh: fresh.banned.size,
              tr: folded.banned.size,
              plane: ban.map(
                (e) =>
                  `v${e.tags[2][1]} ${e.author === OWNER ? "O" : mods.findIndex((m) => m.pk === e.author)} ep=${(e.tags.find((x) => x[0] === "ep")?.[1] ?? "-").slice(0, 6)} [${(JSON.parse(e.content) as string[]).map((k) => members.indexOf(k)).join()}] ${snap ? (snap.has(e.rumorId) ? "S" : "-") : ""}`,
              ),
              order: order.map((e) => ban.indexOf(e)).filter((i) => i >= 0),
              floor: floors.get(banKey)?.version,
            });
        }
      }
    }
    expect(bad).toBe(0);
  };

  it("every reader reads one list and the banned moderator stays banned (epoch 0)", () => {
    run(false);
  }, 120_000);

  it("the same behind a Refounding (a snapshot of the current epoch)", () => {
    run(true);
  }, 120_000);
});
