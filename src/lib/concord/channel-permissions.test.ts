/**
 * CORD-04 §8 channel permissions and §9 Tenure on a Community on Roles v2,
 * folded by `@applesauce/concord` and read through grimoire's chat fold.
 *
 * Fixtures are hand-minted from the spec (`src/test/concord-roles-v2.ts`).
 * The §8 reader cases fail on `main` before this change: the chat fold judged
 * every non-banned author's post and reaction alike.
 */

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";

import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} from "./control";
import { chatModerationOf, foldTimeline, type OpenedChat } from "./chat";
import { bytesToHex, hexToBytes, random32 } from "./derive";
import { KIND_MESSAGE, KIND_REACTION } from "./kinds";
import { Permissions } from "./roles";
import { _resetRolesV2ForTests, channelPermissionsOf } from "./roles-v2";
import type { OpenedEvent } from "./stream";
import {
  actor,
  coordinate,
  EVERYONE_DEFAULTS,
  v2Community,
  type Actor,
  type V2Community,
} from "@/test/concord-roles-v2";

/** CORD-02 A.6 `acl`: id = SHA-256(scope ‖ SHA-256(utf8(kind) ‖ target)). */
function aclEid(
  cid: Uint8Array,
  scope: Uint8Array,
  kind: "everyone" | "role" | "member",
  target: Uint8Array,
): Uint8Array {
  const k = new TextEncoder().encode(kind);
  const inner = new Uint8Array(k.length + 32);
  inner.set(k, 0);
  inner.set(target, k.length);
  const outer = new Uint8Array(64);
  outer.set(scope, 0);
  outer.set(sha256(inner), 32);
  return coordinate(cid, "concord/acl", sha256(outer));
}

/** CORD-02 A.6 `tenure`: id = SHA-256(member ‖ sealer). */
function tenureEid(cid: Uint8Array, member: string, sealer: string) {
  const id = new Uint8Array(64);
  id.set(hexToBytes(member), 0);
  id.set(hexToBytes(sealer), 32);
  return coordinate(cid, "concord/tenure", sha256(id));
}

beforeAll(async () => {
  const c = v2Community();
  await prepareControlFold(openControlEditions(base(c).events), c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
});

/** Owner switches; a "Speakers" Role (rank "S") with no extra bits. */
function base(c: V2Community) {
  const speakerRole = random32();
  const speaker = actor();
  const events: OpenedEvent[] = [
    c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    }).event,
    c.edition({
      vsk: "13",
      eid: speakerRole,
      content: {
        role_id: bytesToHex(speakerRole),
        name: "Speakers",
        rank: "S",
        permissions: "0",
        color: 0,
      },
      by: c.owner,
    }).event,
    c.edition({
      vsk: "3",
      eid: c.grantEid(speaker.pk),
      content: { member: speaker.pk, role_ids: [bytesToHex(speakerRole)] },
      by: c.owner,
    }).event,
  ];
  return { speakerRole, speaker, events };
}

/** #announcements: @everyone denied SEND_MESSAGES, Speakers allowed it. */
function announcements(c: V2Community) {
  const b = base(c);
  const channel = random32();
  const overwrite = (
    kind: "everyone" | "role" | "member",
    target: Uint8Array,
    allow: bigint,
    deny: bigint,
  ) =>
    c.edition({
      vsk: "14",
      eid: aclEid(c.cid, channel, kind, target),
      content: {
        scope: bytesToHex(channel),
        target:
          kind === "everyone" ? { kind } : { kind, id: bytesToHex(target) },
        allow: allow.toString(),
        deny: deny.toString(),
      },
      by: c.owner,
    }).event;
  const events = [
    ...b.events,
    c.edition({
      vsk: "2",
      eid: channel,
      content: { name: "announcements", private: false },
      by: c.owner,
    }).event,
    overwrite("everyone", c.everyone, 0n, Permissions.SEND_MESSAGES),
    overwrite("role", b.speakerRole, Permissions.SEND_MESSAGES, 0n),
  ];
  return { ...b, channel, overwrite, events };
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

let seq = 0;
function chat(
  channel: Uint8Array,
  by: Actor,
  kind: number,
  tags: string[][] = [],
  content = "hi",
): OpenedChat {
  const createdAt = 1_700_000_000 + seq++;
  return {
    rumorId: bytesToHex(random32()),
    author: by.pk,
    kind,
    content,
    tags,
    createdAt,
    ms: createdAt * 1000,
    channelIdHex: bytesToHex(channel),
    epoch: 0n,
  } as OpenedChat;
}

describe("spec vectors", () => {
  it("CORD-02 A.6: acl (everyone target) and tenure coordinates", () => {
    const cid = new Uint8Array(32).fill(1);
    const scope = new Uint8Array(32).fill(2);
    expect(
      bytesToHex(
        aclEid(cid, scope, "everyone", coordinate(cid, "concord/everyone")),
      ),
    ).toBe("5b337620f7f8d929a0434be597e20ce5c4440bce8c377eb41e0b3b250b6a0ffe");
    expect(bytesToHex(tenureEid(cid, "03".repeat(32), "04".repeat(32)))).toBe(
      "e252eea5e2d7172d166c2dc9c6902df736180fb2105bfaf859f990f509be57d1",
    );
  });
});

describe("channel permissions (CORD-04 §8)", () => {
  it("resolves @everyone's deny and a Role's allow in one Channel", () => {
    const c = v2Community();
    const a = announcements(c);
    const folded = fold(c, a.events);
    const ch = bytesToHex(a.channel);
    const roleless = actor().pk;
    const p = (m: string) => channelPermissionsOf(folded, ch, m)!;
    expect(p(roleless) & Permissions.SEND_MESSAGES).toBe(0n);
    expect(p(roleless) & Permissions.ADD_REACTIONS).toBe(
      Permissions.ADD_REACTIONS,
    );
    expect(p(a.speaker.pk) & Permissions.SEND_MESSAGES).toBe(
      Permissions.SEND_MESSAGES,
    );
  });

  it("collapses, never drops, a post its author couldn't make in an open Channel", () => {
    // Open: @everyone keeps SEND_MESSAGES. One member is denied it.
    const c = v2Community();
    const a = announcements(c);
    const silenced = actor();
    const open = a.events.filter(
      (e) =>
        e.tags.find((t) => t[0] === "eid")?.[1] !==
        bytesToHex(aclEid(c.cid, a.channel, "everyone", c.everyone)),
    );
    const folded = fold(c, [
      ...open,
      a.overwrite(
        "member",
        hexToBytes(silenced.pk),
        0n,
        Permissions.SEND_MESSAGES,
      ),
    ]);
    const posts = [
      chat(a.channel, actor(), KIND_MESSAGE),
      chat(a.channel, silenced, KIND_MESSAGE),
      chat(a.channel, c.owner, KIND_MESSAGE),
    ];
    const timeline = foldTimeline(
      posts,
      chatModerationOf(folded, c.cid, bytesToHex(a.channel)),
      1_800_000_000,
    );
    expect(timeline.messages).toHaveLength(3);
    expect([...timeline.collapsed.keys()]).toEqual([posts[1].rumorId]);
  });

  it("doesn't count a reaction whose author lacks ADD_REACTIONS there", () => {
    const c = v2Community();
    const a = announcements(c);
    const muted = actor();
    const events = [
      ...a.events,
      a.overwrite(
        "member",
        hexToBytes(muted.pk),
        0n,
        Permissions.ADD_REACTIONS,
      ),
    ];
    const folded = fold(c, events);
    const post = chat(a.channel, a.speaker, KIND_MESSAGE);
    const react = (by: Actor) =>
      chat(
        a.channel,
        by,
        KIND_REACTION,
        [
          ["e", post.rumorId],
          ["p", post.author],
        ],
        "+",
      );
    const fan = actor();
    const timeline = foldTimeline(
      [post, react(fan), react(muted)],
      chatModerationOf(folded, c.cid, bytesToHex(a.channel)),
      1_800_000_000,
    );
    const reactors = [
      ...(timeline.reactions.get(post.rumorId)?.values() ?? []),
    ].flatMap((e) => [...e.reactors.keys()]);
    expect(reactors).toEqual([fan.pk]);
  });

  it("collapses everything from a member denied VIEW_CHANNEL", () => {
    const c = v2Community();
    const a = announcements(c);
    const outsider = actor();
    const events = [
      ...a.events,
      a.overwrite(
        "member",
        hexToBytes(outsider.pk),
        0n,
        Permissions.VIEW_CHANNEL,
      ),
    ];
    const folded = fold(c, events);
    expect(
      channelPermissionsOf(folded, bytesToHex(a.channel), outsider.pk)! &
        (Permissions.SEND_MESSAGES | Permissions.ADD_REACTIONS),
    ).toBe(0n);
  });

  it("judges nothing on the legacy Roster or for a Channel with no policy", () => {
    const c = v2Community();
    const a = announcements(c);
    const folded = fold(c, a.events);
    const other = bytesToHex(random32());
    expect(channelPermissionsOf(folded, other, actor().pk)).toBeUndefined();
    const m = chatModerationOf(folded, c.cid, other);
    expect(m.canPost?.(actor().pk) ?? true).toBe(true);
  });
});

describe("Tenure (CORD-04 §9)", () => {
  it("keeps a banned admin's sealed Channel standing", () => {
    // Behaviour that came with #476's adoption of the library fold; pinned
    // here because grimoire now relies on it.
    const c = v2Community();
    const admin = actor();
    const role = random32();
    const everyone = c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    });
    const roleEd = c.edition({
      vsk: "13",
      eid: role,
      content: {
        role_id: bytesToHex(role),
        name: "Admins",
        rank: "D",
        permissions: (
          Permissions.MANAGE_CHANNELS | Permissions.MANAGE_ROLES
        ).toString(),
        color: 0,
      },
      by: c.owner,
    });
    const grant = c.edition({
      vsk: "3",
      eid: c.grantEid(admin.pk),
      content: { member: admin.pk, role_ids: [bytesToHex(role)] },
      by: c.owner,
    });
    const channelId = random32();
    const channel = c.edition({
      vsk: "2",
      eid: channelId,
      content: { name: "made-by-admin", private: false },
      by: admin,
      vac: c.vac(admin.pk, 1n, grant.hash),
    });
    const ban = c.edition({
      vsk: "4",
      eid: coordinate(c.cid, "concord/banlist"),
      content: [admin.pk],
      by: c.owner,
    });
    const tenure = c.edition({
      vsk: "16",
      eid: tenureEid(c.cid, admin.pk, c.owner.pk),
      content: {
        member: admin.pk,
        sealed: [
          {
            rank: "D",
            permissions: Permissions.MANAGE_CHANNELS.toString(),
            heads: [bytesToHex(channel.hash)],
          },
        ],
      },
      by: c.owner,
    });
    const without = fold(c, [
      everyone.event,
      roleEd.event,
      grant.event,
      channel.event,
      ban.event,
    ]);
    expect(without.channels.has(bytesToHex(channelId))).toBe(false);
    _resetControlMemosForTests();
    const sealed = fold(c, [
      everyone.event,
      roleEd.event,
      grant.event,
      channel.event,
      ban.event,
      tenure.event,
    ]);
    expect(sealed.banned.has(admin.pk)).toBe(true);
    expect(sealed.channels.get(bytesToHex(channelId))?.name).toBe(
      "made-by-admin",
    );
  });
});

describe("where §8 must not judge (review of #478)", () => {
  it("judges nothing in a Private Channel whose sealed creator this client can't read", () => {
    const c = v2Community();
    const b = base(c);
    const channel = random32();
    // Plain private form: the library reads no creator from it, exactly as
    // for a seal it can't open, and would resolve the creator to nothing.
    const sealed = c.edition({
      vsk: "2",
      eid: channel,
      content: { name: "mods", private: true },
      by: c.owner,
    }).event;
    const folded = fold(c, [...b.events, sealed]);
    const ch = bytesToHex(channel);
    expect(channelPermissionsOf(folded, ch, actor().pk)).toBeUndefined();
    const m = chatModerationOf(folded, c.cid, ch);
    expect(m.canPost?.(actor().pk) ?? true).toBe(true);
    expect(m.canReact?.(actor().pk) ?? true).toBe(true);
  });

  it("resolves a LOWER BOUND there on request: an allow admits, nobody else is (CORD-03 §5)", () => {
    const c = v2Community();
    const b = base(c);
    const channel = random32();
    const member = actor();
    const sealed = c.edition({
      vsk: "2",
      eid: channel,
      content: { name: "mods", private: true },
      by: c.owner,
    }).event;
    const allow = c.edition({
      vsk: "14",
      eid: aclEid(c.cid, channel, "member", hexToBytes(member.pk)),
      content: {
        scope: bytesToHex(channel),
        target: { kind: "member", id: member.pk },
        allow: (
          Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY
        ).toString(),
        deny: "0",
      },
      by: c.owner,
    }).event;
    const folded = fold(c, [...b.events, sealed, allow]);
    const ch = bytesToHex(channel);
    const lower = { creatorUnknown: "lower-bound" } as const;
    // Default: unknown.
    expect(channelPermissionsOf(folded, ch, member.pk)).toBeUndefined();
    const p = channelPermissionsOf(folded, ch, member.pk, lower);
    expect(p! & Permissions.VIEW_CHANNEL).toBe(Permissions.VIEW_CHANNEL);
    expect(p! & Permissions.READ_MESSAGE_HISTORY).toBe(
      Permissions.READ_MESSAGE_HISTORY,
    );
    // "A Private Channel is closed to @everyone": no allow, no VIEW_CHANNEL.
    const other = channelPermissionsOf(folded, ch, actor().pk, lower);
    expect(other! & Permissions.VIEW_CHANNEL).toBe(0n);
  });

  it("collapses by SEND_MESSAGES only what a Writers ledger hands the Roster", () => {
    const c = v2Community();
    const a = announcements(c);
    // Dated now: the fold authorizes no ledger entry over an hour ahead.
    const createdAt = Math.floor(Date.now() / 1000) - 60;
    const ledger = c.edition({
      vsk: "18",
      eid: coordinate(c.cid, "concord/writers", a.channel),
      content: {
        channel: bytesToHex(a.channel),
        ledger: [
          {
            at: createdAt * 1000,
            epoch: 1,
            writer: actor().pk,
            root: 0,
            by: c.owner.pk,
            certifier: c.owner.pk,
          },
        ],
      },
      by: c.owner,
      createdAt,
    }).event;
    const folded = fold(c, [...a.events, ledger]);
    const m = chatModerationOf(folded, c.cid, bytesToHex(a.channel));
    // The ledger judges first (CORD-03 §1); SEND_MESSAGES collapses only
    // what it hands back to the Roster: the read address outside writer
    // windows, "exactly as in an open Channel (CORD-04 §8)".
    expect(m.judgeWrite).toBeDefined();
    const before = chat(a.channel, actor(), KIND_MESSAGE);
    const timeline = foldTimeline([before], m);
    expect(timeline.messages.map((x) => x.rumorId)).toEqual([before.rumorId]);
    expect(timeline.collapsed.get(before.rumorId)).toBe("permission");
    // Reactions are judged in any Channel.
    expect(m.canReact).toBeDefined();
  });

  it("doesn't collapse in a Channel restricted by policy before its ledger is folded", () => {
    const c = v2Community();
    const a = announcements(c); // @everyone denied SEND_MESSAGES, no ledger
    const folded = fold(c, a.events);
    const m = chatModerationOf(folded, c.cid, bytesToHex(a.channel));
    expect(m.canPost).toBeUndefined();
  });
});
