/**
 * Differential: one input, two folds.
 *
 * The Control editions the reference CLI (`@applesauce/concord-cli` 0.4.0)
 * published into the fixture Community, opened ONCE by grimoire's readers,
 * are fed to:
 *
 *   - grimoire's `foldControlState` (`control.ts`) — the fold every grimoire
 *     reader consumes. This Community never published `@everyone`, so this is
 *     grimoire's OWN legacy-Roster fold, not the library's Roles v2 one;
 *   - the library's `foldControl` (`@applesauce/concord/helpers`), at the
 *     version pinned in package.json (0.4.0).
 *
 * Both are projected onto one neutral shape (roles, holders, banlist,
 * channels, metadata, invite links) and compared. Nicknames are compared
 * only on grimoire's side here: the library's nickname fold
 * (`foldGuestbookPolicy`) is not exported from `/helpers` at 0.3.0 or 0.4.0, so there
 * is no public library entry point to diff against.
 *
 * The fixture's secret keys are THROWAWAY keys from a local-relay run (see
 * `cli-interop.test.ts`). No network.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { getPublicKey, nip44 } from "nostr-tools";
import type { NostrEvent } from "nostr-tools/pure";
import {
  compareSidebarOrder as libCompareSidebarOrder,
  decodeBaseWrappedKey as libDecodeBaseWrappedKey,
  encodeBaseWrappedKey,
  foldControl,
  groupRotations as libGroupRotations,
  isRankKey,
  parseRekeyResult,
} from "@applesauce/concord/helpers";
import {
  decodeWrappedBaseKey,
  findBlobs,
  groupRotations,
  parseRekey,
} from "@/lib/concord/rekey";
import { controlSignerGroupKey } from "@/lib/concord/derive";
import { KIND_REKEY, KIND_SEAL_ENCRYPTED } from "@/lib/concord/kinds";
import type { OpenedEvent } from "@/lib/concord/stream";
import {
  compareSidebarOrder as localCompareSidebarOrder,
  rankKeyOf,
} from "@/lib/concord/channels";
import type {
  CommunityState,
  DecodedEvent,
  JoinMaterial as LibJoinMaterial,
} from "@applesauce/concord";

import fixture from "./cli-0.4.0.fixture.json";
import {
  liveEntries,
  parseCommunityList,
  rehydrateCommunity,
} from "@/lib/concord/community-list";
import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
  type FoldedControl,
} from "@/lib/concord/control";
import { currentControlPlane } from "@/lib/concord/control-address";
import { bytesToHex, hexToBytes } from "@/lib/concord/derive";
import { KIND_COMMUNITY_LIST, KIND_WRAP } from "@/lib/concord/kinds";
import { openWrap, type OpenedWireEvent } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";

const events = fixture.events as NostrEvent[];
const NOW_MS = (Math.max(...events.map((e) => e.created_at)) + 3600) * 1000;

function communityOf(who: "alice" | "bob"): Community {
  const sk = hexToBytes(fixture.secretKeys[who]);
  const pk = getPublicKey(sk);
  const ev = events.find(
    (e) => e.kind === KIND_COMMUNITY_LIST && e.pubkey === pk,
  )!;
  const list = parseCommunityList(
    nip44.decrypt(ev.content, nip44.getConversationKey(sk, pk)),
  );
  return rehydrateCommunity(liveEntries(list)[0])!;
}

/** The current-epoch Control Plane, opened once by grimoire. */
function openedControl(community: Community): OpenedWireEvent[] {
  const view = currentControlPlane(community).group;
  return events
    .filter((e) => e.kind === KIND_WRAP && e.pubkey === view.pk)
    .map((w) => openWrap(w, view));
}

/** A grimoire-opened rumor as the library reads one (as `roles-v2.ts` maps it). */
function toDecoded(o: OpenedWireEvent): DecodedEvent {
  return {
    rumor: {
      id: o.rumorId,
      pubkey: o.author,
      created_at: o.createdAt,
      kind: o.kind,
      tags: o.tags,
      content: o.content,
    },
    author: o.author,
    wrapId: o.wrapId,
    wrapAuthor: o.streamPk,
    sealKind: o.sealKind,
    ms: o.ms,
    seal: o.seal,
  };
}

function libMaterial(c: Community): LibJoinMaterial {
  return {
    community_id: c.idHex,
    owner: c.owner,
    owner_salt: bytesToHex(c.ownerSalt),
    community_root: bytesToHex(c.root),
    root_epoch: Number(c.rootEpoch),
    ...(c.controlPk ? { control_pk: c.controlPk } : {}),
    channels: c.privateChannels.map((ch) => ({
      id: bytesToHex(ch.id),
      key: bytesToHex(ch.key),
      epoch: Number(ch.epoch),
      name: ch.name,
    })),
    relays: c.relays,
    name: c.name,
  };
}

/** The neutral projection both folds are compared on. */
interface Projection {
  metadata: { name?: string; description?: string };
  roles: Array<{
    id: string;
    name: string;
    permissions: string;
    color: number;
    holders: string[];
  }>;
  banlist: string[];
  channels: Array<{
    id: string;
    name: string;
    private: boolean;
    topic?: string;
    view?: string;
  }>;
  inviteLinks: string[];
}

const byId = <T extends { id: string }>(xs: T[]) =>
  [...xs].sort((a, b) => (a.id < b.id ? -1 : 1));

function projectGrimoire(f: FoldedControl): Projection {
  return {
    metadata: {
      name: f.metadata?.name,
      description: f.metadata?.description,
    },
    roles: byId(
      f.roster.roles.map((r) => ({
        id: r.roleId,
        name: r.name,
        permissions: r.permissions.toString(),
        color: r.color,
        holders: f.roster.grants
          .filter((g) => g.roleIds.includes(r.roleId))
          .map((g) => g.member)
          .sort(),
      })),
    ),
    banlist: [...f.banned].sort(),
    channels: byId(
      [...f.channels.values()]
        .filter((c) => !c.deleted)
        .map((c) => {
          const m = c.metadata as { topic?: string; view?: string };
          return {
            id: c.channelIdHex,
            name: c.name,
            private: c.isPrivate,
            ...(m.topic !== undefined ? { topic: m.topic } : {}),
            ...(m.view !== undefined ? { view: m.view } : {}),
          };
        }),
    ),
    inviteLinks: [...f.inviteLinks.values()].flat().sort(),
  };
}

function projectLibrary(s: CommunityState): Projection {
  return {
    metadata: {
      name: s.metadata?.name,
      description: s.metadata?.description,
    },
    roles: byId(
      s.roles
        .filter((r) => !r.deleted)
        .map((r) => ({
          id: r.role_id.toLowerCase(),
          name: r.name,
          permissions: BigInt(r.permissions).toString(),
          color: r.color,
          holders: [...s.grants]
            .filter(([, ids]) =>
              ids.map((i) => i.toLowerCase()).includes(r.role_id.toLowerCase()),
            )
            .map(([member]) => member)
            .filter((m) => !s.banlist.has(m))
            .sort(),
        })),
    ),
    banlist: [...s.banlist].sort(),
    channels: byId(
      s.channels.map((c) => ({
        id: c.channel_id.toLowerCase(),
        name: c.name,
        private: c.private === true,
        ...(c.topic !== undefined ? { topic: c.topic } : {}),
        ...((c as { view?: string }).view !== undefined
          ? { view: (c as { view?: string }).view }
          : {}),
      })),
    ),
    inviteLinks: [...s.inviteLinks].map((l) => l.toLowerCase()).sort(),
  };
}

beforeEach(() => {
  _resetControlMemosForTests();
});

describe("grimoire foldControlState vs @applesauce/concord foldControl (pinned 0.4.0), CLI 0.4.0 editions", () => {
  it.each(["alice", "bob"] as const)(
    "as %s: identical roles, holders, banlist, channels, metadata, invite links",
    async (who) => {
      const c = communityOf(who);
      const opened = openedControl(c);
      expect(opened).toHaveLength(15);

      const editions = openControlEditions(opened);
      await prepareControlFold(editions, c.id);
      const g = foldControlState(
        editions,
        c.id,
        c.owner,
        undefined,
        new Set(opened.map((o) => o.rumorId)),
        false,
        c,
      );
      const lib = foldControl(
        opened.map(toDecoded),
        libMaterial(c),
        undefined,
        {
          nowMs: NOW_MS,
        },
      );

      const gp = projectGrimoire(g);
      const lp = projectLibrary(lib);
      expect(gp).toEqual(lp);

      // And both say what the CLI session did.
      const bob = getPublicKey(hexToBytes(fixture.secretKeys.bob));
      const carol = getPublicKey(hexToBytes(fixture.secretKeys.carol));
      expect(gp.roles.map((r) => [r.name, r.permissions, r.holders])).toEqual([
        ["Moderator", "2073", [bob]],
      ]);
      expect(gp.banlist).toEqual([carol]);
      expect(gp.channels.map((ch) => ch.name).sort()).toEqual([
        "announcements",
        "forum",
        "general",
        "secret",
      ]);
      // Neither fold moved the Community onto Roles v2.
      expect(g.rolesV2).toBeUndefined();
      expect(lib.everyone).toBeUndefined();
    },
  );

  it("the library also reads the role as legacy vsk 1 (position, no rank)", () => {
    const c = communityOf("alice");
    const lib = foldControl(
      openedControl(c).map(toDecoded),
      libMaterial(c),
      undefined,
      { nowMs: NOW_MS },
    );
    expect(lib.roles).toHaveLength(1);
    expect(lib.roles[0]).toMatchObject({ name: "Moderator", position: 1 });
    expect("rank" in lib.roles[0] && lib.roles[0].rank).toBeFalsy();
  });
});

// ── CORD-03 §2 sidebar order: grimoire's comparator vs the library's ────────
//
// `channels.ts` sits in the eager graph and cannot import the library, so it
// keeps its own copy of the sort and of the rank-key test. These pin the two
// to the same answers over inputs chosen to split a locale-aware or
// code-unit comparison from a byte-wise one.

describe("CORD-03 §2 sort: compareSidebarOrder and isRankKey agree with the library", () => {
  const positions = [undefined, "a", "B", "aa", "Z", "0z", "a1", "zz"];
  const names = ["apple", "Ärger", "Zebra", "zebra", "", "😀", "ｆ", "a"];
  const ids = ["0".repeat(63) + "1", "f".repeat(64), "A".repeat(64)];
  const entries = positions.flatMap((position, i) =>
    names.map((name, j) => ({
      id: ids[(i + j) % ids.length],
      name,
      ...(position !== undefined ? { position } : {}),
    })),
  );

  it("orders every pair the same way", () => {
    for (const a of entries) {
      for (const b of entries) {
        expect(Math.sign(localCompareSidebarOrder(a, b))).toBe(
          Math.sign(libCompareSidebarOrder(a, b)),
        );
      }
    }
  });

  it("accepts exactly the library's rank keys", () => {
    for (const value of [
      ...positions,
      "",
      "a0",
      "a-b",
      "1".repeat(32),
      "1".repeat(33),
      "é",
      3,
      null,
    ]) {
      expect(rankKeyOf(value) !== undefined).toBe(isRankKey(value));
    }
  });
});

// ── CORD-06 rotations: grimoire's reader over the library's codec ───────────
//
// Grimoire reads 3303 through the library (`rekey.ts`). Where the two agree
// there is nothing to pin. These are the places they DON'T, each a rule of
// CORD-06 at `7e4eb23` the library (0.4.0) departs from and grimoire guards.
// A case that starts failing here means the library moved: drop the guard.

describe("CORD-06 rotations: where grimoire's reader departs from @applesauce/concord 0.4.0", () => {
  const rotator = "aa".repeat(32);
  const commit = "cc".repeat(32);
  let serial = 0;

  function chunk(over: {
    chunk?: [number, number];
    newEpoch?: string;
    prevEpoch?: string;
    blobs?: Array<{ locator: string; wrapped: string }>;
    vac?: string[];
    tags?: string[][];
  }): OpenedEvent {
    const [i, n] = over.chunk ?? [1, 1];
    return {
      rumorId: (serial++).toString(16).padStart(64, "0"),
      author: rotator,
      kind: KIND_REKEY,
      content: JSON.stringify(over.blobs ?? []),
      tags: [
        ["scope", "0".repeat(64)],
        ["newepoch", over.newEpoch ?? "2"],
        ["prevepoch", over.prevEpoch ?? "1"],
        ["prevcommit", commit],
        ["chunk", String(i), String(n)],
        ...(over.vac ? [over.vac] : []),
        ...(over.tags ?? []),
      ],
      ms: 1000,
      createdAt: 1,
      sealKind: KIND_SEAL_ENCRYPTED,
    };
  }

  /** The same rumor in the library's decoded shape. */
  const decoded = (o: OpenedEvent): DecodedEvent =>
    ({
      rumor: {
        id: o.rumorId,
        pubkey: o.author,
        kind: o.kind,
        content: o.content,
        tags: o.tags,
        created_at: o.createdAt,
      },
      author: o.author,
      wrapId: o.rumorId,
      sealKind: KIND_SEAL_ENCRYPTED,
      ms: o.ms,
    }) as DecodedEvent;

  const libParsed = (o: OpenedEvent) => {
    const result = parseRekeyResult(decoded(o));
    if (result.kind !== "parsed") throw new Error(result.reason);
    return result.value;
  };

  it("agrees on a plain two-chunk rotation", () => {
    const events = [chunk({ chunk: [1, 2] }), chunk({ chunk: [2, 2] })];
    const [ours] = groupRotations(events.map(parseRekey));
    const [theirs] = libGroupRotations(events.map(libParsed));
    expect(ours.complete).toBe(true);
    expect(theirs.complete).toBe(true);
    expect(ours.chunkCount).toBe(theirs.chunkCount);
    expect(ours.candidateId).toBe(theirs.candidateId);
  });

  it("§2 extension: complete at the largest n; the library never completes it", () => {
    const events = [
      chunk({ chunk: [1, 2] }),
      chunk({ chunk: [2, 2] }),
      chunk({ chunk: [3, 3] }),
    ];
    expect(groupRotations(events.map(parseRekey))[0].complete).toBe(true);
    const [theirs] = libGroupRotations(events.map(libParsed));
    expect(theirs.complete).toBe(false);
    expect(theirs.inconsistencies).toContain("chunk-count");
  });

  it("§2 union: two chunks claiming one index keep both blob lists; the library keeps one", () => {
    const a = { locator: "aa".repeat(32), wrapped: "first" };
    const b = { locator: "bb".repeat(32), wrapped: "second" };
    const events = [chunk({ blobs: [a] }), chunk({ blobs: [b] })];
    const [ours] = groupRotations(events.map(parseRekey));
    expect(findBlobs(ours, a.locator)).toHaveLength(1);
    expect(findBlobs(ours, b.locator)).toHaveLength(1);
    const [theirs] = libGroupRotations(events.map(libParsed));
    expect([...theirs.chunks.values()].flatMap((c) => c.blobs)).toHaveLength(1);
  });

  it("§2 newepoch MUST be prevepoch + 1: refused here; the library parses it", () => {
    const leap = chunk({ newEpoch: "5", prevEpoch: "1" });
    expect(() => parseRekey(leap)).toThrow(/prevepoch/);
    expect(parseRekeyResult(decoded(leap)).kind).toBe("parsed");
  });

  it('canonical decimal: "02" refused here; the library reads it as 2', () => {
    const padded = chunk({ newEpoch: "02" });
    expect(() => parseRekey(padded)).toThrow(/canonical/);
    expect(parseRekeyResult(decoded(padded)).kind).toBe("parsed");
  });

  it("§1 delivery: both refuse it as a rotation", () => {
    const delivery = chunk({ tags: [["delivery", "access"]] });
    expect(() => parseRekey(delivery)).toThrow();
    expect(parseRekeyResult(decoded(delivery)).kind).toBe("malformed");
  });

  it("§1 a base blob wider than 136 reads by its frozen prefix; the library refuses the width", () => {
    const communityId = hexToBytes("11".repeat(32));
    const newRoot = hexToBytes("22".repeat(32));
    const controlRoot = hexToBytes("33".repeat(32));
    const controlPk = controlSignerGroupKey(controlRoot, communityId, 2n).pk;
    const staff = encodeBaseWrappedKey(
      2n,
      newRoot,
      hexToBytes(controlPk),
      controlRoot,
    );
    // Both read the three known widths alike.
    expect(decodeWrappedBaseKey(staff, communityId, 2n).controlPk).toBe(
      bytesToHex(libDecodeBaseWrappedKey(staff, 2n, communityId).control_pk!),
    );
    const wider = new Uint8Array(168);
    wider.set(staff, 0);
    const read = decodeWrappedBaseKey(wider, communityId, 2n);
    expect(bytesToHex(read.newRoot)).toBe(bytesToHex(newRoot));
    expect(read.controlPk).toBe(controlPk);
    expect(bytesToHex(read.controlRoot!)).toBe(bytesToHex(controlRoot));
    expect(() => libDecodeBaseWrappedKey(wider, 2n, communityId)).toThrow(
      /width/,
    );
  });
});
