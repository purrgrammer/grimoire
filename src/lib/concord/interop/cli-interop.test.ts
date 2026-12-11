/**
 * Interop: what grimoire's OWN Concord readers make of a Community created
 * entirely by the reference implementation, `@applesauce/concord-cli` 0.4.0
 * (library `@applesauce/concord` 0.4.0).
 *
 * The fixture (`cli-0.4.0.fixture.json`) is a verbatim dump of a local khatru
 * relay after one CLI session: alice created "Interop Lab" with channels
 * general / announcements / secret (private) / forum, minted a Moderator role
 * for bob, set a nickname, posted, pinned, bob reacted, alice minted an invite
 * link, carol joined through it and posted, and alice banned carol with
 * `--refound` (a Severing Refounding, epoch 0 → 1).
 *
 * The secret keys in the fixture are THROWAWAY keys generated for that one run
 * against a relay on 127.0.0.1 — never used anywhere public. Committing them
 * is what lets this test open every wrap with no network.
 *
 * Everything below goes through grimoire's pure readers only (no services, no
 * Dexie, no relay). Where grimoire reads the CLI's output differently, the
 * case is an `it.fails(...)` that asserts what the CLI meant, and the
 * {@link DIVERGENCES} table says which side the spec text
 * (concord-protocol spec `7e4eb23`, CORD-01..08) agrees with. A case that only
 * shows the data is present uses keys grimoire's reader would NOT hand out,
 * and says so — that is the harness proving the bytes, not grimoire reading
 * them.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { getPublicKey, nip44 } from "nostr-tools";
import type { NostrEvent } from "nostr-tools/pure";

import fixture from "./cli-0.4.0.fixture.json";
import { channelsView } from "@/lib/concord/channels";
import {
  _resetChatDecodeForTests,
  chatModerationOf,
  foldTimeline,
  openChatBatch,
  type OpenedChat,
} from "@/lib/concord/chat";
import {
  canonical32,
  liveEntries,
  parseCommunityList,
  rehydrateCommunity,
  type CommunityList,
} from "@/lib/concord/community-list";
import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
  type FoldedControl,
} from "@/lib/concord/control";
import {
  currentControlPlane,
  heldControlPlanes,
} from "@/lib/concord/control-address";
import {
  baseRekeyGroupKey,
  bytesToHex,
  channelGroupKey,
  channelRekeyGroupKey,
  controlGroupKey,
  hexToBytes,
  type StreamKeyView,
} from "@/lib/concord/derive";
import {
  coalesceGuestbook,
  guestbookGroups,
  snapshotAuthorities,
} from "@/lib/concord/guestbook";
import {
  bundleNaddr,
  InviteError,
  parseBundleEvent,
  parseInviteLink,
} from "@/lib/concord/invite";
import {
  KIND_COMMUNITY_LIST,
  KIND_CONTROL,
  KIND_INVITE_BUNDLE,
  KIND_JOIN_LEAVE,
  KIND_MESSAGE,
  KIND_NICKNAME,
  KIND_REACTION,
  KIND_REKEY,
  KIND_SNAPSHOT,
  KIND_WRAP,
} from "@/lib/concord/kinds";
import {
  openSealedPinList,
  parsePinListContent,
  verifyPinEntries,
} from "@/lib/concord/pins";
import {
  base64ToBytes,
  checkContinuity,
  decodeWrappedBaseKey,
  decodeWrappedKey,
  findBlob,
  groupRotations,
  myLocator,
  parseRekey,
  ROOT_SCOPE_HEX,
} from "@/lib/concord/rekey";
import { entitledBundle } from "@/lib/concord/bundle-grants";
import type { InviteBundle } from "@/lib/concord/invite";
import { hasPermission, isStaff, Permissions } from "@/lib/concord/roles";
import { nicknamesOf } from "@/lib/concord/roles-v2";
import { openWrap, type OpenedWireEvent } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";

// ── The fixture ──────────────────────────────────────────────────────────────

const events = fixture.events as NostrEvent[];
const wraps = events.filter((e) => e.kind === KIND_WRAP);
type Who = "alice" | "bob" | "carol";
const SK: Record<Who, Uint8Array> = {
  alice: hexToBytes(fixture.secretKeys.alice),
  bob: hexToBytes(fixture.secretKeys.bob),
  carol: hexToBytes(fixture.secretKeys.carol),
};
const PK: Record<Who, string> = {
  alice: getPublicKey(SK.alice),
  bob: getPublicKey(SK.bob),
  carol: getPublicKey(SK.carol),
};
const CID = fixture.communityId;

/**
 * One clock for every fold, so the test is a pure function of the fixture: an
 * hour past the newest event, whenever CI happens to run it.
 */
const NOW_SECS = Math.max(...events.map((e) => e.created_at)) + 3600;
const NOW_MS = NOW_SECS * 1000;

/** The member's own kind-33302 List, NIP-44 self-decrypted (CORD-02 §8). */
function listOf(who: Who): CommunityList {
  const ev = events.find(
    (e) => e.kind === KIND_COMMUNITY_LIST && e.pubkey === PK[who],
  )!;
  const ck = nip44.getConversationKey(SK[who], PK[who]);
  return parseCommunityList(nip44.decrypt(ev.content, ck));
}

function communityOf(who: Who): Community {
  const entry = liveEntries(listOf(who)).find((e) => e.community_id === CID);
  if (!entry) throw new Error(`${who} holds no live entry`);
  const c = rehydrateCommunity(entry);
  if (!c) throw new Error(`${who}'s entry did not rehydrate`);
  return c;
}

/** Open every fixture wrap addressed at one of `views`, silently skipping the rest. */
function openAt(views: StreamKeyView[]): OpenedWireEvent[] {
  const byPk = new Map(views.map((v) => [v.pk, v]));
  const out: OpenedWireEvent[] = [];
  for (const w of wraps) {
    const view = byPk.get(w.pubkey);
    if (!view) continue;
    out.push(openWrap(w, view));
  }
  return out;
}

/** The Control Plane as grimoire's sweep reads it: the current epoch only. */
async function foldAs(who: Who): Promise<{
  community: Community;
  folded: FoldedControl;
  opened: OpenedWireEvent[];
}> {
  const community = communityOf(who);
  const opened = openAt([currentControlPlane(community).group]);
  const editions = openControlEditions(opened);
  await prepareControlFold(editions, community.id);
  // A Refounded community folds its current-epoch compaction snapshot
  // (`concord-state.ts` → `foldStoredControl`): every edition read here IS
  // that snapshot.
  const folded = foldControlState(
    editions,
    community.id,
    community.owner,
    undefined,
    new Set(opened.map((o) => o.rumorId)),
    false,
    community,
  );
  return { community, folded, opened };
}

function channelIdByName(folded: FoldedControl, name: string): string {
  const hit = [...folded.channels.values()].find((c) => c.name === name);
  if (!hit) throw new Error(`no channel ${name}`);
  return hit.channelIdHex;
}

/** The epoch-0 root as the member's List anchors it (`seed`). */
function rootAt(c: Community, epoch: bigint): Uint8Array {
  const r = c.heldRoots.find((h) => h.epoch === epoch);
  if (!r) throw new Error(`no held root at epoch ${epoch}`);
  return r.key;
}

beforeEach(() => {
  _resetControlMemosForTests();
  _resetChatDecodeForTests();
});

// ── Divergences ──────────────────────────────────────────────────────────────

/**
 * Where grimoire reads the CLI's output differently. `spec` names which side
 * the spec text (CORD-0x at `7e4eb23`) agrees with; `test` names the case
 * below that pins it. "harness" rows are limits of this fixture, not of
 * grimoire.
 */
export const DIVERGENCES = [
  {
    id: "seed-channels",
    what:
      "rehydrateCommunity ignores `seed.channels`. The CLI keeps the earliest " +
      "Private Channel key (secret@1) only in `seed`, with no `priors` in " +
      "`current`, so grimoire holds secret@2 alone: alice cannot read " +
      "'private hello' (posted at channel epoch 1) nor open secret's Pin " +
      "List, which is sealed at epoch 1.",
    spec:
      "CORD-02 §8: seed 'holds the earliest epoch you ever held, the anchor " +
      "for full-history backfill', and intermediate keys 'do not belong in " +
      "the List' — a member walks forward from seed. The CLI matches the " +
      "spec; grimoire relied on armada's `priors` extension instead.",
    test: "secret history at channel epoch 1",
    resolved:
      "plan item 4: rehydrateCommunity adds the seed's earlier Private " +
      "Channel keys as priors, through the same channel cuts as current.",
  },
  {
    id: "seed-control-pk",
    what:
      "rehydrateCommunity anchors `seed.community_root` as a held root but " +
      "drops `seed.control_pk`, so heldControlPlanes() addresses the epoch-0 " +
      "Control Plane at the LEGACY member-derived address. The CLI's 14 " +
      "epoch-0 editions sit at the split address and are never read. Low " +
      "impact today: the sweep reads only the current epoch, and the " +
      "Refounding compacted every head into epoch 1.",
    spec:
      "CORD-02 §2/§8: join material (seed included) carries `control_pk`, " +
      "the per-epoch Control address members are handed. CLI matches the " +
      "spec; grimoire's held_roots[].control_pk is an armada extension the " +
      "CLI does not write.",
    test: "epoch-0 Control Plane address",
    resolved:
      "plan item 4: rehydrateCommunity carries seed.control_pk (and " +
      "refounder) onto the seed's held root.",
  },
  {
    id: "legacy-roster",
    what:
      "Not a read divergence: the CLI 0.4.0 mints its Moderator as a legacy " +
      "vsk-1 Role (numeric `position`) and never publishes `@everyone`, so " +
      "the Community is NOT on Roles v2 and grimoire folds it with its own " +
      "legacy fold, not the library's. `mentionable` (a v2 field) is dropped " +
      "by grimoire's legacy Role shape.",
    spec:
      "CORD-04 §2 describes vsk 1 as the Roster of 'Communities created " +
      "before this revision'; nothing forbids a new one starting there. " +
      "grimoire reads it per spec; the CLI lags the spec's v2 Roster for " +
      "creation. `mentionable` is defined only on vsk-13 Roles.",
    test: "Control fold",
  },
  {
    id: "harness-revoked-bundle",
    what:
      "HARNESS: the dump was taken after the Severing Refounding revoked the " +
      "only invite link, so the 33301 at the link's coordinate is the vsk-9 " +
      "tombstone (empty content). The bundle body cannot be opened from " +
      "this fixture by anyone; grimoire's refusal is correct.",
    spec: "CORD-05 §2 (revocation tombstone). Both sides agree.",
    test: "invite bundle",
  },
] as const;

// ── CORD-02 §8: the Community List ───────────────────────────────────────────

describe("Community List (CORD-02 §8) written by the CLI", () => {
  it("decodes the base64url-spelled 32-byte fields to the fixture's community id", () => {
    const list = listOf("alice");
    expect(list.entries).toHaveLength(1);
    // The CLI writes §8's unpadded base64url, not hex; grimoire normalizes.
    expect(list.entries[0].community_id).toBe(CID);
    expect(canonical32("o4kAq1bYG7vtLI6ZwO1ocjtqP9BT9RyuLc4rHMgZRKQ")).toBe(
      CID,
    );
    // Unknown fields ride through untouched.
    expect(list.frags).toBe(1);
    expect(list.entries[0].current.last_sever_epoch).toBe(1);
  });

  it("rehydrates alice (owner) at epoch 1 with her write secret and secret@2", () => {
    const c = communityOf("alice");
    expect(c.idHex).toBe(CID);
    expect(c.owner).toBe(PK.alice);
    expect(c.name).toBe(fixture.expected.name);
    expect(c.rootEpoch).toBe(BigInt(fixture.expected.epoch));
    expect(c.relays).toEqual(["ws://127.0.0.1:7777/"]);
    // control_root rides only when it derives to the held control_pk.
    expect(c.controlPk).toMatch(/^[0-9a-f]{64}$/);
    expect(c.controlRoot).toBeDefined();
    // The seed's root is anchored as a held epoch-0 root, with its own
    // Control address (CORD-02 §2/§8).
    expect(c.heldRoots.map((r) => r.epoch)).toEqual([1n, 0n]);
    expect(c.heldRoots[1].controlPk).toBe(
      listOf("alice").entries[0].seed!.control_pk,
    );
    // secret@2 is held; the seed's secret@1 rides as its prior (CORD-02 §8).
    expect(
      c.privateChannels.map((p) => [
        p.name,
        p.epoch,
        (p.priors ?? []).map((q) => q.epoch),
      ]),
    ).toEqual([["secret", 2n, [1n]]]);
  });

  it("rehydrates bob (Moderator, staff) at epoch 1 with no private channel", () => {
    const c = communityOf("bob");
    const alice = communityOf("alice");
    expect(c.owner).toBe(PK.alice);
    expect(c.rootEpoch).toBe(1n);
    expect(bytesToHex(c.root)).toBe(bytesToHex(alice.root));
    expect(c.controlPk).toBe(alice.controlPk);
    // MANAGE_ROLES makes bob staff, so the CLI hands him control_root too.
    expect(c.controlRoot && bytesToHex(c.controlRoot)).toBe(
      alice.controlRoot && bytesToHex(alice.controlRoot),
    );
    expect(c.heldRoots.map((r) => r.epoch)).toEqual([1n, 0n]);
    expect(c.privateChannels).toEqual([]);
  });

  it("reads carol's List as a tombstone only: no live membership", () => {
    const list = listOf("carol");
    expect(list.entries).toEqual([]);
    expect(list.tombstones.map((t) => t.community_id)).toEqual([CID]);
    expect(liveEntries(list)).toEqual([]);
  });
});

// ── CORD-05: the invite ──────────────────────────────────────────────────────

describe("Invite link (CORD-05 §2/§3) minted by the CLI", () => {
  const bundleEvent = events.find((e) => e.kind === KIND_INVITE_BUNDLE)!;

  it("parses the link: coordinate, v4 fragment, full-URL bootstrap relay, token", () => {
    const link = parseInviteLink(fixture.inviteUrl);
    expect(link).toBeDefined();
    expect(link!.linkSigner).toBe(bundleEvent.pubkey);
    expect(bundleNaddr(link!.linkSigner)).toBe(link!.naddr);
    expect(link!.bootstrapRelays).toEqual(["ws://127.0.0.1:7777/"]);
    expect(bytesToHex(link!.token)).toBe("be76c2785535f075ee3b0dee70e0180c");
  });

  it("refuses the bundle at the coordinate as revoked (harness: dumped after the sever)", () => {
    const link = parseInviteLink(fixture.inviteUrl)!;
    let err: unknown;
    try {
      parseBundleEvent(bundleEvent, link.linkSigner, link.token);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(InviteError);
    expect((err as InviteError).code).toBe("revoked");
  });
});

// ── CORD-04: the Control fold ────────────────────────────────────────────────

describe("Control fold (CORD-04) of the CLI's Control Plane", () => {
  it.each(["alice", "bob"] as const)(
    "as %s: every current-epoch wrap opens, write-restricted signatures verify",
    async (who) => {
      const { opened, folded } = await foldAs(who);
      expect(opened).toHaveLength(15);
      expect(opened.every((o) => o.kind === KIND_CONTROL)).toBe(true);
      expect(opened.every((o) => o.author === PK.alice)).toBe(true);
      expect(folded.incomplete).toEqual([]);
    },
  );

  it.each(["alice", "bob"] as const)(
    "as %s: legacy Roster — Moderator (KICK|BAN|MANAGE_ROLES|PIN_MESSAGES, #ff8800) held by bob",
    async (who) => {
      const { folded } = await foldAs(who);
      // Not Roles v2: no `@everyone` was ever published (see DIVERGENCES).
      expect(folded.rolesV2).toBeUndefined();
      expect(folded.roster.everyone).toBeUndefined();
      expect(folded.roster.roles).toHaveLength(1);
      const [mod] = folded.roster.roles;
      expect(mod.name).toBe("Moderator");
      expect(mod.position).toBe(1);
      expect(mod.color).toBe(0xff8800);
      expect(mod.permissions).toBe(
        Permissions.KICK |
          Permissions.BAN |
          Permissions.MANAGE_ROLES |
          Permissions.PIN_MESSAGES,
      );
      expect(folded.roster.grants).toEqual([
        expect.objectContaining({ member: PK.bob, roleIds: [mod.roleId] }),
      ]);
      expect(hasPermission(folded.roster, PK.bob, Permissions.BAN)).toBe(true);
      expect(
        hasPermission(folded.roster, PK.bob, Permissions.MANAGE_MESSAGES),
      ).toBe(false);
      expect(isStaff(folded.roster, PK.bob, PK.alice)).toBe(true);
    },
  );

  it.each(["alice", "bob"] as const)(
    "as %s: Banlist names carol",
    async (who) => {
      const { folded } = await foldAs(who);
      expect([...folded.banned]).toEqual([PK.carol]);
      expect(folded.bannedAt.has(PK.carol)).toBe(true);
    },
  );

  it.each(["alice", "bob"] as const)(
    "as %s: metadata and channels (names, private, topics, forum view)",
    async (who) => {
      const { folded } = await foldAs(who);
      expect(folded.metadata).toMatchObject({
        name: fixture.expected.name,
        description: fixture.expected.description,
      });
      const byName = Object.fromEntries(
        [...folded.channels.values()].map((c) => [
          c.name,
          { private: c.isPrivate, deleted: c.deleted, meta: c.metadata },
        ]),
      );
      expect(Object.keys(byName).sort()).toEqual([
        "announcements",
        "forum",
        "general",
        "secret",
      ]);
      expect(byName.general).toMatchObject({ private: false, deleted: false });
      expect(byName.announcements.meta.topic).toBe("public topic");
      expect(byName.secret).toMatchObject({ private: true, deleted: false });
      // The CLI publishes secret's definition UNSEALED (plaintext topic) — a
      // reader without its key still learns its name and topic.
      expect(byName.secret.meta.topic).toBe("private room");
      expect((byName.forum.meta as { view?: string }).view).toBe("forum");
    },
  );

  it("the Severing Refounding left no live invite link in the Registry", async () => {
    const { folded } = await foldAs("alice");
    expect([...folded.inviteLinks.values()].flat()).toEqual([]);
  });

  it("epoch-0 Control Plane address — grimoire addresses it from seed.control_pk (CORD-02 §2/§8; was DIVERGENCE seed-control-pk)", () => {
    const c = communityOf("bob");
    const seed = listOf("bob").entries[0].seed!;
    const epoch0 = heldControlPlanes(c).find((v) => v.epoch === 0n)!;
    expect(epoch0.group.pk).toBe(seed.control_pk);
  });

  it("harness: the epoch-0 Control wraps do open at seed.control_pk under the root-0 read key", () => {
    const c = communityOf("bob");
    const seed = listOf("bob").entries[0].seed!;
    const read = controlGroupKey(rootAt(c, 0n), c.id, 0n);
    const opened = openAt([
      { pk: seed.control_pk!, convKey: read.convKey, restricted: true },
    ]);
    // 14 editions at epoch 0; the epoch-1 plane holds the compacted heads
    // plus the edits made after the Refounding (15).
    expect(opened).toHaveLength(14);
    expect(opened.every((o) => o.kind === KIND_CONTROL)).toBe(true);
  });
});

// ── CORD-02 §5 / CORD-04 §10: Guestbook and nicknames ───────────────────────

describe("Guestbook (CORD-02 §5) and nicknames (CORD-04 §10)", () => {
  it.each(["alice", "bob"] as const)(
    "as %s: joins, the Refounding snapshot, carol dropped as banned",
    async (who) => {
      const { community, folded } = await foldAs(who);
      const guestbook = openAt(guestbookGroups(community));
      const kinds = guestbook.map((g) => g.kind).sort();
      expect(kinds).toEqual(
        [
          KIND_JOIN_LEAVE,
          KIND_JOIN_LEAVE,
          KIND_JOIN_LEAVE,
          KIND_SNAPSHOT,
          KIND_NICKNAME,
        ].sort(),
      );
      const authorities = snapshotAuthorities(community, guestbook, {
        nowMs: NOW_MS,
        mayRotateBase: (pk) => pk === folded.ownerHex,
      });
      expect([...authorities]).toEqual([PK.alice]);
      const members = coalesceGuestbook(guestbook, {
        nowMs: NOW_MS,
        canKick: () => false,
        snapshotAuthorities: authorities,
        banned: folded.banned,
      });
      expect(
        [...members.values()]
          .filter((m) => m.state === "join")
          .map((m) => m.pubkey)
          .sort(),
      ).toEqual([PK.alice, PK.bob].sort());
      expect(members.has(PK.carol)).toBe(false);
      // bob's Join carries the CLI's invite attribution (creator, empty label).
      const bobJoin = guestbook.find(
        (g) => g.kind === KIND_JOIN_LEAVE && g.author === PK.bob,
      )!;
      expect(bobJoin.tags).toContainEqual(["invite", PK.alice, ""]);
    },
  );

  it.each(["alice", "bob"] as const)(
    "as %s: alice's self-set nickname reads as Alice-CLI",
    async (who) => {
      const { community, folded } = await foldAs(who);
      const guestbook = openAt(guestbookGroups(community));
      const names = nicknamesOf(folded, guestbook, new Map(), NOW_MS);
      expect(Object.fromEntries(names)).toEqual({
        [PK.alice]: fixture.expected.nicknames.alice,
      });
    },
  );
});

// ── CORD-03: channels, chat, pins, reactions ────────────────────────────────

async function generalTimeline(who: Who) {
  const { community, folded } = await foldAs(who);
  const general = channelsView(community, folded).find(
    (c) => c.name === "general",
  )!;
  const opened = await openChatBatch(wraps, general);
  const timeline = foldTimeline(
    opened,
    chatModerationOf(folded, community.id, general.idHex, undefined, NOW_SECS),
    NOW_SECS,
  );
  return { community, folded, general, opened, timeline };
}

describe("Channels and chat (CORD-03) as written by the CLI", () => {
  it("channelsView: alice sees all four (secret via her key), bob only the public three", async () => {
    const a = await foldAs("alice");
    const b = await foldAs("bob");
    const names = (c: Community, f: FoldedControl) =>
      channelsView(c, f).map((ch) => [ch.name, ch.isPrivate] as const);
    expect(new Map(names(a.community, a.folded))).toEqual(
      new Map([
        ["general", false],
        ["announcements", false],
        ["forum", false],
        ["secret", true],
      ]),
    );
    expect(new Map(names(b.community, b.folded))).toEqual(
      new Map([
        ["general", false],
        ["announcements", false],
        ["forum", false],
      ]),
    );
  });

  it.each(["alice", "bob"] as const)(
    "as %s: general reads across both root epochs, carol's post dropped by the Banlist",
    async (who) => {
      const { opened, timeline } = await generalTimeline(who);
      // Four kind-9 posts + one reaction open (two epochs: 0 and 1).
      expect(opened.filter((o) => o.kind === KIND_MESSAGE)).toHaveLength(4);
      expect(new Set(opened.map((o) => o.epoch))).toEqual(new Set([0n, 1n]));
      expect(timeline.messages.map((m) => m.content)).toEqual([
        "hello from concord-cli",
        "bob here, joined via CLI invite",
        "post-rekey message from alice",
      ]);
      expect(timeline.messages.some((m) => m.author === PK.carol)).toBe(false);
      expect(
        opened.some(
          (o) =>
            o.author === PK.carol && o.content === "carol message before ban",
        ),
      ).toBe(true);
    },
  );

  it("bob's 🔥 reaction (posted at epoch 1) tallies on alice's epoch-0 message", async () => {
    const { opened, timeline } = await generalTimeline("alice");
    const hello = timeline.messages.find(
      (m) => m.content === "hello from concord-cli",
    )!;
    const reaction = opened.find((o) => o.kind === KIND_REACTION)!;
    expect(reaction.author).toBe(PK.bob);
    expect(reaction.epoch).toBe(1n);
    const tally = timeline.reactions.get(hello.rumorId);
    expect([...(tally?.get("🔥")?.reactors.keys() ?? [])]).toEqual([PK.bob]);
  });

  it("general's Pin List (public form) verifies to alice's hello message", async () => {
    const { folded, timeline } = await generalTimeline("bob");
    const generalId = channelIdByName(folded, "general");
    const content = parsePinListContent(folded.pins.get(generalId)!);
    expect(content.form).toBe("public");
    const pins = verifyPinEntries(
      (content as { entries: unknown[] }).entries,
      generalId,
    );
    const hello = timeline.messages.find(
      (m) => m.content === "hello from concord-cli",
    )!;
    expect(pins.map((p) => [p.rumorId, p.authorHex, p.content])).toEqual([
      [hello.rumorId, PK.alice, "hello from concord-cli"],
    ]);
  });

  it("secret: grimoire's view holds channel epochs 2 and, from the seed, 1", async () => {
    const { community, folded } = await foldAs("alice");
    const secret = channelsView(community, folded).find(
      (c) => c.name === "secret",
    )!;
    expect(secret.streams.map((s) => s.epoch).sort()).toEqual([1n, 2n]);
  });

  it("secret history at channel epoch 1 — alice reads 'private hello' (CORD-02 §8; was DIVERGENCE seed-channels)", async () => {
    const { community, folded } = await foldAs("alice");
    const secret = channelsView(community, folded).find(
      (c) => c.name === "secret",
    )!;
    const opened = await openChatBatch(wraps, secret);
    // The fixture lists them as "<content> (<sender>)".
    expect(
      opened.map(
        (o) => `${o.content} (${o.author === PK.alice ? "alice" : o.author})`,
      ),
    ).toEqual(fixture.expected.messages_secret);
  });

  it("harness: with seed's secret@1 key the post and the sealed Pin List open", async () => {
    const { community, folded } = await foldAs("alice");
    const seedCh = listOf("alice").entries[0].seed!.channels[0];
    const secret = channelsView(community, folded).find(
      (c) => c.name === "secret",
    )!;
    const key1 = channelGroupKey(hexToBytes(seedCh.key), secret.id, 1n);
    const withSeed = {
      ...secret,
      streams: [...secret.streams, { epoch: 1n, group: key1 }],
    };
    const opened: OpenedChat[] = await openChatBatch(wraps, withSeed);
    expect(opened.map((o) => [o.author, o.content, o.epoch])).toEqual([
      [PK.alice, "private hello from concord-cli", 1n],
    ]);
    const pinList = parsePinListContent(folded.pins.get(secret.idHex)!);
    expect(pinList).toMatchObject({ form: "sealed", epoch: 1n });
    const sealed = (pinList as { sealed: string }).sealed;
    // Grimoire's held key (epoch 2) cannot open it; the seed key can.
    expect(openSealedPinList(sealed, secret.current.group.convKey)).toBe(
      undefined,
    );
    expect(openSealedPinList(sealed, key1.convKey)).toEqual([]);
  });
});

// ── CORD-06: the Refounding and the channel rotation ────────────────────────

/** The base rotation 0 → 1, opened at the prior root's rekey address. */
function baseRotation(root0: Uint8Array) {
  const id = hexToBytes(CID);
  const opened = openAt([baseRekeyGroupKey(root0, id, 1n)]);
  expect(opened.every((o) => o.kind === KIND_REKEY)).toBe(true);
  return groupRotations(opened.map(parseRekey));
}

describe("Invite bundle grants (CORD-03 §5 Path 1, CORD-05 §1) judged by the CLI's fold", () => {
  /** A bundle carrying alice's `secret` key and a public grant for `general`. */
  async function bundle(): Promise<InviteBundle> {
    const a = await foldAs("alice");
    const secret = a.community.privateChannels[0];
    return {
      community_id: CID,
      owner: a.community.owner,
      owner_salt: bytesToHex(a.community.ownerSalt),
      community_root: bytesToHex(a.community.root),
      root_epoch: Number(a.community.rootEpoch),
      name: "Interop Lab",
      relays: [],
      channels: [
        {
          id: bytesToHex(secret.id),
          key: bytesToHex(secret.key),
          epoch: Number(secret.epoch),
          name: "secret",
        },
        {
          id: channelIdByName(a.folded, "general"),
          key: bytesToHex(a.community.root),
          epoch: 0,
          name: "general",
        },
      ],
    };
  }
  const names = (b: InviteBundle) => (b.channels ?? []).map((c) => c.name);

  it("keeps alice's own delivery to herself, and never keeps a public grant as a private key", async () => {
    const { folded } = await foldAs("alice");
    const out = entitledBundle(await bundle(), folded, PK.alice, PK.alice);
    expect(names(out.bundle)).toEqual(["secret"]);
    expect(out.refused).toBe(0);
  });

  it("legacy Roster (the CLI's): bob may take secret from alice; key possession is the ACL", async () => {
    // The CLI's Community never published `@everyone`, so it folds on the
    // legacy Roster (CORD-04 §2), which resolves no per-Channel VIEW_CHANNEL.
    // Requiring the bit there would refuse every member, the CLI's own
    // deliveries included; grimoire judges only the ban and the Channel.
    const { folded } = await foldAs("bob");
    const out = entitledBundle(await bundle(), folded, PK.bob, PK.alice);
    expect(names(out.bundle)).toEqual(["secret"]);
    expect(out.refused).toBe(0);
  });

  it("refuses every key a banned sender hands over (carol, banned by the Refounding)", async () => {
    const { folded } = await foldAs("bob");
    const out = entitledBundle(await bundle(), folded, PK.bob, PK.carol);
    expect(names(out.bundle)).toEqual([]);
    expect(out.refused).toBe(1);
  });
});

describe("Refounding (CORD-06 §3) by `ban --refound`", () => {
  it("bob opens the 0→1 base rotation from his seed root: severing, complete, continuous", () => {
    const bob = communityOf("bob");
    const root0 = rootAt(bob, 0n);
    const sets = baseRotation(root0);
    expect(sets).toHaveLength(1);
    const [set] = sets;
    expect(set.rotator).toBe(PK.alice);
    expect(set.scopeIdHex).toBe(ROOT_SCOPE_HEX);
    expect(set.prevEpoch).toBe(0n);
    expect(set.newEpoch).toBe(1n);
    expect(set.sever).toBe(true);
    expect(set.complete).toBe(true);
    expect(checkContinuity(set, 0n, root0)).toEqual({ ok: true });
  });

  it("bob's blob decodes to exactly the epoch-1 root, control_pk and control_root he holds", () => {
    const bob = communityOf("bob");
    const [set] = baseRotation(rootAt(bob, 0n));
    const blob = findBlob(
      set,
      myLocator(set.rotator, PK.bob, set.scopeIdHex, set.newEpoch),
    );
    expect(blob).toBeDefined();
    const ck = nip44.getConversationKey(SK.bob, set.rotator);
    const plain = base64ToBytes(nip44.decrypt(blob!.wrapped, ck));
    // Staff recipient → the 136-byte form.
    expect(plain.length).toBe(136);
    const wrapped = decodeWrappedBaseKey(plain, bob.id, set.newEpoch);
    expect(bytesToHex(wrapped.newRoot)).toBe(bytesToHex(bob.root));
    expect(wrapped.controlPk).toBe(bob.controlPk);
    expect(wrapped.controlRoot && bytesToHex(wrapped.controlRoot)).toBe(
      bob.controlRoot && bytesToHex(bob.controlRoot),
    );
  });

  it("carol (who held root 0) can open the rotation but finds no blob: she is out", () => {
    // Carol's own List is a tombstone; the root she held is the epoch-0 one.
    const root0 = rootAt(communityOf("bob"), 0n);
    const [set] = baseRotation(root0);
    expect(
      findBlob(set, myLocator(set.rotator, PK.carol, set.scopeIdHex, 1n)),
    ).toBeUndefined();
    // And nothing at epoch 1 opens under anything she can derive from root 0.
    const alice = communityOf("alice");
    const epoch1Addresses = new Set([
      currentControlPlane(alice).group.pk,
      ...guestbookGroups(alice)
        .slice(0, 1)
        .map((g) => g.pk),
    ]);
    const fromRoot0 = [
      controlGroupKey(root0, alice.id, 1n).pk,
      ...guestbookGroups({ ...alice, heldRoots: [alice.heldRoots[1]] }).map(
        (g) => g.pk,
      ),
    ];
    expect(fromRoot0.some((pk) => epoch1Addresses.has(pk))).toBe(false);
  });

  it("alice follows secret's channel rotation 1→2 to the key her List holds", () => {
    const alice = communityOf("alice");
    const seedCh = listOf("alice").entries[0].seed!.channels[0];
    const secretId = hexToBytes(seedCh.id);
    const opened = openAt([
      channelRekeyGroupKey(rootAt(alice, 0n), secretId, 2n),
    ]);
    const [set] = groupRotations(opened.map(parseRekey));
    expect(set).toMatchObject({
      rotator: PK.alice,
      scopeIdHex: bytesToHex(secretId),
      prevEpoch: 1n,
      newEpoch: 2n,
      complete: true,
      sever: false,
    });
    // Continuity needs the epoch-1 key — only the seed has it (harness).
    expect(checkContinuity(set, 1n, hexToBytes(seedCh.key))).toEqual({
      ok: true,
    });
    const blob = findBlob(
      set,
      myLocator(set.rotator, PK.alice, set.scopeIdHex, set.newEpoch),
    )!;
    const ck = nip44.getConversationKey(SK.alice, set.rotator);
    const key = decodeWrappedKey(
      base64ToBytes(nip44.decrypt(blob.wrapped, ck)),
      secretId,
      2n,
    );
    expect(bytesToHex(key)).toBe(bytesToHex(alice.privateChannels[0].key));
  });

  it("every wrap in the fixture is accounted for by alice's derivable keys (seed included)", async () => {
    // Coverage guard: if the CLI starts writing a plane this test never
    // looks at, this count moves.
    const { community, folded } = await foldAs("alice");
    const seed = listOf("alice").entries[0].seed!;
    const root0 = rootAt(community, 0n);
    const secretId = hexToBytes(seed.channels[0].id);
    const views: StreamKeyView[] = [
      currentControlPlane(community).group,
      {
        pk: seed.control_pk!,
        convKey: controlGroupKey(root0, community.id, 0n).convKey,
      },
      ...guestbookGroups(community),
      ...channelsView(community, folded).flatMap((c) =>
        c.streams.map((s) => s.group),
      ),
      channelGroupKey(hexToBytes(seed.channels[0].key), secretId, 1n),
      baseRekeyGroupKey(root0, community.id, 1n),
      channelRekeyGroupKey(root0, secretId, 2n),
    ];
    expect(openAt(views)).toHaveLength(wraps.length);
  });
});
