import { beforeEach, describe, expect, it } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";

import {
  banlistLocator,
  bytesToHex,
  communityIdOf,
  grantLocator,
  hex32,
  inviteLinksLocator,
  pinsLocator,
  random32,
} from "./derive";
import { citationToTag, type AuthorityCitation } from "./edition";
import {
  VSK_BANLIST,
  VSK_CHANNEL,
  VSK_GRANT,
  VSK_INVITE_REGISTRY,
  VSK_METADATA,
  VSK_PINS,
  VSK_ROLE,
} from "./kinds";
import { ADMIN_ALL, effectivePermissions, Permissions } from "./roles";
import { buildRumor } from "./stream";
import { MAX_BANLIST_ENTRIES } from "./types";
import type { OpenedEvent } from "./stream";
import { editionHash } from "./version";
import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  type EntityHead,
} from "./control";

const ownerSk = generateSecretKey();
const OWNER = getPublicKey(ownerSk);
const SALT = random32();
const CID = communityIdOf(hex32(OWNER), SALT);

let seq = 0;

/**
 * A control edition as it arrives from the store: an OPENED kind-3308 rumor.
 * The seal signature and rumor-id integrity were proved at ingest, so the fold
 * only ever sees this shape.
 */
function edition(opts: {
  vsk: string;
  entityId: Uint8Array;
  content: unknown;
  author?: string;
  version?: bigint;
  prevHash?: Uint8Array;
  createdAt?: number;
  authority?: AuthorityCitation;
}): OpenedEvent {
  const version = opts.version ?? 1n;
  const author = opts.author ?? OWNER;
  const content = JSON.stringify(opts.content);
  const tags: string[][] = [
    ["vsk", opts.vsk],
    ["eid", bytesToHex(opts.entityId)],
    ["ev", version.toString()],
    ...(opts.prevHash ? [["ep", bytesToHex(opts.prevHash)]] : []),
    ...(opts.authority ? [citationToTag(opts.authority)] : []),
  ];
  const createdAt = opts.createdAt ?? 1_700_000_000 + seq++;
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

/** The hash the NEXT version of this entity must cite in `ep`. */
function hashOf(
  entityId: Uint8Array,
  version: bigint,
  content: unknown,
  prev?: Uint8Array,
) {
  return editionHash(
    entityId,
    version,
    prev,
    new TextEncoder().encode(JSON.stringify(content)),
  );
}

function fold(
  events: OpenedEvent[],
  priorHeads?: Map<string, EntityHead>,
  snapshotIds?: Set<string>,
) {
  return foldControlState(
    openControlEditions(events),
    CID,
    OWNER,
    priorHeads,
    snapshotIds,
  );
}

beforeEach(() => {
  _resetControlMemosForTests();
});

describe("metadata (vsk 0)", () => {
  it("folds an owner-signed edition at the community's own entity", () => {
    const folded = fold([
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "Test", relays: ["wss://a.example"] },
      }),
    ]);
    expect(folded.metadata?.name).toBe("Test");
  });

  it("drops an edition from someone with no authority", () => {
    // The self-promotion defense: an outsider's metadata edition is not
    // "the newest wins", it is not a candidate at all.
    const stranger = getPublicKey(generateSecretKey());
    const folded = fold([
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "Hijacked", relays: [] },
        author: stranger,
      }),
    ]);
    expect(folded.metadata).toBeUndefined();
  });

  it("refuses an oversize name — a read-side rule, not mere impoliteness", () => {
    // CORD-02 §6 caps a name at 64 bytes. The cap belongs on the reader too,
    // or one client renders a name every other refuses.
    const folded = fold([
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "x".repeat(65), relays: [] },
      }),
    ]);
    expect(folded.metadata).toBeUndefined();
  });

  it("ignores a vsk-0 edition at any entity other than the community id", () => {
    const folded = fold([
      edition({
        vsk: VSK_METADATA,
        entityId: random32(),
        content: { name: "Spoofed", relays: [] },
      }),
    ]);
    expect(folded.metadata).toBeUndefined();
  });
});

describe("channels (vsk 2)", () => {
  const channelId = random32();

  it("folds a channel definition", () => {
    const folded = fold([
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: { name: "general", private: false },
      }),
    ]);
    const def = folded.channels.get(bytesToHex(channelId))!;
    expect(def.name).toBe("general");
    expect(def.isPrivate).toBe(false);
    expect(def.deleted).toBe(false);
  });

  it("cuts a name past 64 bytes to the last whole character instead of refusing the edition", () => {
    // CORD-03 §2: "A reader cuts a `name` past 64 bytes to the last whole
    // character within 64." 21 × "€" (3 bytes) = 63; the 22nd would split.
    const folded = fold([
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: { name: "€".repeat(30), private: false },
      }),
    ]);
    const def = folded.channels.get(bytesToHex(channelId))!;
    expect(def.name).toBe("€".repeat(21));
    expect(def.metadata.name).toBe("€".repeat(21));
  });

  it("treats deletion as TERMINAL — a later head cannot lift it", () => {
    // CORD-03 §2: the id is never reused, and clients MAY discard the keys.
    // If the head could resurrect a channel, members who honored the discard
    // could never read it again while members who ignored it could — and no
    // rotation heals that split, because every fold agrees it is live.
    const v1 = { name: "general", private: false };
    const v2 = { name: "general", private: false, deleted: true };
    const v3 = { name: "general", private: false, deleted: false };
    const h1 = hashOf(channelId, 1n, v1);
    const h2 = hashOf(channelId, 2n, v2, h1);
    const folded = fold([
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: v1,
        version: 1n,
      }),
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: v2,
        version: 2n,
        prevHash: h1,
      }),
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: v3,
        version: 3n,
        prevHash: h2,
      }),
    ]);
    const def = folded.channels.get(bytesToHex(channelId))!;
    expect(def.deleted).toBe(true);
    expect(def.metadata.deleted).toBe(true);
  });

  it("does NOT let an unauthorized author's tombstone delete a channel", () => {
    // The everDeleted scan is gated by the same predicate the head was picked
    // with — otherwise anyone could erase a channel.
    const stranger = getPublicKey(generateSecretKey());
    const folded = fold([
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: { name: "general", private: false },
      }),
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: { name: "general", private: false, deleted: true },
        author: stranger,
        version: 2n,
      }),
    ]);
    expect(folded.channels.get(bytesToHex(channelId))!.deleted).toBe(false);
  });

  it("refuses a definition with a blank name", () => {
    const folded = fold([
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: { name: "", private: false },
      }),
    ]);
    expect(folded.channels.size).toBe(0);
  });
});

describe("banlist (vsk 4)", () => {
  const banEid = banlistLocator(CID);
  const victim = getPublicKey(generateSecretKey());

  it("folds an owner-signed banlist", () => {
    const folded = fold([
      edition({ vsk: VSK_BANLIST, entityId: banEid, content: [victim] }),
    ]);
    expect(folded.banned.has(victim)).toBe(true);
  });

  it("fails closed on an unauthorized head — the banlist reads EMPTY", () => {
    const stranger = getPublicKey(generateSecretKey());
    const folded = fold([
      edition({
        vsk: VSK_BANLIST,
        entityId: banEid,
        content: [victim],
        author: stranger,
      }),
    ]);
    expect(folded.banned.size).toBe(0);
  });

  it("never bans the OWNER, however authorized the edition", () => {
    // CORD-04 §2: the owner is supreme and unremovable. Since every honest
    // client drops every event from a banned npub (§4), honoring this would
    // let a BAN holder silence the owner in every member's client while the
    // fold still correctly honors their authority.
    const folded = fold([
      edition({ vsk: VSK_BANLIST, entityId: banEid, content: [OWNER, victim] }),
    ]);
    expect(folded.banned.has(OWNER)).toBe(false);
    expect(folded.banned.has(victim)).toBe(true);
    expect(folded.bannedAt.has(OWNER)).toBe(false);
  });

  it("records the newest ban time per npub, for phantom-member suppression", () => {
    const v1 = [victim];
    const h1 = hashOf(banEid, 1n, v1);
    const folded = fold([
      edition({
        vsk: VSK_BANLIST,
        entityId: banEid,
        content: v1,
        version: 1n,
        createdAt: 1_000,
      }),
      edition({
        vsk: VSK_BANLIST,
        entityId: banEid,
        content: [victim],
        version: 2n,
        prevHash: h1,
        createdAt: 2_000,
      }),
    ]);
    expect(folded.bannedAt.get(victim)).toBe(2_000);
  });

  it("stands each entry only if its signer strictly outranks that member", () => {
    // CORD-04 §4: a moderator holding BAN bans the members beneath them and
    // nobody else — not a superior, not a peer (equal cannot act on equal).
    // Holding BAN used to ban every npub on the list but the owner, so the
    // most junior BAN holder could silence an admin in every member's client.
    const admin = getPublicKey(generateSecretKey());
    const mod = getPublicKey(generateSecretKey());
    const peer = getPublicKey(generateSecretKey());
    const adminRoleId = random32();
    const modRoleId = random32();
    const adminRole = roleAt(adminRoleId, 1, Permissions.BAN);
    const modRole = roleAt(modRoleId, 5, Permissions.BAN);
    const modGrantEid = grantLocator(CID, hex32(mod));
    const modGrant = { member: mod, role_ids: [modRole.role_id] };
    const folded = fold([
      edition({ vsk: VSK_ROLE, entityId: adminRoleId, content: adminRole }),
      edition({ vsk: VSK_ROLE, entityId: modRoleId, content: modRole }),
      edition({
        vsk: VSK_GRANT,
        entityId: grantLocator(CID, hex32(admin)),
        content: { member: admin, role_ids: [adminRole.role_id] },
      }),
      edition({ vsk: VSK_GRANT, entityId: modGrantEid, content: modGrant }),
      edition({
        vsk: VSK_GRANT,
        entityId: grantLocator(CID, hex32(peer)),
        content: { member: peer, role_ids: [modRole.role_id] },
      }),
      edition({
        vsk: VSK_BANLIST,
        entityId: banEid,
        content: [admin, peer, victim],
        author: mod,
        authority: {
          entityId: modGrantEid,
          version: 1n,
          editionHash: hashOf(modGrantEid, 1n, modGrant),
        },
      }),
    ]);
    // The entries the mod cannot ban are skipped, never fatal to the edition.
    expect(folded.banned.has(victim)).toBe(true);
    expect(folded.banned.has(admin)).toBe(false);
    expect(folded.banned.has(peer)).toBe(false);
    expect(folded.bannedAt.has(victim)).toBe(true);
    expect(folded.bannedAt.has(admin)).toBe(false);
    expect(folded.bannedAt.has(peer)).toBe(false);
  });

  it("keeps the first 500 entries that STAND — a skipped entry takes no slot", () => {
    // CORD-04 §4. The owner heads the list and never stands, so the 500 kept
    // are the next 500; the 501st member is past the cap.
    const list = [
      OWNER,
      ...Array.from({ length: MAX_BANLIST_ENTRIES + 1 }, () =>
        bytesToHex(random32()),
      ),
    ];
    const folded = fold([
      edition({ vsk: VSK_BANLIST, entityId: banEid, content: list }),
    ]);
    expect(folded.banned.size).toBe(MAX_BANLIST_ENTRIES);
    expect(folded.banned.has(OWNER)).toBe(false);
    expect(folded.banned.has(list[1])).toBe(true);
    expect(folded.banned.has(list[MAX_BANLIST_ENTRIES])).toBe(true);
    expect(folded.banned.has(list[MAX_BANLIST_ENTRIES + 1])).toBe(false);
  });

  it("reads a content that isn't an array of strings as NO edition, never as an empty list", () => {
    // CORD-04 §4, §1: such an edition is never a head, so the fold falls to
    // what stood before it. A non-string entry used to be skipped while the
    // edition still headed, so `[other, 7]` lifted the victim's ban.
    const other = getPublicKey(generateSecretKey());
    const v1 = [victim];
    const h1 = hashOf(banEid, 1n, v1);
    for (const bad of [[other, 7], { banned: [other] }, "x", null]) {
      const folded = fold([
        edition({ vsk: VSK_BANLIST, entityId: banEid, content: v1 }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: bad,
          version: 2n,
          prevHash: h1,
        }),
      ]);
      expect(folded.banned.has(victim)).toBe(true);
      expect(folded.banned.has(other)).toBe(false);
      expect(folded.heads.get(bytesToHex(banEid))?.version).toBe(1n);
    }
  });

  describe("a member already on the held Banlist does not head it (CORD-04 §4)", () => {
    // "a member already on the held Banlist heads it only on a sealed
    // standing". A legacy Community has no sealed standing (Tenure is Roles
    // v2), so there it is never. Before, the fold took the newest edition
    // from any BAN holder: a banned moderator lifted their own ban by
    // publishing an empty list, and every reader obeyed.
    const moderator = getPublicKey(generateSecretKey());
    const modRoleId = random32();
    const modRole = {
      role_id: bytesToHex(modRoleId),
      name: "Moderator",
      position: 2,
      permissions: Permissions.BAN.toString(),
    };
    const modEid = grantLocator(CID, hex32(moderator));
    const modGrant = { member: moderator, role_ids: [modRole.role_id] };
    const cite: AuthorityCitation = {
      entityId: modEid,
      version: 1n,
      editionHash: hashOf(modEid, 1n, modGrant),
    };
    const base = () => [
      edition({ vsk: VSK_ROLE, entityId: modRoleId, content: modRole }),
      edition({ vsk: VSK_GRANT, entityId: modEid, content: modGrant }),
    ];
    const banning = [moderator];
    const h1 = hashOf(banEid, 1n, banning);
    const ownerBans = (createdAt?: number) =>
      edition({
        vsk: VSK_BANLIST,
        entityId: banEid,
        content: banning,
        createdAt,
      });
    const headVersion = (folded: ReturnType<typeof fold>) =>
      folded.heads.get(bytesToHex(banEid))?.version;

    it("a banned moderator cannot lift their own ban", () => {
      const folded = fold([
        ...base(),
        ownerBans(),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [],
          author: moderator,
          version: 2n,
          prevHash: h1,
          authority: cite,
        }),
      ]);
      expect([...folded.banned]).toEqual([moderator]);
      expect(headVersion(folded)).toBe(1n);
    });

    it("nor replace the list with one that names someone else", () => {
      const folded = fold([
        ...base(),
        ownerBans(1_000),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [victim],
          author: moderator,
          version: 2n,
          prevHash: h1,
          authority: cite,
          createdAt: 2_000,
        }),
      ]);
      expect([...folded.banned]).toEqual([moderator]);
      // An edition that never stood records no ban time either.
      expect(folded.bannedAt.has(victim)).toBe(false);
      expect(folded.bannedAt.get(moderator)).toBe(1_000);
    });

    it("is judged against the list held BEFORE the edition, not the edition's own", () => {
      // The moderator is not on the held list (there is none), so an edition
      // of theirs stands, and an entry naming themselves never does.
      const folded = fold([
        ...base(),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [moderator, victim],
          author: moderator,
          authority: cite,
        }),
      ]);
      expect([...folded.banned]).toEqual([victim]);
    });

    it("lets them head it again once someone else lifted the ban", () => {
      const lifted: string[] = [];
      const h2 = hashOf(banEid, 2n, lifted, h1);
      const folded = fold([
        ...base(),
        ownerBans(),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: lifted,
          version: 2n,
          prevHash: h1,
        }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [victim],
          author: moderator,
          version: 3n,
          prevHash: h2,
          authority: cite,
        }),
      ]);
      expect([...folded.banned]).toEqual([victim]);
      expect(headVersion(folded)).toBe(3n);
    });

    it("still lets a moderator who is not banned replace the list", () => {
      // The neighbouring rule, unchanged: the list is "replaced entire on
      // every edit", so the entry the owner wrote goes with it.
      const other = getPublicKey(generateSecretKey());
      const v1 = [other];
      const folded = fold([
        ...base(),
        edition({ vsk: VSK_BANLIST, entityId: banEid, content: v1 }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [victim],
          author: moderator,
          version: 2n,
          prevHash: hashOf(banEid, 1n, v1),
          authority: cite,
        }),
      ]);
      expect([...folded.banned]).toEqual([victim]);
    });

    /** Re-mint an edition until its rumor id sorts below `than` (a ground id). */
    const ground = (
      opts: Parameters<typeof edition>[0],
      than: string,
    ): OpenedEvent => {
      for (let t = 1_600_000_000; ; t++) {
        const e = edition({ ...opts, createdAt: t });
        if (e.rumorId < than) return e;
      }
    };

    describe("a fork sibling with a ground id (CORD-04 §1 'authority first, then the lower rumor id')", () => {
      // The held-Banlist rule says nothing at the banning version itself:
      // nothing was held yet. There the tiebreak decides, and it was the
      // rumor id alone, which the banned member can grind.
      it("does not displace the owner's ban for a fresh joiner", () => {
        const ban = ownerBans();
        const sibling = ground(
          {
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [],
            author: moderator,
            authority: cite,
          },
          ban.rumorId,
        );
        const folded = fold([...base(), ban, sibling]);
        expect([...folded.banned]).toEqual([moderator]);
      });

      it("nor for a reader that already settled on the owner's edition", () => {
        const ban = ownerBans();
        const sibling = ground(
          {
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [],
            author: moderator,
            authority: cite,
          },
          ban.rumorId,
        );
        const folded = fold(
          [...base(), ban, sibling],
          new Map([[bytesToHex(banEid), { version: 1n, hash: h1 }]]),
        );
        expect([...folded.banned]).toEqual([moderator]);
        expect(folded.incomplete).toEqual([]);
      });

      it("nor strand the chain the owner went on to extend", () => {
        const v1: string[] = [];
        const v2 = [moderator];
        const v3 = [moderator, victim];
        const g1 = hashOf(banEid, 1n, v1);
        const g2 = hashOf(banEid, 2n, v2, g1);
        const second = edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: v2,
          version: 2n,
          prevHash: g1,
        });
        const folded = fold([
          ...base(),
          edition({ vsk: VSK_BANLIST, entityId: banEid, content: v1 }),
          second,
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: v3,
            version: 3n,
            prevHash: g2,
          }),
          ground(
            {
              vsk: VSK_BANLIST,
              entityId: banEid,
              content: [],
              author: moderator,
              version: 2n,
              prevHash: g1,
              authority: cite,
            },
            second.rumorId,
          ),
        ]);
        expect([...folded.banned].sort()).toEqual([moderator, victim].sort());
        expect(headVersion(folded)).toBe(3n);
      });

      it("a losing sibling of theirs records no ban time", () => {
        // `bannedAt` drops a member's Join dated before it, so a forged
        // far-future time would hide a member who is not banned at all.
        const ban = ownerBans(1_000);
        const folded = fold([
          ...base(),
          ban,
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [victim],
            author: moderator,
            authority: cite,
            createdAt: 4_000_000_000,
          }),
        ]);
        expect([...folded.banned]).toEqual([moderator]);
        expect(folded.bannedAt.has(victim)).toBe(false);
      });
    });

    it("a member they seated after the ban cannot lift it for them (CORD-04 §4 'every event a banned npub publishes')", () => {
      // The banned moderator mints a Role carrying BAN and hands it to a
      // second key. That key is not on the held Banlist, but its authority
      // is the banned member's, and a banned member's editions are dropped.
      const manager = getPublicKey(generateSecretKey());
      const managerRoleId = random32();
      const managerRole = {
        role_id: bytesToHex(managerRoleId),
        name: "Manager",
        position: 2,
        permissions: (Permissions.BAN | Permissions.MANAGE_ROLES).toString(),
      };
      const managerEid = grantLocator(CID, hex32(manager));
      const managerGrant = {
        member: manager,
        role_ids: [managerRole.role_id],
      };
      const managerCite: AuthorityCitation = {
        entityId: managerEid,
        version: 1n,
        editionHash: hashOf(managerEid, 1n, managerGrant),
      };
      const puppet = getPublicKey(generateSecretKey());
      const subRoleId = random32();
      const subRole = {
        role_id: bytesToHex(subRoleId),
        name: "Sub",
        position: 3,
        permissions: Permissions.BAN.toString(),
      };
      const puppetEid = grantLocator(CID, hex32(puppet));
      const puppetGrant = { member: puppet, role_ids: [subRole.role_id] };
      const banningManager = [manager];
      const events = [
        edition({
          vsk: VSK_ROLE,
          entityId: managerRoleId,
          content: managerRole,
        }),
        edition({
          vsk: VSK_GRANT,
          entityId: managerEid,
          content: managerGrant,
        }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: banningManager,
        }),
        edition({
          vsk: VSK_ROLE,
          entityId: subRoleId,
          content: subRole,
          author: manager,
          authority: managerCite,
        }),
        edition({
          vsk: VSK_GRANT,
          entityId: puppetEid,
          content: puppetGrant,
          author: manager,
          authority: managerCite,
        }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [],
          author: puppet,
          version: 2n,
          prevHash: hashOf(banEid, 1n, banningManager),
          authority: {
            entityId: puppetEid,
            version: 1n,
            editionHash: hashOf(puppetEid, 1n, puppetGrant),
          },
        }),
      ];
      const folded = fold(events);
      expect([...folded.banned]).toEqual([manager]);
      expect(headVersion(folded)).toBe(1n);
      // And the final Roster has dropped what the banned member signed.
      expect(folded.roster.grants.some((g) => g.member === puppet)).toBe(false);
    });

    it("does not judge past a settled edition it cannot see (CORD-04 §1 'only the owner … moves the entity on')", () => {
      // This reader settled on the owner's v1 and is no longer served it, so
      // it cannot know whether the moderator is on the list v2 builds on.
      const floor = new Map<string, EntityHead>([
        [bytesToHex(banEid), { version: 1n, hash: h1 }],
      ]);
      const second = (author?: string) =>
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [victim],
          author,
          version: 2n,
          prevHash: h1,
          ...(author ? { authority: cite } : {}),
        });
      const byModerator = fold([...base(), second(moderator)], floor);
      expect(byModerator.banned.size).toBe(0);
      expect(headVersion(byModerator)).toBeUndefined();
      // Flagged, so the next sweep re-reads the plane and heals it.
      expect(byModerator.incomplete).toContain(bytesToHex(banEid));

      _resetControlMemosForTests();
      const byOwner = fold([...base(), second()], floor);
      expect([...byOwner.banned]).toEqual([victim]);
      expect(headVersion(byOwner)).toBe(2n);

      // With the settled edition served, the moderator's edit is judged on
      // it and stands (they are not on it).
      _resetControlMemosForTests();
      const lifted: string[] = [];
      const served = fold(
        [
          ...base(),
          edition({ vsk: VSK_BANLIST, entityId: banEid, content: lifted }),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [victim],
            author: moderator,
            version: 2n,
            prevHash: hashOf(banEid, 1n, lifted),
            authority: cite,
          }),
        ],
        new Map([
          [
            bytesToHex(banEid),
            { version: 1n, hash: hashOf(banEid, 1n, lifted) },
          ],
        ]),
      );
      expect([...served.banned]).toEqual([victim]);
      expect(served.incomplete).toEqual([]);
    });

    describe("a made-up `prev`, a branch off a sibling, version 0: none gets a banned member anywhere (CORD-04 §3 'never … on what its own `prev` names alone')", () => {
      // The fold used to fall through a refused head to ANY other edition a
      // BAN holder signed. So the banned moderator supplied the refused head
      // themselves (a decoy built on the ban) and, beside it, an edition
      // whose `prev` names nothing held: with no list to be judged against,
      // it was seated.
      const liftWithDecoy = () => {
        const dangling = edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [],
          author: moderator,
          version: 2n,
          prevHash: random32(),
          authority: cite,
        });
        const decoy = ground(
          {
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [victim],
            author: moderator,
            version: 2n,
            prevHash: h1,
            authority: cite,
          },
          dangling.rumorId,
        );
        return [...base(), ownerBans(), dangling, decoy];
      };

      it("a made-up `prev` beside a decoy does not lift the ban for a fresh joiner", () => {
        const folded = fold(liftWithDecoy());
        expect([...folded.banned]).toEqual([moderator]);
        expect(headVersion(folded)).toBe(1n);
      });

      it("nor for a reader that settled on the ban", () => {
        const folded = fold(
          liftWithDecoy(),
          new Map([[bytesToHex(banEid), { version: 1n, hash: h1 }]]),
        );
        expect([...folded.banned]).toEqual([moderator]);
        expect(headVersion(folded)).toBe(1n);
      });

      it("a branch off a sibling of the banning edition goes nowhere", () => {
        // Owner v1 [], v2 [moderator]. The moderator forks at v2 with an
        // empty list and builds v3 on their own fork.
        const v1: string[] = [];
        const g1 = hashOf(banEid, 1n, v1);
        const g2 = hashOf(banEid, 2n, banning, g1);
        const fork: string[] = [];
        const folded = fold([
          ...base(),
          edition({ vsk: VSK_BANLIST, entityId: banEid, content: v1 }),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: banning,
            version: 2n,
            prevHash: g1,
          }),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: fork,
            author: moderator,
            version: 2n,
            prevHash: g1,
            authority: cite,
            // Distinct bytes from the owner's v2, so a distinct hash.
            createdAt: 1_650_000_000,
          }),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [],
            author: moderator,
            version: 3n,
            prevHash: hashOf(banEid, 2n, fork, g1),
            authority: cite,
          }),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [victim],
            author: moderator,
            version: 3n,
            prevHash: g2,
            authority: cite,
          }),
        ]);
        expect([...folded.banned]).toEqual([moderator]);
        expect(headVersion(folded)).toBe(2n);
      });

      it("a branch off a sibling nobody was entitled to sign goes nowhere", () => {
        const stranger = getPublicKey(generateSecretKey());
        const junk = [victim];
        const folded = fold([
          ...base(),
          ownerBans(),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: junk,
            author: stranger,
          }),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [],
            author: moderator,
            version: 2n,
            prevHash: hashOf(banEid, 1n, junk),
            authority: cite,
          }),
        ]);
        expect([...folded.banned]).toEqual([moderator]);
        expect(headVersion(folded)).toBe(1n);
      });

      it("version 0 'parses but never anchors a chain'", () => {
        const folded = fold([
          ...base(),
          ownerBans(),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [],
            author: moderator,
            version: 0n,
            authority: cite,
          }),
        ]);
        expect([...folded.banned]).toEqual([moderator]);
        expect(headVersion(folded)).toBe(1n);
      });

      it("follows a fork somebody extended, past the sibling that won the tiebreak", () => {
        // CORD-04 §1: "A fork's branch that the chain went on to extend is
        // followed, never stranded behind a sibling that won a tiebreak and
        // went nowhere." The owner's v2 wins the version; the moderator's
        // v2 is what v3 was built on.
        const v1: string[] = [];
        const g1 = hashOf(banEid, 1n, v1);
        const mine = [victim];
        const other = getPublicKey(generateSecretKey());
        const folded = fold([
          ...base(),
          edition({ vsk: VSK_BANLIST, entityId: banEid, content: v1 }),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [],
            version: 2n,
            prevHash: g1,
            createdAt: 1_650_000_001,
          }),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: mine,
            author: moderator,
            version: 2n,
            prevHash: g1,
            authority: cite,
          }),
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content: [victim, other],
            author: moderator,
            version: 3n,
            prevHash: hashOf(banEid, 2n, mine, g1),
            authority: cite,
          }),
        ]);
        expect([...folded.banned].sort()).toEqual([victim, other].sort());
        expect(headVersion(folded)).toBe(3n);
      });

      it("does not judge two hops past a settled edition it cannot see", () => {
        const second: string[] = [victim];
        const folded = fold(
          [
            ...base(),
            edition({
              vsk: VSK_BANLIST,
              entityId: banEid,
              content: second,
              author: moderator,
              version: 2n,
              prevHash: h1,
              authority: cite,
            }),
            edition({
              vsk: VSK_BANLIST,
              entityId: banEid,
              content: [],
              author: moderator,
              version: 3n,
              prevHash: hashOf(banEid, 2n, second, h1),
              authority: cite,
            }),
          ],
          new Map([[bytesToHex(banEid), { version: 1n, hash: h1 }]]),
        );
        expect(headVersion(folded)).toBeUndefined();
        expect(folded.incomplete).toContain(bytesToHex(banEid));
      });
    });

    it("the owner's chain is never short a ban, however many Roster authors it names", () => {
      // Each Banlist version is judged on a Roster without the members the
      // version below banned, and those Rosters are bounded. The owner's
      // authority rests on no Roster, so the bound must never reach them.
      const staff = Array.from({ length: 24 }, () =>
        getPublicKey(generateSecretKey()),
      );
      const events: OpenedEvent[] = staff.map((pk) => {
        const id = random32();
        return edition({
          vsk: VSK_ROLE,
          entityId: id,
          content: {
            role_id: bytesToHex(id),
            name: "junk",
            position: 9,
            permissions: "0",
          },
          author: pk,
        });
      });
      let prev: Uint8Array | undefined;
      for (let v = 1; v <= staff.length; v++) {
        const content = staff.slice(0, v);
        events.push(
          edition({
            vsk: VSK_BANLIST,
            entityId: banEid,
            content,
            version: BigInt(v),
            prevHash: prev,
          }),
        );
        prev = hashOf(banEid, BigInt(v), content, prev);
      }
      const folded = fold(events);
      expect(folded.banned.size).toBe(staff.length);
      expect(headVersion(folded)).toBe(BigInt(staff.length));
    });

    describe("a ban takes its target's editions out, 'the settled one included' (CORD-04 §1)", () => {
      // An admin re-signed a moderator's Grant (v2), and this reader settled
      // on it. The owner then bans the admin. The Grant falls back to the
      // owner's v1, "as a reader holding no floor would" read it, so the
      // moderator still holds BAN and their Banlist edition stands. With the
      // floor left in place the Grant read as withheld and the reader that
      // had synced further disagreed with a fresh one about who is banned.
      const admin = getPublicKey(generateSecretKey());
      const adminRoleId = random32();
      const adminRole = {
        role_id: bytesToHex(adminRoleId),
        name: "Admin",
        position: 1,
        permissions: Permissions.MANAGE_ROLES.toString(),
      };
      const adminEid = grantLocator(CID, hex32(admin));
      const adminGrant = { member: admin, role_ids: [adminRole.role_id] };
      const g1 = hashOf(modEid, 1n, modGrant);
      const resigned = { member: moderator, role_ids: [modRole.role_id] };
      const g2 = hashOf(modEid, 2n, resigned, g1);
      const banningAdmin = [admin];
      const events = () => [
        ...base(),
        edition({ vsk: VSK_ROLE, entityId: adminRoleId, content: adminRole }),
        edition({ vsk: VSK_GRANT, entityId: adminEid, content: adminGrant }),
        edition({
          vsk: VSK_GRANT,
          entityId: modEid,
          content: resigned,
          author: admin,
          version: 2n,
          prevHash: g1,
          authority: {
            entityId: adminEid,
            version: 1n,
            editionHash: hashOf(adminEid, 1n, adminGrant),
          },
        }),
        edition({ vsk: VSK_BANLIST, entityId: banEid, content: banningAdmin }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [admin, victim],
          author: moderator,
          version: 2n,
          prevHash: hashOf(banEid, 1n, banningAdmin),
          authority: cite,
        }),
      ];

      it("a fresh reader and one floored on the banned admin's edition agree", () => {
        const fresh = fold(events());
        _resetControlMemosForTests();
        const tracking = fold(
          events(),
          new Map([[bytesToHex(modEid), { version: 2n, hash: g2 }]]),
        );
        // The moderator outranks the victim, not the admin: one entry stands.
        expect([...fresh.banned]).toEqual([victim]);
        expect([...tracking.banned]).toEqual([victim]);
        expect(headVersion(tracking)).toBe(headVersion(fresh));
      });
    });

    it("a member a banned moderator seated records no ban time either", () => {
      // The second key is not banned and its sibling is not seated, but its
      // authority is the banned member's: gone from the Roster the final
      // list leaves. `bannedAt` hides every Join dated before it.
      const manager = getPublicKey(generateSecretKey());
      const managerRoleId = random32();
      const managerRole = {
        role_id: bytesToHex(managerRoleId),
        name: "Manager",
        position: 2,
        permissions: (Permissions.BAN | Permissions.MANAGE_ROLES).toString(),
      };
      const managerEid = grantLocator(CID, hex32(manager));
      const managerGrant = { member: manager, role_ids: [managerRole.role_id] };
      const managerCite: AuthorityCitation = {
        entityId: managerEid,
        version: 1n,
        editionHash: hashOf(managerEid, 1n, managerGrant),
      };
      const puppet = getPublicKey(generateSecretKey());
      const subRoleId = random32();
      const subRole = {
        role_id: bytesToHex(subRoleId),
        name: "Sub",
        position: 3,
        permissions: Permissions.BAN.toString(),
      };
      const puppetEid = grantLocator(CID, hex32(puppet));
      const puppetGrant = { member: puppet, role_ids: [subRole.role_id] };
      const folded = fold([
        edition({
          vsk: VSK_ROLE,
          entityId: managerRoleId,
          content: managerRole,
        }),
        edition({
          vsk: VSK_GRANT,
          entityId: managerEid,
          content: managerGrant,
        }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [manager],
          createdAt: 1_000,
        }),
        edition({
          vsk: VSK_ROLE,
          entityId: subRoleId,
          content: subRole,
          author: manager,
          authority: managerCite,
        }),
        edition({
          vsk: VSK_GRANT,
          entityId: puppetEid,
          content: puppetGrant,
          author: manager,
          authority: managerCite,
        }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [victim],
          author: puppet,
          authority: {
            entityId: puppetEid,
            version: 1n,
            editionHash: hashOf(puppetEid, 1n, puppetGrant),
          },
          createdAt: 4_000_000_000,
        }),
      ]);
      expect([...folded.banned]).toEqual([manager]);
      expect(folded.bannedAt.has(victim)).toBe(false);
      expect(folded.bannedAt.get(manager)).toBe(1_000);
    });

    it("a ban whose signer could not ban them holds nobody back", () => {
      // A peer's entry never stood (§4), so the moderator was never on the
      // held list and still heads it.
      const peer = getPublicKey(generateSecretKey());
      const peerEid = grantLocator(CID, hex32(peer));
      const peerGrant = { member: peer, role_ids: [modRole.role_id] };
      const folded = fold([
        ...base(),
        edition({ vsk: VSK_GRANT, entityId: peerEid, content: peerGrant }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: banning,
          author: peer,
          authority: {
            entityId: peerEid,
            version: 1n,
            editionHash: hashOf(peerEid, 1n, peerGrant),
          },
        }),
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [victim],
          author: moderator,
          version: 2n,
          prevHash: h1,
          authority: cite,
        }),
      ]);
      expect([...folded.banned]).toEqual([victim]);
      expect(headVersion(folded)).toBe(2n);
    });
  });

  it("drops every edition authored by a banned npub (CORD-04 §4)", () => {
    // Two passes: the first resolves the banlist, the second re-folds with the
    // banned author's editions excluded. Their metadata edition must vanish.
    const rogueSk = generateSecretKey();
    const rogue = getPublicKey(rogueSk);
    const roleId = random32();
    const rid = bytesToHex(roleId);
    const grantEid = grantLocator(CID, hex32(rogue));

    const role = {
      role_id: rid,
      name: "Admin",
      position: 1,
      permissions: Permissions.MANAGE_METADATA.toString(),
    };
    const grant = { member: rogue, role_ids: [rid] };
    const folded = fold([
      edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
      edition({ vsk: VSK_GRANT, entityId: grantEid, content: grant }),
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "By the rogue", relays: [] },
        author: rogue,
        authority: {
          entityId: grantEid,
          version: 1n,
          editionHash: hashOf(grantEid, 1n, grant),
        },
      }),
      edition({
        vsk: VSK_BANLIST,
        entityId: banlistLocator(CID),
        content: [rogue],
      }),
    ]);
    expect(folded.banned.has(rogue)).toBe(true);
    expect(folded.metadata).toBeUndefined();
  });
});

describe("the Banlist is folded as a chain, not by fall-through (CORD-04 §1, §3, §4)", () => {
  // The regressions the three review rounds of `fix/concord-held-banlist-wip`
  // left open, the honest cases a fix must not refuse, and the outcome
  // changes it brings (docs/concord-compliance.md, "Plan item 3 outcome").
  const banEid = banlistLocator(CID);
  const banKey = bytesToHex(banEid);
  const victim = getPublicKey(generateSecretKey());

  /** A member the owner seats on a Role of their own, with its citation. */
  const seat = (position: number, permissions: bigint) => {
    const pk = getPublicKey(generateSecretKey());
    const roleId = random32();
    const role = {
      role_id: bytesToHex(roleId),
      name: `Role ${position}`,
      position,
      permissions: permissions.toString(),
    };
    const grantEid = grantLocator(CID, hex32(pk));
    const grant = { member: pk, role_ids: [role.role_id] };
    const grantHash = hashOf(grantEid, 1n, grant);
    return {
      pk,
      roleId: role.role_id,
      grantEid,
      grantHash,
      cite: { entityId: grantEid, version: 1n, editionHash: grantHash },
      events: [
        edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
        edition({ vsk: VSK_GRANT, entityId: grantEid, content: grant }),
      ],
    };
  };
  type Seat = ReturnType<typeof seat>;

  /** A Banlist chain: each edition builds on the one pushed before it. */
  const chain = () => {
    const events: OpenedEvent[] = [];
    let tip: { version: bigint; hash: Uint8Array } | undefined;
    const push = (
      content: string[],
      by?: Seat,
      opts: { on?: typeof tip | null; createdAt?: number } = {},
    ) => {
      const on = opts.on === undefined ? tip : (opts.on ?? undefined);
      const version = (on?.version ?? 0n) + 1n;
      events.push(
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content,
          version,
          prevHash: on?.hash,
          createdAt: opts.createdAt,
          ...(by ? { author: by.pk, authority: by.cite } : {}),
        }),
      );
      tip = { version, hash: hashOf(banEid, version, content, on?.hash) };
      return tip;
    };
    return { events, push };
  };

  const headOf = (folded: ReturnType<typeof fold>) =>
    folded.heads.get(banKey)?.version;
  const sorted = (folded: ReturnType<typeof fold>) => [...folded.banned].sort();

  /**
   * Every reader a plane can have produced: a fresh one, and one that
   * settled on the Banlist head of each prefix of the plane's arrival order
   * and is then served all of it. They must read one list.
   */
  const everyReader = (events: OpenedEvent[]) => {
    _resetControlMemosForTests();
    const fresh = fold(events);
    const floors = new Map<string, EntityHead>();
    for (let n = 1; n <= events.length; n++) {
      _resetControlMemosForTests();
      const head = fold(events.slice(0, n)).heads.get(banKey);
      if (head) floors.set(`${head.version}:${bytesToHex(head.hash)}`, head);
    }
    for (const floor of floors.values()) {
      _resetControlMemosForTests();
      const tracking = fold(events, new Map([[banKey, floor]]));
      expect(sorted(tracking), `floor v${floor.version}`).toEqual(
        sorted(fresh),
      );
      expect(headOf(tracking), `floor v${floor.version}`).toBe(headOf(fresh));
      expect(tracking.incomplete, `floor v${floor.version}`).toEqual([]);
    }
    return fresh;
  };

  describe("round 3: no bound a moderator can spend, and a tracking reader that follows the chain", () => {
    it("a moderator who published many lists before being banned does not stop the next moderator's ban", () => {
      // The WIP fold re-settled the Roster once per distinct set of banned
      // Roster authors, at most 16 times. A moderator spent the 16 before
      // the owner banned them; from then on a fresh reader refused every
      // non-owner ban and a tracking reader accepted it.
      const spender = seat(2, Permissions.BAN);
      // Ranked above the spender, so the entry naming them stands in the
      // list this moderator replaces the owner's with.
      const honest = seat(1, Permissions.BAN);
      // Roster authors beneath the spender: anyone who signed a Role edition,
      // refused or not.
      const pawns = Array.from({ length: 21 }, () => {
        const pk = getPublicKey(generateSecretKey());
        const id = random32();
        return {
          pk,
          event: edition({
            vsk: VSK_ROLE,
            entityId: id,
            content: {
              role_id: bytesToHex(id),
              name: "pawn",
              position: 9,
              permissions: "0",
            },
            author: pk,
          }),
        };
      });
      const c = chain();
      const last = pawns[20].pk;
      for (const pawn of pawns.slice(0, 20)) c.push([pawn.pk], spender);
      // The owner's ban names one more Roster author: one more Roster.
      c.push([spender.pk, last]);
      c.push([spender.pk, last, victim], honest);
      const events = [
        ...spender.events,
        ...honest.events,
        ...pawns.map((p) => p.event),
        ...c.events,
      ];
      const folded = everyReader(events);
      expect(sorted(folded)).toEqual([spender.pk, last, victim].sort());
      expect(headOf(folded)).toBe(22n);
    });

    it("a tracking reader follows a fork somebody extended, past the sibling it settled on", () => {
      // "A fork's branch that the chain went on to extend is followed, never
      // stranded behind a sibling that won a tiebreak and went nowhere" (§1).
      // The reader settled on the owner's v2; v3 was built on the
      // moderator's. The WIP fold suppressed everything above the gap.
      const moderator = seat(2, Permissions.BAN);
      const other = getPublicKey(generateSecretKey());
      const c = chain();
      const v1 = c.push([]);
      const owners = c.push([], undefined, { createdAt: 1_650_000_001 });
      const theirs = c.push([victim], moderator, { on: v1 });
      c.push([victim, other], moderator, { on: theirs });
      const events = [...moderator.events, ...c.events];
      const tracking = fold(events, new Map([[banKey, owners]]));
      expect(sorted(tracking)).toEqual([victim, other].sort());
      expect(headOf(tracking)).toBe(3n);
      expect(tracking.incomplete).toEqual([]);
      everyReader(events);
    });

    it("a tracking reader judges its own floor on the list beneath it, whatever arrived first", () => {
      // "replayed from the oldest version a reader holds, below its floor
      // included, so a reader that settled on a version long ago judges it
      // as a reader that never held it does" (§3). The banned moderator's
      // lift reached this reader before the ban it builds on, so the reader
      // settled on the lift. Starting at the floor with nothing held, it
      // kept it once the ban arrived.
      const moderator = seat(2, Permissions.BAN);
      const c = chain();
      const ban = c.push([moderator.pk]);
      const lift = c.push([], moderator);
      const [first, second] = c.events;
      const early = fold([...moderator.events, second]);
      expect(early.heads.get(banKey)?.version).toBe(lift.version);
      _resetControlMemosForTests();
      const tracking = fold(
        [...moderator.events, second, first],
        new Map([[banKey, lift]]),
      );
      expect(sorted(tracking)).toEqual([moderator.pk]);
      expect(headOf(tracking)).toBe(ban.version);
      expect(tracking.incomplete).toEqual([]);
      everyReader([...moderator.events, second, first]);
    });
  });

  describe("every reader of one plane reads one list", () => {
    const moderator = seat(2, Permissions.BAN);
    const peer = seat(2, Permissions.BAN);

    it("the plain hole: banned, then the next version without their name", () => {
      const c = chain();
      c.push([moderator.pk]);
      c.push([], moderator);
      const folded = everyReader([...moderator.events, ...c.events]);
      expect(sorted(folded)).toEqual([moderator.pk]);
    });

    it("an honest chain of moderators taking turns", () => {
      const c = chain();
      c.push([]);
      c.push([victim], moderator);
      c.push([victim, getPublicKey(generateSecretKey())], peer);
      c.push([], moderator);
      c.push([victim], peer);
      const folded = everyReader([
        ...moderator.events,
        ...peer.events,
        ...c.events,
      ]);
      expect(sorted(folded)).toEqual([victim]);
      expect(headOf(folded)).toBe(5n);
    });

    it("a ban, a lift by a peer, and the once-banned moderator heading it again", () => {
      const c = chain();
      c.push([moderator.pk]);
      c.push([], peer);
      c.push([victim], moderator);
      const folded = everyReader([
        ...moderator.events,
        ...peer.events,
        ...c.events,
      ]);
      expect(sorted(folded)).toEqual([victim]);
      expect(headOf(folded)).toBe(3n);
    });

    it("the owner's own chain of fifty bans, each naming a Roster author", () => {
      // The honest long chain: no bound refuses it (the WIP's 8 refused the
      // owner's tenth), and it costs no Roster at all.
      const staff = Array.from({ length: 50 }, (_, i) =>
        seat(3 + (i % 5), Permissions.MANAGE_ROLES),
      );
      const c = chain();
      for (let n = 1; n <= staff.length; n++) {
        c.push(staff.slice(0, n).map((s) => s.pk));
      }
      const events = [...staff.flatMap((s) => s.events), ...c.events];
      const folded = fold(events);
      expect(folded.banned.size).toBe(50);
      expect(headOf(folded)).toBe(50n);
      const tracking = fold(
        events,
        new Map([[banKey, folded.heads.get(banKey)!]]),
      );
      expect(tracking.banned.size).toBe(50);
    });

    it("a moderator's ban after the owner's fifty stands too", () => {
      const moderator2 = seat(2, Permissions.BAN);
      const staff = Array.from({ length: 50 }, () =>
        seat(5, Permissions.MANAGE_ROLES),
      );
      const c = chain();
      for (let n = 1; n <= staff.length; n++) {
        c.push(staff.slice(0, n).map((s) => s.pk));
      }
      c.push([...staff.map((s) => s.pk), victim], moderator2);
      const folded = fold([
        ...moderator2.events,
        ...staff.flatMap((s) => s.events),
        ...c.events,
      ]);
      expect(folded.banned.size).toBe(51);
      expect(headOf(folded)).toBe(51n);
    });
  });

  describe("behind a Refounding (CORD-04 §1 'Folding across a Refounding')", () => {
    // Every Community that ever rotated folds its current epoch by the
    // highest version, with no chain to walk: a compacted head's `prev`
    // names an edition nobody re-wrapped. So a made-up `prev` is no obstacle
    // there, and only the replay stands between a banned moderator and the
    // list.
    const moderator = seat(2, Permissions.BAN);
    const compactedThenBanned = () => {
      const c = chain();
      // The compacted head, v5, its `prev` dangling.
      const head = c.push([victim], undefined, {
        on: { version: 4n, hash: random32() },
      });
      const ban = c.push([victim, moderator.pk]);
      return { c, head, ban };
    };

    it("a made-up `prev` above the ban does not lift it", () => {
      const { c, ban } = compactedThenBanned();
      c.push([], moderator, { on: { version: 7n, hash: random32() } });
      const events = [...moderator.events, ...c.events];
      const snapshot = new Set(events.map((e) => e.rumorId));
      const fresh = fold(events, undefined, snapshot);
      expect(sorted(fresh)).toEqual([victim, moderator.pk].sort());
      expect(headOf(fresh)).toBe(6n);
      _resetControlMemosForTests();
      const tracking = fold(events, new Map([[banKey, ban]]), snapshot);
      expect(sorted(tracking)).toEqual([victim, moderator.pk].sort());
      expect(headOf(tracking)).toBe(6n);
    });

    it("nor does the next version built on the ban", () => {
      const { c } = compactedThenBanned();
      c.push([], moderator);
      const events = [...moderator.events, ...c.events];
      const fresh = fold(
        events,
        undefined,
        new Set(events.map((e) => e.rumorId)),
      );
      expect(sorted(fresh)).toEqual([victim, moderator.pk].sort());
    });

    it("the lift wrapped in the current epoch and the ban left in the old one: still banned", () => {
      // Review round 5. A Refounding is resumable, not atomic (CORD-06 §5),
      // so the current epoch can hold the banned moderator's lift before the
      // ban is re-wrapped. Treating the lowest version wrapped there as a
      // baseline judged on authority alone wiped the held list just before
      // the moderator's own edition was judged.
      const c = chain();
      c.push([victim]);
      const ban = c.push([victim, moderator.pk]);
      c.push([], moderator);
      const events = [...moderator.events, ...c.events];
      for (const snapshot of [
        new Set([c.events[2].rumorId]),
        new Set([
          c.events[2].rumorId,
          ...moderator.events.map((e) => e.rumorId),
        ]),
      ]) {
        _resetControlMemosForTests();
        const fresh = fold(events, undefined, snapshot);
        expect(sorted(fresh)).toEqual([victim, moderator.pk].sort());
        expect(headOf(fresh)).toBe(2n);
        _resetControlMemosForTests();
        const tracking = fold(events, new Map([[banKey, ban]]), snapshot);
        expect(sorted(tracking)).toEqual([victim, moderator.pk].sort());
      }
    });

    it("nor with a gap in versions between the ban and the lift", () => {
      const c = chain();
      c.push([victim]);
      c.push([victim, moderator.pk]);
      c.push([], moderator, { on: { version: 5n, hash: random32() } });
      const events = [...moderator.events, ...c.events];
      const fresh = fold(events, undefined, new Set([c.events[2].rumorId]));
      expect(sorted(fresh)).toEqual([victim, moderator.pk].sort());
    });

    it("TRADEOFF: a gap is no clean slate, so an old ban whose lift was never served holds the once-banned moderator's head back", () => {
      // The moderator was banned at v3 and unbanned at a version this reader
      // never held; they sign the compacted head, v7. On the plane that is
      // the case above — a lower list naming them, a gap, their edition — and
      // only one reading keeps a ban. So the old list is the held one, for a
      // reader that kept it from an older epoch and for one it was re-served
      // to, until an unbanned BAN holder publishes the next version. `main`
      // seated the moderator's v7 (and their lift, in the case above).
      const c = chain();
      c.push([moderator.pk], undefined, {
        on: { version: 2n, hash: random32() },
      });
      c.push([victim], moderator, { on: { version: 6n, hash: random32() } });
      const events = [...moderator.events, ...c.events];
      for (const snapshot of [
        new Set([events.at(-1)!.rumorId]),
        new Set(events.map((e) => e.rumorId)),
      ]) {
        _resetControlMemosForTests();
        expect(sorted(fold(events, undefined, snapshot))).toEqual([
          moderator.pk,
        ]);
      }
      // A reader that never held the old ban reads the head.
      _resetControlMemosForTests();
      const joiner = [...moderator.events, c.events[1]];
      expect(
        sorted(fold(joiner, undefined, new Set(joiner.map((e) => e.rumorId)))),
      ).toEqual([victim]);
      // The owner's next version settles it for good.
      _resetControlMemosForTests();
      const repaired = [
        ...events,
        edition({
          vsk: VSK_BANLIST,
          entityId: banEid,
          content: [victim],
          version: 8n,
          prevHash: random32(),
        }),
      ];
      expect(
        sorted(
          fold(repaired, undefined, new Set(repaired.map((e) => e.rumorId))),
        ),
      ).toEqual([victim]);
    });

    it("a reader that cannot see the edition it settled on lets only the owner move it on", () => {
      const { c, ban } = compactedThenBanned();
      const unseen = { version: 7n, hash: random32() };
      const by = (who?: Seat) => {
        _resetControlMemosForTests();
        const next = chain();
        next.push([], who, { on: unseen });
        const events = [...moderator.events, ...c.events, ...next.events];
        return fold(
          events,
          new Map([[banKey, unseen]]),
          new Set(events.map((e) => e.rumorId)),
        );
      };
      void ban;
      const peer = seat(2, Permissions.BAN);
      const byPeer = fold(
        (() => {
          const next = chain();
          next.push([], peer, { on: unseen });
          return [
            ...moderator.events,
            ...peer.events,
            ...c.events,
            ...next.events,
          ];
        })(),
        new Map([[banKey, unseen]]),
      );
      expect(headOf(byPeer)).toBeUndefined();
      expect(byPeer.incomplete).toContain(banKey);
      const byOwner = by();
      expect(headOf(byOwner)).toBe(8n);
      expect(byOwner.banned.size).toBe(0);
      expect(byOwner.incomplete).toEqual([]);
    });
  });

  describe("the head is the highest version the replay admits: nobody picks where a walk starts (review round 5)", () => {
    // A plane that begins at a compacted head has no genesis, and
    // `concord-join` folds it with no floor and no snapshot. A link walk
    // started at "the lowest version served", which is whatever anyone
    // holding the staff key publishes beneath it.
    const moderator = seat(2, Permissions.BAN);
    const stranger = getPublicKey(generateSecretKey());
    const compacted = () => {
      const c = chain();
      c.push([moderator.pk], undefined, {
        on: { version: 6n, hash: random32() },
      });
      c.push([moderator.pk, victim]);
      return c;
    };

    it("one edition from a key with no rank, beneath a compacted list, does not erase it", () => {
      const c = compacted();
      c.push([], undefined, { on: null });
      const events = [...moderator.events, ...c.events];
      events[events.length - 1] = edition({
        vsk: VSK_BANLIST,
        entityId: banEid,
        content: [],
        author: stranger,
      });
      const folded = fold(events);
      expect(sorted(folded)).toEqual([moderator.pk, victim].sort());
      expect(headOf(folded)).toBe(8n);
      expect(folded.incomplete).toEqual([]);
    });

    it("nor does the banned moderator's own, at a version beneath the ban", () => {
      // The same on `main`, there by the linear chain's lowest version.
      const c = compacted();
      c.push([], moderator, { on: { version: 4n, hash: random32() } });
      c.push([], moderator, { on: null });
      const events = [...moderator.events, ...c.events];
      const folded = fold(events);
      expect(sorted(folded)).toEqual([moderator.pk, victim].sort());
      expect(headOf(folded)).toBe(8n);
      everyReader(events);
    });

    it("an edition from a moderator in good standing is seated across a gap, and a tracking reader asks for the plane again", () => {
      // What dropping the link walk costs: §1 strands an edition whose
      // `prev` was never served. Its signer could have published the same
      // list on the chain, so nothing is gained by it.
      const c = chain();
      const v1 = c.push([]);
      c.push([victim], moderator, { on: { version: 4n, hash: random32() } });
      const events = [...moderator.events, ...c.events];
      const fresh = fold(events);
      expect(sorted(fresh)).toEqual([victim]);
      expect(fresh.incomplete).toEqual([]);
      _resetControlMemosForTests();
      const tracking = fold(events, new Map([[banKey, v1]]));
      expect(sorted(tracking)).toEqual([victim]);
      expect(tracking.incomplete).toEqual([banKey]);
      // Not when the gap is a refused edition's: that is no data to wait for.
      _resetControlMemosForTests();
      const refused = chain();
      const ban = refused.push([moderator.pk]);
      refused.push([], moderator, { on: { version: 4n, hash: random32() } });
      const held = fold(
        [...moderator.events, ...refused.events],
        new Map([[banKey, ban]]),
      );
      expect(sorted(held)).toEqual([moderator.pk]);
      expect(held.incomplete).toEqual([]);
    });
  });

  describe("the Banlist is judged on a Roster that holds no floor (CORD-04 §3 'as a reader that never held it does')", () => {
    it("a moderator's ban stands for a reader floored on their Grant as re-signed by an admin a since-banned member seated", () => {
      // The round-4 case one step removed: the admin who re-signed the
      // Grant is not banned, the member their authority came from is. No
      // floor names an edition a banned member signed, so none was let go,
      // and the Grant sat at an edition nothing admits — for this reader
      // only. `main` honoured the ban: it judged the Banlist with the banned
      // member's editions still in.
      const boss = seat(1, Permissions.MANAGE_ROLES | Permissions.BAN);
      const moderator = seat(3, Permissions.BAN);
      const admin = getPublicKey(generateSecretKey());
      const adminRoleId = random32();
      const adminRole = {
        role_id: bytesToHex(adminRoleId),
        name: "Admin",
        position: 2,
        permissions: Permissions.MANAGE_ROLES.toString(),
      };
      const adminEid = grantLocator(CID, hex32(admin));
      const adminGrant = { member: admin, role_ids: [adminRole.role_id] };
      const reissue = {
        member: moderator.pk,
        role_ids: [moderator.roleId],
        control_wrap: "AA==",
      };
      const roster = [
        ...boss.events,
        ...moderator.events,
        edition({
          vsk: VSK_ROLE,
          entityId: adminRoleId,
          content: adminRole,
          author: boss.pk,
          authority: boss.cite,
        }),
        edition({
          vsk: VSK_GRANT,
          entityId: adminEid,
          content: adminGrant,
          author: boss.pk,
          authority: boss.cite,
        }),
        edition({
          vsk: VSK_GRANT,
          entityId: moderator.grantEid,
          content: reissue,
          author: admin,
          authority: {
            entityId: adminEid,
            version: 1n,
            editionHash: hashOf(adminEid, 1n, adminGrant),
          },
          version: 2n,
          prevHash: moderator.grantHash,
        }),
      ];
      const c = chain();
      c.push([boss.pk]);
      c.push([victim], moderator);
      const events = [...roster, ...c.events];
      const fresh = fold(events);
      expect(sorted(fresh)).toEqual([victim]);
      _resetControlMemosForTests();
      const tracking = fold(
        events,
        new Map([
          [
            bytesToHex(moderator.grantEid),
            {
              version: 2n,
              hash: hashOf(
                moderator.grantEid,
                2n,
                reissue,
                moderator.grantHash,
              ),
            },
          ],
        ]),
      );
      expect(sorted(tracking)).toEqual([victim]);
      expect(headOf(tracking)).toBe(2n);
    });
  });

  describe("outcome changes the rule brings", () => {
    it("ACCEPTED: a ban lifted by someone since demoted is a ban again, and the member's own later edition does not stand", () => {
      // Every legacy decision is unmade with its signer's authority (there
      // is no Tenure before Roles v2), the lift included. `main` let the
      // once-banned moderator's v3 stand, since the fold fell through the
      // refused v2 to any other BAN holder's edition.
      const moderator = seat(2, Permissions.BAN);
      const lifter = seat(2, Permissions.BAN);
      const c = chain();
      c.push([moderator.pk]);
      c.push([], lifter);
      c.push([victim], moderator);
      const strip = { member: lifter.pk, role_ids: [] };
      const events = [
        ...moderator.events,
        ...lifter.events,
        ...c.events,
        edition({
          vsk: VSK_GRANT,
          entityId: lifter.grantEid,
          content: strip,
          version: 2n,
          prevHash: lifter.grantHash,
        }),
      ];
      const folded = everyReader(events);
      expect(sorted(folded)).toEqual([moderator.pk]);
      expect(headOf(folded)).toBe(1n);
    });

    it("a tracking reader whose settled edition the Roster now refuses reads the list a fresh reader reads", () => {
      // `main` never seated anything below the floor, so this reader read NO
      // Banlist at all — the owner's own ban gone with the moderator's.
      // "The client lets it go for the predecessor that edition names and
      // folds on from there" (§1), on evidence a relay can't shape: the
      // settled edition is served, and so is the whole Roster.
      const moderator = seat(2, Permissions.BAN);
      const other = getPublicKey(generateSecretKey());
      const c = chain();
      c.push([other]);
      const settled = c.push([other, victim], moderator);
      const events = [
        ...moderator.events,
        ...c.events,
        edition({
          vsk: VSK_GRANT,
          entityId: moderator.grantEid,
          content: { member: moderator.pk, role_ids: [] },
          version: 2n,
          prevHash: moderator.grantHash,
        }),
      ];
      const fresh = fold(events);
      expect(sorted(fresh)).toEqual([other]);
      _resetControlMemosForTests();
      const tracking = fold(events, new Map([[banKey, settled]]));
      expect(sorted(tracking)).toEqual([other]);
      expect(headOf(tracking)).toBe(1n);
    });

    it("and a dangling Grant edition anyone could plant does not hold it at nothing", () => {
      // §1 lets the settled edition go only when every Role and Grant the
      // reader settled on is served too. Grimoire does not ask for that: the
      // fold reads the whole store, so a relay cannot withhold them, while
      // one junk edition above a Grant's floor fakes the gap for anyone
      // holding the staff key, and the reader that then refused to step down
      // would read no Banlist at all (as `main` did, junk or not).
      const moderator = seat(2, Permissions.BAN);
      const other = getPublicKey(generateSecretKey());
      const c = chain();
      c.push([other]);
      const settled = c.push([other, victim], moderator);
      const events = [
        ...moderator.events,
        ...c.events,
        edition({
          vsk: VSK_GRANT,
          entityId: moderator.grantEid,
          content: { member: moderator.pk, role_ids: [] },
          version: 2n,
          prevHash: moderator.grantHash,
        }),
        edition({
          vsk: VSK_GRANT,
          entityId: moderator.grantEid,
          content: { member: moderator.pk, role_ids: [moderator.roleId] },
          author: getPublicKey(generateSecretKey()),
          version: 9n,
          prevHash: random32(),
        }),
      ];
      const tracking = fold(
        events,
        new Map([
          [banKey, settled],
          [
            bytesToHex(moderator.grantEid),
            {
              version: 2n,
              hash: hashOf(
                moderator.grantEid,
                2n,
                { member: moderator.pk, role_ids: [] },
                moderator.grantHash,
              ),
            },
          ],
        ]),
      );
      expect(sorted(tracking)).toEqual([other]);
      expect(headOf(tracking)).toBe(1n);
    });

    it("a tracking reader floored on a banned member's edition of ANY entity falls back as a fresh one does", () => {
      // "A ban … takes its target's editions out of the chain, …, the
      // settled one included, so the client reads the entity as a reader
      // holding no floor would, falling back to whatever stood before them"
      // (§1). `main` kept the floor, so the Channel the banned admin renamed
      // vanished for every reader that had seen the rename.
      const admin = seat(2, Permissions.MANAGE_CHANNELS);
      const channelId = random32();
      const first = { name: "general", private: false };
      const renamed = { name: "renamed", private: false };
      const h1 = hashOf(channelId, 1n, first);
      const events = [
        ...admin.events,
        edition({ vsk: VSK_CHANNEL, entityId: channelId, content: first }),
        edition({
          vsk: VSK_CHANNEL,
          entityId: channelId,
          content: renamed,
          author: admin.pk,
          authority: admin.cite,
          version: 2n,
          prevHash: h1,
        }),
        edition({ vsk: VSK_BANLIST, entityId: banEid, content: [admin.pk] }),
      ];
      const fresh = fold(events);
      expect(fresh.channels.get(bytesToHex(channelId))?.name).toBe("general");
      _resetControlMemosForTests();
      const tracking = fold(
        events,
        new Map([
          [
            bytesToHex(channelId),
            { version: 2n, hash: hashOf(channelId, 2n, renamed, h1) },
          ],
        ]),
      );
      expect(tracking.channels.get(bytesToHex(channelId))?.name).toBe(
        "general",
      );
      expect(tracking.incomplete).toEqual([]);
    });

    describe("a re-signed copy of the settled edition does not keep its floor (CORD-04 §1 'a copy … proves nothing about the edition it copies')", () => {
      // Review round 4. A legacy hash names content alone, so anyone holding
      // the staff key re-signs the settled edition under a key of their own.
      // The floor was kept whenever "someone else also signed" it: the
      // banned member's original was taken out, the copy was inadmissible,
      // and the entity sat at a floor nothing could reach.
      const stranger = getPublicKey(generateSecretKey());

      /** A reader as `concord-state` runs it: floors raised from each fold. */
      const track = (batches: OpenedEvent[][]) => {
        const floors = new Map<string, EntityHead>();
        const seen: OpenedEvent[] = [];
        let folded = fold([]);
        for (const batch of batches) {
          seen.push(...batch);
          _resetControlMemosForTests();
          folded = fold(seen, new Map(floors));
          for (const [eid, head] of folded.heads) {
            const prior = floors.get(eid);
            if (!prior || head.version > prior.version) floors.set(eid, head);
          }
        }
        return folded;
      };

      it("a moderator's ban stands when their Grant was last re-signed by a since-banned admin", () => {
        const admin = seat(1, Permissions.MANAGE_ROLES | Permissions.BAN);
        const moderator = seat(2, Permissions.BAN);
        const target = seat(3, Permissions.BAN);
        const reissue = {
          member: moderator.pk,
          role_ids: [moderator.roleId],
          control_wrap: "AA==",
        };
        const resigned = (author: string, authority?: AuthorityCitation) =>
          edition({
            vsk: VSK_GRANT,
            entityId: moderator.grantEid,
            content: reissue,
            author,
            authority,
            version: 2n,
            prevHash: moderator.grantHash,
          });
        const c = chain();
        c.push([admin.pk]);
        c.push([admin.pk, target.pk], moderator);
        const batches = [
          [
            ...admin.events,
            ...moderator.events,
            ...target.events,
            resigned(admin.pk, admin.cite),
          ],
          [c.events[0]],
          [resigned(stranger)],
          [c.events[1]],
        ];
        expect(fold(batches.flat()).banned.has(target.pk)).toBe(true);
        const tracking = track(batches);
        expect(tracking.banned.has(target.pk)).toBe(true);
        expect(headOf(tracking)).toBe(2n);
      });

      it("a Channel a banned admin renamed falls back for every reader, copy or not", () => {
        const admin = seat(2, Permissions.MANAGE_CHANNELS);
        const channelId = random32();
        const key = bytesToHex(channelId);
        const first = { name: "general", private: false };
        const renamed = { name: "renamed", private: false };
        const h1 = hashOf(channelId, 1n, first);
        const rename = (author: string, authority?: AuthorityCitation) =>
          edition({
            vsk: VSK_CHANNEL,
            entityId: channelId,
            content: renamed,
            author,
            authority,
            version: 2n,
            prevHash: h1,
          });
        const batches = [
          [
            ...admin.events,
            edition({ vsk: VSK_CHANNEL, entityId: channelId, content: first }),
            rename(admin.pk, admin.cite),
          ],
          [
            edition({
              vsk: VSK_BANLIST,
              entityId: banEid,
              content: [admin.pk],
            }),
          ],
          [rename(stranger)],
        ];
        expect(fold(batches.flat()).channels.get(key)?.name).toBe("general");
        expect(track(batches).channels.get(key)?.name).toBe("general");
      });
    });

    it("BY THE SPEC: banning a moderator unmakes their demotions, so a member they demoted holds BAN again", () => {
      // Not a way round the rule: without a Tenure "a ban … takes its
      // target's editions out", the strip included, and the member the
      // owner once seated stands on the owner's Grant again. Their lift is
      // a BAN holder's, and "removals no rank checks" (§2). The owner's
      // remedy is their own strip, which no ban unmakes.
      const moderator = seat(2, Permissions.BAN | Permissions.MANAGE_ROLES);
      const sleeper = seat(3, Permissions.BAN);
      const strip = edition({
        vsk: VSK_GRANT,
        entityId: sleeper.grantEid,
        content: { member: sleeper.pk, role_ids: [] },
        author: moderator.pk,
        authority: moderator.cite,
        version: 2n,
        prevHash: sleeper.grantHash,
      });
      const c = chain();
      c.push([moderator.pk]);
      c.push([], sleeper);
      const events = [
        ...moderator.events,
        ...sleeper.events,
        strip,
        ...c.events,
      ];
      expect(everyReader(events).banned.size).toBe(0);
      // The owner strips the sleeper themselves: the lift is refused.
      const owned = [
        ...moderator.events,
        ...sleeper.events,
        edition({
          vsk: VSK_GRANT,
          entityId: sleeper.grantEid,
          content: { member: sleeper.pk, role_ids: [] },
          version: 2n,
          prevHash: sleeper.grantHash,
        }),
        ...c.events,
      ];
      expect(sorted(everyReader(owned))).toEqual([moderator.pk]);
    });
  });

  describe("ban times are read off the Roster the final list leaves", () => {
    it("a moderator's far-future ban, lifted, dates nothing once the owner demotes them", () => {
      // `bannedAt` hides every Join dated before it. On `main` this one was
      // dropped too (the gate read the Roster as it stands); pinned so the
      // owner keeps the remedy.
      const rogue = seat(2, Permissions.BAN);
      const c = chain();
      c.push([victim], rogue, { createdAt: 4_000_000_000 });
      c.push([]);
      const events = [...rogue.events, ...c.events];
      expect(fold(events).bannedAt.get(victim)).toBe(4_000_000_000);
      _resetControlMemosForTests();
      const demoted = fold([
        ...events,
        edition({
          vsk: VSK_GRANT,
          entityId: rogue.grantEid,
          content: { member: rogue.pk, role_ids: [] },
          version: 2n,
          prevHash: rogue.grantHash,
        }),
      ]);
      expect(demoted.bannedAt.has(victim)).toBe(false);
    });

    it("nor once the owner bans them", () => {
      const rogue = seat(2, Permissions.BAN);
      const c = chain();
      c.push([victim], rogue, { createdAt: 4_000_000_000 });
      c.push([rogue.pk], undefined, { createdAt: 1_000 });
      const folded = fold([...rogue.events, ...c.events]);
      expect(sorted(folded)).toEqual([rogue.pk]);
      expect(folded.bannedAt.has(victim)).toBe(false);
      expect(folded.bannedAt.get(rogue.pk)).toBe(1_000);
    });

    it("an edition that was never the held list dates nothing", () => {
      // A sibling that lost its version to the owner's, and an edition the
      // walk never reaches, both signed by a moderator in good standing.
      const moderator = seat(2, Permissions.BAN);
      const c = chain();
      c.push([], undefined, { createdAt: 1_000 });
      c.push([victim], moderator, { on: null, createdAt: 4_000_000_000 });
      const folded = fold([...moderator.events, ...c.events]);
      expect(folded.banned.size).toBe(0);
      expect(folded.bannedAt.has(victim)).toBe(false);
    });
  });
});

describe("the delegation fixpoint (CORD-04 §2)", () => {
  const roleId = random32();
  const rid = bytesToHex(roleId);
  const member = getPublicKey(generateSecretKey());
  const grantEid = grantLocator(CID, hex32(member));
  const role = {
    role_id: rid,
    name: "Mod",
    position: 5,
    permissions: (
      Permissions.MANAGE_METADATA | Permissions.MANAGE_ROLES
    ).toString(),
  };
  const grant = { member, role_ids: [rid] };

  it("seats an owner-rooted role and grant", () => {
    const folded = fold([
      edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
      edition({ vsk: VSK_GRANT, entityId: grantEid, content: grant }),
    ]);
    expect(folded.roster.roles).toHaveLength(1);
    expect(folded.roster.grants).toHaveLength(1);
  });

  it("drops a SELF-GRANT — an entity never waits on itself for rank", () => {
    // The whole point of the fixpoint: a stranger granting themselves a role
    // has no authority source but the very entity being decided.
    const folded = fold([
      edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
      edition({
        vsk: VSK_GRANT,
        entityId: grantEid,
        content: grant,
        author: member, // granting themselves
      }),
    ]);
    expect(folded.roster.grants).toHaveLength(0);
  });

  it("drops a role minted by someone with no authority", () => {
    const stranger = getPublicKey(generateSecretKey());
    const folded = fold([
      edition({
        vsk: VSK_ROLE,
        entityId: roleId,
        content: role,
        author: stranger,
      }),
    ]);
    expect(folded.roster.roles).toHaveLength(0);
  });

  it("requires the entity coordinate to be the role's own id (anti-spoofing)", () => {
    const folded = fold([
      edition({ vsk: VSK_ROLE, entityId: random32(), content: role }),
    ]);
    expect(folded.roster.roles).toHaveLength(0);
  });

  it("requires the grant coordinate to be the member's locator (anti-spoofing)", () => {
    const folded = fold([
      edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
      edition({ vsk: VSK_GRANT, entityId: random32(), content: grant }),
    ]);
    expect(folded.roster.grants).toHaveLength(0);
  });

  it("is a function of the edition SET, not its arrival order", () => {
    const events = [
      edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
      edition({ vsk: VSK_GRANT, entityId: grantEid, content: grant }),
    ];
    const forward = fold(events);
    _resetControlMemosForTests();
    const reversed = fold([...events].reverse());
    expect(reversed.roster.roles.map((r) => r.roleId)).toEqual(
      forward.roster.roles.map((r) => r.roleId),
    );
    expect(reversed.roster.grants.map((g) => g.member)).toEqual(
      forward.roster.grants.map((g) => g.member),
    );
  });
});

/** A role whose position and permissions the fixtures vary. */
const roleAt = (id: Uint8Array, position: number, perms: bigint) => ({
  role_id: bytesToHex(id),
  name: `role-${position}`,
  position,
  permissions: perms.toString(),
});

/**
 * The three mechanisms in `authorizeDelegation` that look over-engineered and
 * are not. Each fixture here is built so that REMOVING the mechanism changes the
 * roster — a suite that folds one role plus one grant of different vsks cannot
 * distinguish any of them, because roles always settle before grants and a
 * single-candidate entity has nothing to defer on.
 */
describe("authorizeDelegation's load-bearing mechanisms", () => {
  it("the RANKS-FROZEN deferral: a legitimate revoke survives folding out of order", () => {
    // The admin's own Grant must settle before their revoke of the mod can be
    // judged — otherwise the revoke drops as "issued by nobody" and the mod
    // keeps a role an authorized admin took away. Which entity is decided first
    // is eid-sorted, so this is arranged to be the WRONG order: the target's
    // grant sorts before the admin's own.
    // Grant locators are hashes, so the processing order is not ours to choose
    // — it is ground for. Skipping when the order comes out favourable would
    // make this test pass without exercising anything.
    const admin = getPublicKey(generateSecretKey());
    const adminGrantEid = grantLocator(CID, hex32(admin));
    let mod = "";
    let modGrantEid = adminGrantEid;
    for (let i = 0; i < 5000; i++) {
      const candidate = getPublicKey(generateSecretKey());
      const eid = grantLocator(CID, hex32(candidate));
      if (bytesToHex(eid) < bytesToHex(adminGrantEid)) {
        mod = candidate;
        modGrantEid = eid;
        break;
      }
    }
    expect(bytesToHex(modGrantEid) < bytesToHex(adminGrantEid)).toBe(true);

    const adminRoleId = random32();
    const modRoleId = random32();
    const adminRole = roleAt(adminRoleId, 1, Permissions.MANAGE_ROLES);
    const modRole = roleAt(modRoleId, 5, Permissions.MANAGE_MESSAGES);
    const adminGrant = { member: admin, role_ids: [adminRole.role_id] };
    const modGrantV1 = { member: mod, role_ids: [modRole.role_id] };
    const modGrantV2 = { member: mod, role_ids: [] };
    const modV1Hash = hashOf(modGrantEid, 1n, modGrantV1);

    const folded = fold([
      edition({ vsk: VSK_ROLE, entityId: adminRoleId, content: adminRole }),
      edition({ vsk: VSK_ROLE, entityId: modRoleId, content: modRole }),
      edition({ vsk: VSK_GRANT, entityId: adminGrantEid, content: adminGrant }),
      edition({ vsk: VSK_GRANT, entityId: modGrantEid, content: modGrantV1 }),
      // The admin revokes, citing their own Grant.
      edition({
        vsk: VSK_GRANT,
        entityId: modGrantEid,
        content: modGrantV2,
        author: admin,
        version: 2n,
        prevHash: modV1Hash,
        authority: {
          entityId: adminGrantEid,
          version: 1n,
          editionHash: hashOf(adminGrantEid, 1n, adminGrant),
        },
      }),
    ]);
    const modGrantSeated = folded.roster.grants.find((g) => g.member === mod);
    expect(modGrantSeated?.roleIds).toEqual([]);
  });

  it("the REPLACE-RANK rule: a low-rank actor cannot revoke a higher-ranked member", () => {
    // Without it a revoke is free to anyone holding MANAGE_ROLES, whatever their
    // position — so the most junior moderator can strip an admin.
    const junior = getPublicKey(generateSecretKey());
    const senior = getPublicKey(generateSecretKey());
    const juniorGrantEid = grantLocator(CID, hex32(junior));
    const seniorGrantEid = grantLocator(CID, hex32(senior));
    const juniorRoleId = random32();
    const seniorRoleId = random32();
    const juniorRole = roleAt(juniorRoleId, 9, Permissions.MANAGE_ROLES);
    const seniorRole = roleAt(seniorRoleId, 1, Permissions.MANAGE_ROLES);
    const juniorGrant = { member: junior, role_ids: [juniorRole.role_id] };
    const seniorGrantV1 = { member: senior, role_ids: [seniorRole.role_id] };
    const seniorGrantV2 = { member: senior, role_ids: [] };

    const folded = fold([
      edition({ vsk: VSK_ROLE, entityId: juniorRoleId, content: juniorRole }),
      edition({ vsk: VSK_ROLE, entityId: seniorRoleId, content: seniorRole }),
      edition({
        vsk: VSK_GRANT,
        entityId: juniorGrantEid,
        content: juniorGrant,
      }),
      edition({
        vsk: VSK_GRANT,
        entityId: seniorGrantEid,
        content: seniorGrantV1,
      }),
      edition({
        vsk: VSK_GRANT,
        entityId: seniorGrantEid,
        content: seniorGrantV2,
        author: junior,
        version: 2n,
        prevHash: hashOf(seniorGrantEid, 1n, seniorGrantV1),
        authority: {
          entityId: juniorGrantEid,
          version: 1n,
          editionHash: hashOf(juniorGrantEid, 1n, juniorGrant),
        },
      }),
    ]);
    // The revoke is inadmissible, so the senior keeps their role.
    expect(
      folded.roster.grants.find((g) => g.member === senior)?.roleIds,
    ).toEqual([seniorRole.role_id]);
  });

  it("AUTHORITY-FIRST sibling ordering beats a GROUND rumor id", () => {
    // Equal-version fork siblings are ordered by RANK before the rumor-id
    // tiebreak. The id is grindable and authority is not, so ordering by id
    // alone lets an attacker mine an id that sorts first and have their edition
    // displace their superior's.
    //
    // BOTH siblings must be independently admissible or the ordering decides
    // nothing — so the fork mints a position the junior may genuinely mint
    // (below their own), and the id is ground until it sorts FIRST. That is the
    // attack, executed.
    const junior = getPublicKey(generateSecretKey());
    const juniorGrantEid = grantLocator(CID, hex32(junior));
    const juniorRoleId = random32();
    const targetRoleId = random32();
    const juniorRole = roleAt(juniorRoleId, 9, Permissions.MANAGE_ROLES);
    const juniorGrant = { member: junior, role_ids: [juniorRole.role_id] };
    const juniorCitation = {
      entityId: juniorGrantEid,
      version: 1n,
      editionHash: hashOf(juniorGrantEid, 1n, juniorGrant),
    };

    const ownerVersion = roleAt(targetRoleId, 3, Permissions.MANAGE_MESSAGES);
    const ownerEdition = edition({
      vsk: VSK_ROLE,
      entityId: targetRoleId,
      content: ownerVersion,
    });

    // Grind a nonce until the fork's rumor id sorts BELOW the owner's, so an
    // id-only tiebreak would seat the fork.
    let forkEdition = ownerEdition;
    for (let nonce = 0; nonce < 2000; nonce++) {
      const candidate = edition({
        vsk: VSK_ROLE,
        entityId: targetRoleId,
        // Position 12 is BELOW the junior's own 9, so they may genuinely mint
        // it — which is what makes both siblings admissible and leaves the
        // ordering as the only thing deciding.
        content: { ...roleAt(targetRoleId, 12, 0n), nonce },
        author: junior,
        authority: juniorCitation,
      });
      if (candidate.rumorId < ownerEdition.rumorId) {
        forkEdition = candidate;
        break;
      }
    }
    expect(forkEdition.rumorId < ownerEdition.rumorId).toBe(true);

    const folded = fold([
      edition({ vsk: VSK_ROLE, entityId: juniorRoleId, content: juniorRole }),
      edition({
        vsk: VSK_GRANT,
        entityId: juniorGrantEid,
        content: juniorGrant,
      }),
      ownerEdition,
      forkEdition,
    ]);
    // The owner outranks everyone, so the owner's version wins despite the
    // fork's lower id.
    expect(
      folded.roster.roles.find((r) => r.roleId === bytesToHex(targetRoleId))
        ?.position,
    ).toBe(3);
  });

  it("terminates on a revocation cycle rather than spinning", () => {
    // Two admins each revoking the other, at the same version. The freeze
    // latches are what guarantee this settles at all — and settles the SAME way
    // whichever order the editions arrive in.
    const a = getPublicKey(generateSecretKey());
    const b = getPublicKey(generateSecretKey());
    const aEid = grantLocator(CID, hex32(a));
    const bEid = grantLocator(CID, hex32(b));
    const adminRoleId = random32();
    const adminRole = roleAt(adminRoleId, 1, Permissions.MANAGE_ROLES);
    const aGrant = { member: a, role_ids: [adminRole.role_id] };
    const bGrant = { member: b, role_ids: [adminRole.role_id] };

    const events = [
      edition({ vsk: VSK_ROLE, entityId: adminRoleId, content: adminRole }),
      edition({ vsk: VSK_GRANT, entityId: aEid, content: aGrant }),
      edition({ vsk: VSK_GRANT, entityId: bEid, content: bGrant }),
      edition({
        vsk: VSK_GRANT,
        entityId: aEid,
        content: { member: a, role_ids: [] },
        author: b,
        version: 2n,
        prevHash: hashOf(aEid, 1n, aGrant),
        authority: {
          entityId: bEid,
          version: 1n,
          editionHash: hashOf(bEid, 1n, bGrant),
        },
      }),
      edition({
        vsk: VSK_GRANT,
        entityId: bEid,
        content: { member: b, role_ids: [] },
        author: a,
        version: 2n,
        prevHash: hashOf(bEid, 1n, bGrant),
        authority: {
          entityId: aEid,
          version: 1n,
          editionHash: hashOf(aEid, 1n, aGrant),
        },
      }),
    ];
    const forward = fold(events);
    _resetControlMemosForTests();
    const reversed = fold([...events].reverse());
    const shape = (f: typeof forward) =>
      f.roster.grants
        .map((g) => `${g.member}:${g.roleIds.join(",")}`)
        .sort()
        .join("|");
    expect(shape(reversed)).toBe(shape(forward));
  });
});

/**
 * An admin at position 1 holding MANAGE_ROLES and nothing else, seated by the
 * owner — the signer the §3 and §5 fixtures judge.
 */
function adminFixture() {
  const admin = getPublicKey(generateSecretKey());
  const grantEid = grantLocator(CID, hex32(admin));
  const roleId = random32();
  const role = roleAt(roleId, 1, Permissions.MANAGE_ROLES);
  const grant = { member: admin, role_ids: [role.role_id] };
  const cite: AuthorityCitation = {
    entityId: grantEid,
    version: 1n,
    editionHash: hashOf(grantEid, 1n, grant),
  };
  const base = () => [
    edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
    edition({ vsk: VSK_GRANT, entityId: grantEid, content: grant }),
  ];
  return { admin, grantEid, roleId, role, grant, cite, base };
}

describe("a Role carries only bits its signer holds (CORD-04 §3)", () => {
  const seated = (
    folded: ReturnType<typeof fold>,
    roleId: Uint8Array,
  ): boolean =>
    folded.roster.roles.some((r) => r.roleId === bytesToHex(roleId));

  it("refuses a Role carrying a bit its signer lacks", () => {
    // Judged on the edition alone: the admin holds MANAGE_ROLES, so a Role it
    // mints carrying BAN would hand out authority the admin never had. Before,
    // MANAGE_ROLES plus outranking the position was the whole test.
    const { admin, cite, base } = adminFixture();
    const roleId = random32();
    const folded = fold([
      ...base(),
      edition({
        vsk: VSK_ROLE,
        entityId: roleId,
        content: roleAt(roleId, 5, Permissions.MANAGE_ROLES | Permissions.BAN),
        author: admin,
        authority: cite,
      }),
    ]);
    expect(seated(folded, roleId)).toBe(false);
  });

  it("seats a Role carrying only bits its signer holds", () => {
    const { admin, cite, base } = adminFixture();
    const roleId = random32();
    const folded = fold([
      ...base(),
      edition({
        vsk: VSK_ROLE,
        entityId: roleId,
        content: roleAt(roleId, 5, Permissions.MANAGE_ROLES),
        author: admin,
        authority: cite,
      }),
    ]);
    expect(seated(folded, roleId)).toBe(true);
  });

  it("counts only bits held through Roles ranked strictly ABOVE the position", () => {
    // "A bit held through a Role beneath what you act on lends nothing there"
    // (§3). The admin also holds a position-8 Role carrying BAN: it supports
    // a BAN-carrying Role at position 9, never one at position 5.
    const { admin, grantEid, roleId, role, base } = adminFixture();
    const lowRoleId = random32();
    const lowRole = roleAt(lowRoleId, 8, Permissions.BAN);
    const grant = { member: admin, role_ids: [role.role_id, lowRole.role_id] };
    const cite: AuthorityCitation = {
      entityId: grantEid,
      version: 1n,
      editionHash: hashOf(grantEid, 1n, grant),
    };
    const above = random32();
    const below = random32();
    const folded = fold([
      base()[0],
      edition({ vsk: VSK_ROLE, entityId: lowRoleId, content: lowRole }),
      edition({ vsk: VSK_GRANT, entityId: grantEid, content: grant }),
      edition({
        vsk: VSK_ROLE,
        entityId: above,
        content: roleAt(above, 5, Permissions.BAN),
        author: admin,
        authority: cite,
      }),
      edition({
        vsk: VSK_ROLE,
        entityId: below,
        content: roleAt(below, 9, Permissions.BAN),
        author: admin,
        authority: cite,
      }),
    ]);
    expect(roleId).toBeDefined();
    expect(seated(folded, above)).toBe(false);
    expect(seated(folded, below)).toBe(true);
  });

  it("exempts the owner, who holds no Role at all", () => {
    const roleId = random32();
    const folded = fold([
      edition({
        vsk: VSK_ROLE,
        entityId: roleId,
        content: roleAt(roleId, 1, ADMIN_ALL),
      }),
    ]);
    expect(seated(folded, roleId)).toBe(true);
  });
});

describe("a Grant naming a Role that resolves to nothing (CORD-04 §3, §5)", () => {
  const member = getPublicKey(generateSecretKey());
  const memberEid = grantLocator(CID, hex32(member));
  const modRoleId = random32();
  const modRole = roleAt(modRoleId, 5, Permissions.MANAGE_MESSAGES);
  /** An id no Role edition is served for. */
  const ghost = bytesToHex(random32());
  const v1 = { member, role_ids: [modRole.role_id] };
  const h1 = hashOf(memberEid, 1n, v1);
  const seated = (folded: ReturnType<typeof fold>) =>
    folded.roster.grants.find((g) => g.member === member);
  const headVersion = (folded: ReturnType<typeof fold>) =>
    folded.heads.get(bytesToHex(memberEid))?.version;

  it("still stands, handing out the rest — never falling back to its predecessor", () => {
    // Before, a non-owner Grant required every role_id to resolve, so this
    // edition dropped and the member kept what v1 gave them: the Role a
    // missing id would have decided the fold (§3).
    const { admin, cite, base } = adminFixture();
    const v2 = { member, role_ids: [ghost, modRole.role_id] };
    const folded = fold([
      ...base(),
      edition({ vsk: VSK_ROLE, entityId: modRoleId, content: modRole }),
      edition({ vsk: VSK_GRANT, entityId: memberEid, content: v1 }),
      edition({
        vsk: VSK_GRANT,
        entityId: memberEid,
        content: v2,
        author: admin,
        version: 2n,
        prevHash: h1,
        authority: cite,
      }),
    ]);
    expect(seated(folded)?.roleIds).toEqual([ghost, modRole.role_id]);
    expect(headVersion(folded)).toBe(2n);
    expect(effectivePermissions(folded.roster, member)).toBe(
      Permissions.MANAGE_MESSAGES,
    );
  });

  it("still outranks every Role that DOES resolve", () => {
    // The missing id excuses nothing about the rest: a Role at position 1,
    // the admin's own, is one the admin cannot hand out.
    const { admin, role, cite, base } = adminFixture();
    const v2 = { member, role_ids: [ghost, role.role_id] };
    const folded = fold([
      ...base(),
      edition({ vsk: VSK_ROLE, entityId: modRoleId, content: modRole }),
      edition({ vsk: VSK_GRANT, entityId: memberEid, content: v1 }),
      edition({
        vsk: VSK_GRANT,
        entityId: memberEid,
        content: v2,
        author: admin,
        version: 2n,
        prevHash: h1,
        authority: cite,
      }),
    ]);
    expect(seated(folded)?.roleIds).toEqual([modRole.role_id]);
    expect(headVersion(folded)).toBe(1n);
  });

  it("a strip — role_ids resolving to no Role — MUST cite", () => {
    const { admin, base } = adminFixture();
    for (const strip of [[], [ghost]]) {
      const folded = fold([
        ...base(),
        edition({ vsk: VSK_ROLE, entityId: modRoleId, content: modRole }),
        edition({ vsk: VSK_GRANT, entityId: memberEid, content: v1 }),
        edition({
          vsk: VSK_GRANT,
          entityId: memberEid,
          content: { member, role_ids: strip },
          author: admin,
          version: 2n,
          prevHash: h1,
        }),
      ]);
      expect(seated(folded)?.roleIds).toEqual([modRole.role_id]);
      expect(headVersion(folded)).toBe(1n);
    }
  });

  it("a cited strip stands, whether its role_ids are empty or all missing", () => {
    const { admin, cite, base } = adminFixture();
    for (const strip of [[], [ghost]]) {
      const folded = fold([
        ...base(),
        edition({ vsk: VSK_ROLE, entityId: modRoleId, content: modRole }),
        edition({ vsk: VSK_GRANT, entityId: memberEid, content: v1 }),
        edition({
          vsk: VSK_GRANT,
          entityId: memberEid,
          content: { member, role_ids: strip },
          author: admin,
          version: 2n,
          prevHash: h1,
          authority: cite,
        }),
      ]);
      expect(seated(folded)?.roleIds).toEqual(strip);
      expect(headVersion(folded)).toBe(2n);
      expect(effectivePermissions(folded.roster, member)).toBe(0n);
    }
  });
});

describe("optional citations on Role and Grant editions (CORD-04 §5)", () => {
  it("seats an UNCITED Role edition on rank alone", () => {
    // Which editions must cite is fixed per entity; a Role MAY omit `vac`.
    // Before, every non-owner Role edition had to cite.
    const { admin, base } = adminFixture();
    const roleId = random32();
    const folded = fold([
      ...base(),
      edition({
        vsk: VSK_ROLE,
        entityId: roleId,
        content: roleAt(roleId, 5, 0n),
        author: admin,
      }),
    ]);
    expect(folded.roster.roles.map((r) => r.roleId)).toContain(
      bytesToHex(roleId),
    );
  });

  it("seats an UNCITED Grant that hands out a Role on rank alone", () => {
    const { admin, base } = adminFixture();
    const member = getPublicKey(generateSecretKey());
    const roleId = random32();
    const role = roleAt(roleId, 5, 0n);
    const folded = fold([
      ...base(),
      edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
      edition({
        vsk: VSK_GRANT,
        entityId: grantLocator(CID, hex32(member)),
        content: { member, role_ids: [role.role_id] },
        author: admin,
      }),
    ]);
    expect(
      folded.roster.grants.find((g) => g.member === member)?.roleIds,
    ).toEqual([role.role_id]);
  });

  it("a citation that IS present still binds — a wrong hash parks the edition", () => {
    const { admin, grantEid, base } = adminFixture();
    const roleId = random32();
    const folded = fold([
      ...base(),
      edition({
        vsk: VSK_ROLE,
        entityId: roleId,
        content: roleAt(roleId, 5, 0n),
        author: admin,
        authority: { entityId: grantEid, version: 1n, editionHash: random32() },
      }),
    ]);
    expect(folded.roster.roles.map((r) => r.roleId)).not.toContain(
      bytesToHex(roleId),
    );
  });

  it("still drops an uncited Role from someone with no rank", () => {
    const stranger = getPublicKey(generateSecretKey());
    const roleId = random32();
    const folded = fold([
      edition({
        vsk: VSK_ROLE,
        entityId: roleId,
        content: roleAt(roleId, 5, 0n),
        author: stranger,
      }),
    ]);
    expect(folded.roster.roles).toHaveLength(0);
  });
});

describe("the vac authority citation (CORD-04 §5)", () => {
  const roleId = random32();
  const rid = bytesToHex(roleId);
  const admin = getPublicKey(generateSecretKey());
  const grantEid = grantLocator(CID, hex32(admin));
  const role = {
    role_id: rid,
    name: "Admin",
    position: 1,
    permissions: Permissions.MANAGE_METADATA.toString(),
  };
  const grant = { member: admin, role_ids: [rid] };

  const base = () => [
    edition({ vsk: VSK_ROLE, entityId: roleId, content: role }),
    edition({ vsk: VSK_GRANT, entityId: grantEid, content: grant }),
  ];

  it("honors an action citing the actor's own Grant at the folded head", () => {
    const folded = fold([
      ...base(),
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "Renamed", relays: [] },
        author: admin,
        authority: {
          entityId: grantEid,
          version: 1n,
          editionHash: hashOf(grantEid, 1n, grant),
        },
      }),
    ]);
    expect(folded.metadata?.name).toBe("Renamed");
  });

  it("refuses a non-owner action carrying NO citation at all", () => {
    const folded = fold([
      ...base(),
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "Uncited", relays: [] },
        author: admin,
      }),
    ]);
    expect(folded.metadata).toBeUndefined();
  });

  it("refuses a citation naming a FOREIGN entity", () => {
    // Citing an edition we happen to hold cannot borrow completeness.
    const folded = fold([
      ...base(),
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "Borrowed", relays: [] },
        author: admin,
        authority: {
          entityId: random32(),
          version: 1n,
          editionHash: hashOf(grantEid, 1n, grant),
        },
      }),
    ]);
    expect(folded.metadata).toBeUndefined();
  });

  it("refuses a citation whose HASH is not the edition that won our fold", () => {
    // Same version, wrong hash: they cited a non-canonical fork of their own
    // Grant.
    const folded = fold([
      ...base(),
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "Forked", relays: [] },
        author: admin,
        authority: {
          entityId: grantEid,
          version: 1n,
          editionHash: random32(),
        },
      }),
    ]);
    expect(folded.metadata).toBeUndefined();
  });

  it("refuses a citation AHEAD of what we hold — fail closed, then self-heal", () => {
    // We are behind: we cannot confirm the authority, so the action parks
    // rather than being honored on the strength of some other grant.
    const folded = fold([
      ...base(),
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "Future", relays: [] },
        author: admin,
        authority: {
          entityId: grantEid,
          version: 9n,
          editionHash: hashOf(grantEid, 9n, grant),
        },
      }),
    ]);
    expect(folded.metadata).toBeUndefined();
  });

  it("never asks the OWNER to cite anything", () => {
    // The owner is proven by the community_id itself — no Grant exists to cite.
    const folded = fold([
      edition({
        vsk: VSK_METADATA,
        entityId: CID,
        content: { name: "Owner", relays: [] },
      }),
    ]);
    expect(folded.metadata?.name).toBe("Owner");
  });
});

describe("refuse-downgrade and gap detection (CORD-04 §1)", () => {
  const channelId = random32();
  const v1 = { name: "general", private: false };
  const v2 = { name: "renamed", private: false };
  const h1 = hashOf(channelId, 1n, v1);
  const h2 = hashOf(channelId, 2n, v2, h1);

  it("holds at the floor when the chain to it is withheld", () => {
    // The withheld-middle attack: a relay serves a HIGHER dangling edition and
    // nothing linking to what we already accepted. Adopting it would let the
    // attacker choose our state.
    const priorHeads = new Map<string, EntityHead>([
      [bytesToHex(channelId), { version: 2n, hash: h2 }],
    ]);
    const folded = fold(
      [
        edition({
          vsk: VSK_CHANNEL,
          entityId: channelId,
          content: { name: "attacker", private: false },
          version: 5n,
          prevHash: random32(),
        }),
      ],
      priorHeads,
    );
    expect(folded.channels.size).toBe(0);
    expect(folded.incomplete).toContain(bytesToHex(channelId));
  });

  it("reports a floored entity with ZERO served editions as incomplete", () => {
    const priorHeads = new Map<string, EntityHead>([
      [bytesToHex(channelId), { version: 2n, hash: h2 }],
    ]);
    const folded = fold([], priorHeads);
    expect(folded.incomplete).toContain(bytesToHex(channelId));
  });

  it("does NOT flag an entity that was served but authority-rejected", () => {
    // A deliberate drop, not data loss. Flagging it would false-abort the
    // re-sweep on a plane that is perfectly well served.
    const stranger = getPublicKey(generateSecretKey());
    const folded = fold([
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: v1,
        author: stranger,
      }),
    ]);
    expect(folded.incomplete).toEqual([]);
  });

  it("a fresh joiner with no floor still accepts a dangling head", () => {
    // The legitimate compaction bootstrap: after a Refounding every re-wrapped
    // head has a `prev` naming an edition that no longer exists.
    const folded = fold([
      edition({
        vsk: VSK_CHANNEL,
        entityId: channelId,
        content: v2,
        version: 7n,
        prevHash: random32(),
      }),
    ]);
    expect(folded.channels.get(bytesToHex(channelId))?.name).toBe("renamed");
  });
});

describe("pin lists (vsk 11)", () => {
  const channelId = random32();
  const channelIdHex = bytesToHex(channelId);
  const pinEid = pinsLocator(CID, channelId);
  const channelDef = () =>
    edition({
      vsk: VSK_CHANNEL,
      entityId: channelId,
      content: { name: "general", private: false },
    });

  it("folds the head at the channel's own coordinate", () => {
    const content = { entries: [{ seal: {}, keys: "00" }] };
    const folded = fold([
      channelDef(),
      edition({ vsk: VSK_PINS, entityId: pinEid, content }),
    ]);
    // The RAW content: only a channel keyholder can verify the entries, and the
    // fold holds no channel keys.
    expect(folded.pins.get(channelIdHex)).toBe(JSON.stringify(content));
  });

  it("drops an edition from someone without PIN_MESSAGES", () => {
    const stranger = getPublicKey(generateSecretKey());
    const folded = fold([
      channelDef(),
      edition({
        vsk: VSK_PINS,
        entityId: pinEid,
        content: { entries: [] },
        author: stranger,
      }),
    ]);
    expect(folded.pins.has(channelIdHex)).toBe(false);
  });

  it("ignores a list at a coordinate no channel of ours derives", () => {
    // The eid is a hash of (community_id, channel_id): a list naming a channel
    // this member cannot see is not addressable here at all.
    const folded = fold([
      channelDef(),
      edition({
        vsk: VSK_PINS,
        entityId: pinsLocator(CID, random32()),
        content: { entries: [] },
      }),
    ]);
    expect(folded.pins.size).toBe(0);
  });
});

describe("invite registries (vsk 8)", () => {
  const linkSigner = bytesToHex(random32());
  const ownerEid = inviteLinksLocator(CID, hex32(OWNER));

  it("folds a creator's live links, and reads Public from them", () => {
    const folded = fold([
      edition({
        vsk: VSK_INVITE_REGISTRY,
        entityId: ownerEid,
        content: [linkSigner],
      }),
    ]);
    // Coordinates only — the Registry carries no tokens, URLs or secrets, so a
    // member can see that a link exists without being able to use one.
    expect(folded.inviteLinks.get(OWNER)).toEqual([linkSigner]);
  });

  it("reads Private when the last link is retired", () => {
    const v1 = [linkSigner];
    const h1 = hashOf(ownerEid, 1n, v1);
    const folded = fold([
      edition({ vsk: VSK_INVITE_REGISTRY, entityId: ownerEid, content: v1 }),
      edition({
        vsk: VSK_INVITE_REGISTRY,
        entityId: ownerEid,
        content: [],
        version: 2n,
        prevHash: h1,
      }),
    ]);
    expect(folded.inviteLinks.size).toBe(0);
  });

  it("refuses links published into ANOTHER creator's coordinate", () => {
    // The coordinate binds to its creator, so an edition whose eid is not the
    // one the ACTOR derives is a forgery into someone else's list — which the
    // fold would otherwise attribute to its owner.
    const stranger = getPublicKey(generateSecretKey());
    const folded = fold([
      edition({
        vsk: VSK_INVITE_REGISTRY,
        entityId: inviteLinksLocator(CID, hex32(stranger)),
        content: [linkSigner],
      }),
    ]);
    expect(folded.inviteLinks.size).toBe(0);
  });

  it("drops an edition from someone without CREATE_INVITE", () => {
    const stranger = getPublicKey(generateSecretKey());
    const folded = fold([
      edition({
        vsk: VSK_INVITE_REGISTRY,
        entityId: inviteLinksLocator(CID, hex32(stranger)),
        content: [linkSigner],
        author: stranger,
      }),
    ]);
    expect(folded.inviteLinks.size).toBe(0);
  });
});
