/**
 * Reader-side call moderation, CORD-07 §7 (and CORD-04 §8's SPEAK, VIDEO,
 * PRIORITY_SPEAKER and Timeouts in a call).
 *
 * Grimoire never sends a directive. What it must do as a RECEIVER: refuse a
 * malformed directive, judge a well-formed one on arrival by the Roster as it
 * stands (bit held server-wide, strict outrank), ignore one outside the clock
 * window or predating its target's current stay, let the newest of each pair
 * decide with a tie keeping them muted/deafened, and play/show nothing the
 * Channel's permissions or a running Timeout withhold.
 *
 * Roles v2 fixtures are hand-minted from the spec (`src/test/concord-roles-v2.ts`).
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  admitDirective,
  DIRECTIVE_BIT,
  directiveStateOf,
  foldDirectives,
  memberMediaPolicy,
  parseDirective,
  playbackVolume,
  PRIORITY_DUCK,
  type VoiceDirective,
} from "./call-moderation";
import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
  type FoldedControl,
} from "./control";
import { bytesToHex, random32 } from "./derive";
import { KIND_VOICE_DIRECTIVE } from "./kinds";
import { Permissions, type CommunityRoles } from "./roles";
import {
  _resetRolesV2ForTests,
  callDirectiveAuthority,
  channelPermissionsOf,
} from "./roles-v2";
import type { OpenedEvent } from "./stream";
import {
  actor,
  coordinate,
  EVERYONE_DEFAULTS,
  v2Community,
  type V2Community,
} from "@/test/concord-roles-v2";

const NOW = 1_800_000_000_000;
const A = "a".repeat(64);
const B = "b".repeat(64);
const T = "c".repeat(64);
const CH = "d".repeat(64);

function opened(
  tags: string[][],
  over: Partial<OpenedEvent> = {},
): OpenedEvent {
  return {
    rumorId: bytesToHex(random32()),
    author: A,
    kind: KIND_VOICE_DIRECTIVE,
    content: "",
    tags,
    createdAt: Math.floor(NOW / 1000),
    ms: NOW,
    ...over,
  };
}

function directive(over: Partial<VoiceDirective> = {}): VoiceDirective {
  return {
    author: A,
    target: T,
    verb: "mute",
    ms: NOW,
    arrived: NOW,
    rumorId: bytesToHex(random32()),
    ...over,
  };
}

describe("directive form (§7)", () => {
  it("reads p, do, to and the verb", () => {
    expect(
      parseDirective(
        opened([
          ["p", T],
          ["do", "mute"],
        ]),
        NOW,
      ),
    ).toMatchObject({
      author: A,
      target: T,
      verb: "mute",
      ms: NOW,
    });
    expect(
      parseDirective(
        opened([
          ["p", T.toUpperCase()],
          ["do", "move"],
          ["to", CH],
        ]),
        NOW,
      ),
    ).toMatchObject({ target: T, verb: "move", to: CH });
  });

  it("drops a directive carrying p, do or to twice", () => {
    expect(
      parseDirective(
        opened([
          ["p", T],
          ["p", T],
          ["do", "mute"],
        ]),
      ),
    ).toBeNull();
    expect(
      parseDirective(
        opened([
          ["p", T],
          ["do", "mute"],
          ["do", "mute"],
        ]),
      ),
    ).toBeNull();
    expect(
      parseDirective(
        opened([
          ["p", T],
          ["do", "move"],
          ["to", CH],
          ["to", CH],
        ]),
      ),
    ).toBeNull();
  });

  it("drops a move without to", () => {
    expect(
      parseDirective(
        opened([
          ["p", T],
          ["do", "move"],
        ]),
      ),
    ).toBeNull();
  });

  it("drops an unknown verb, a missing p, a malformed target, and a foreign kind", () => {
    expect(
      parseDirective(
        opened([
          ["p", T],
          ["do", "kick"],
        ]),
      ),
    ).toBeNull();
    expect(parseDirective(opened([["do", "mute"]]))).toBeNull();
    expect(
      parseDirective(
        opened([
          ["p", "xyz"],
          ["do", "mute"],
        ]),
      ),
    ).toBeNull();
    expect(
      parseDirective(
        opened(
          [
            ["p", T],
            ["do", "mute"],
          ],
          { kind: 23313 },
        ),
      ),
    ).toBeNull();
  });

  it("takes each pair's bit", () => {
    expect(DIRECTIVE_BIT.mute).toBe(Permissions.MUTE_MEMBERS);
    expect(DIRECTIVE_BIT.unmute).toBe(Permissions.MUTE_MEMBERS);
    expect(DIRECTIVE_BIT.deafen).toBe(Permissions.DEAFEN_MEMBERS);
    expect(DIRECTIVE_BIT.undeafen).toBe(Permissions.DEAFEN_MEMBERS);
    expect(DIRECTIVE_BIT.move).toBe(Permissions.MOVE_MEMBERS);
    expect(DIRECTIVE_BIT.disconnect).toBe(Permissions.MOVE_MEMBERS);
  });
});

describe("judged on arrival (§7)", () => {
  const anyone = () => true;
  it("ignores one dated >60s ahead or >5 min behind our clock", () => {
    expect(admitDirective(directive({ ms: NOW + 60_000 }), anyone)).toBe(true);
    expect(admitDirective(directive({ ms: NOW + 60_001 }), anyone)).toBe(false);
    expect(admitDirective(directive({ ms: NOW - 300_000 }), anyone)).toBe(true);
    expect(admitDirective(directive({ ms: NOW - 300_001 }), anyone)).toBe(
      false,
    );
  });

  it("asks the Roster with the verb's bit", () => {
    const asked: bigint[] = [];
    const mayAct = (_s: string, _t: string, bit: bigint) => {
      asked.push(bit);
      return bit === Permissions.DEAFEN_MEMBERS;
    };
    expect(admitDirective(directive({ verb: "mute" }), mayAct)).toBe(false);
    expect(admitDirective(directive({ verb: "undeafen" }), mayAct)).toBe(true);
    expect(asked).toEqual([
      Permissions.MUTE_MEMBERS,
      Permissions.DEAFEN_MEMBERS,
    ]);
  });
});

describe("standing directives per target (§7)", () => {
  const stays = new Map([[T, NOW - 60_000]]);

  it("lets the newest of each pair decide", () => {
    const f = foldDirectives(
      [
        directive({ verb: "mute", ms: NOW - 3 }),
        directive({ verb: "unmute", ms: NOW - 2 }),
        directive({ verb: "deafen", ms: NOW - 1 }),
      ],
      stays,
    );
    expect(directiveStateOf(f, T)).toMatchObject({
      muted: true,
      deafened: true,
    });
    const g = foldDirectives(
      [
        directive({ verb: "unmute", ms: NOW - 3 }),
        directive({ verb: "mute", ms: NOW - 9 }),
      ],
      stays,
    );
    expect(directiveStateOf(g, T).muted).toBe(false);
  });

  it("a tie keeps them muted or deafened, in either arrival order", () => {
    for (const order of [
      ["mute", "unmute"],
      ["unmute", "mute"],
    ] as const) {
      const f = foldDirectives(
        order.map((verb) =>
          directive({ verb, ms: NOW, author: verb === "mute" ? A : B }),
        ),
        stays,
      );
      expect(directiveStateOf(f, T).muted).toBe(true);
    }
    const d = foldDirectives(
      [
        directive({ verb: "undeafen", ms: NOW }),
        directive({ verb: "deafen", ms: NOW }),
      ],
      stays,
    );
    expect(directiveStateOf(d, T)).toMatchObject({
      deafened: true,
      muted: true,
    });
  });

  it("deafened is muted too, even after a later unmute", () => {
    const f = foldDirectives(
      [
        directive({ verb: "deafen", ms: NOW - 5 }),
        directive({ verb: "unmute", ms: NOW }),
      ],
      stays,
    );
    expect(directiveStateOf(f, T)).toMatchObject({
      deafened: true,
      muted: true,
    });
  });

  it("ignores one dated >10s before the target's current stay", () => {
    const since = NOW - 60_000;
    const f = foldDirectives(
      [directive({ verb: "mute", ms: since - 10_001 })],
      new Map([[T, since]]),
    );
    expect(directiveStateOf(f, T).muted).toBe(false);
    const g = foldDirectives(
      [directive({ verb: "mute", ms: since - 10_000 })],
      new Map([[T, since]]),
    );
    expect(directiveStateOf(g, T).muted).toBe(true);
  });

  it("holds only while the target is in the call", () => {
    const f = foldDirectives([directive({ verb: "mute" })], new Map());
    expect(directiveStateOf(f, T)).toEqual({ muted: false, deafened: false });
  });

  it("asks a moved or disconnected member to leave, newest deciding", () => {
    const f = foldDirectives(
      [
        directive({ verb: "disconnect", ms: NOW - 5 }),
        directive({ verb: "move", to: CH, ms: NOW }),
      ],
      stays,
    );
    expect(directiveStateOf(f, T).leave).toEqual({
      verb: "move",
      to: CH,
      ms: NOW,
    });
  });
});

describe("media policy in a call (§7, CORD-04 §8)", () => {
  const none = { muted: false, deafened: false };
  it("plays no audio from a member lacking SPEAK, no video from one lacking VIDEO", () => {
    const all = EVERYONE_DEFAULTS;
    expect(memberMediaPolicy(all, false, none)).toEqual({
      silenced: false,
      noVideo: false,
      priority: false,
    });
    expect(
      memberMediaPolicy(all & ~Permissions.SPEAK, false, none).silenced,
    ).toBe(true);
    expect(
      memberMediaPolicy(all & ~Permissions.VIDEO, false, none).noVideo,
    ).toBe(true);
  });

  it("a running Timeout silences and hides its member", () => {
    expect(memberMediaPolicy(EVERYONE_DEFAULTS, true, none)).toMatchObject({
      silenced: true,
      noVideo: true,
    });
  });

  it("a directive's mute (or deafen) silences", () => {
    expect(
      memberMediaPolicy(EVERYONE_DEFAULTS, false, {
        muted: true,
        deafened: false,
      }).silenced,
    ).toBe(true);
  });

  it("unknown permissions are never a deny", () => {
    expect(memberMediaPolicy(undefined, false, none)).toEqual({
      silenced: false,
      noVideo: false,
      priority: false,
    });
  });

  it("ducks others while a priority speaker talks; deafened plays nothing", () => {
    const plain = memberMediaPolicy(EVERYONE_DEFAULTS, false, none);
    const prio = memberMediaPolicy(
      EVERYONE_DEFAULTS | Permissions.PRIORITY_SPEAKER,
      false,
      none,
    );
    expect(prio.priority).toBe(true);
    const base = { chosen: 0.8, selfDeafened: false };
    expect(
      playbackVolume({ ...base, policy: plain, priorityTalking: true }),
    ).toBeCloseTo(0.8 * PRIORITY_DUCK);
    expect(
      playbackVolume({ ...base, policy: prio, priorityTalking: true }),
    ).toBe(0.8);
    expect(
      playbackVolume({ ...base, policy: plain, priorityTalking: false }),
    ).toBe(0.8);
    expect(
      playbackVolume({
        ...base,
        selfDeafened: true,
        policy: plain,
        priorityTalking: false,
      }),
    ).toBe(0);
    expect(
      playbackVolume({
        ...base,
        policy: { ...plain, silenced: true },
        priorityTalking: false,
      }),
    ).toBe(0);
  });
});

// ── On a Roles v2 Roster ─────────────────────────────────────────────────────

/** CORD-02 A.6 `acl` coordinate, as `channel-permissions.test.ts` mints it. */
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

/**
 * Owner; Mods (rank "M": MUTE/DEAFEN/MOVE_MEMBERS); Seniors (rank "B", no
 * bits, outranking Mods); Hosts (rank "S", no server bits); a roleless member.
 * #stage: @everyone denied SPEAK and VIDEO; Hosts allowed SPEAK, VIDEO,
 * PRIORITY_SPEAKER and — a Channel overwrite — MUTE_MEMBERS.
 */
function stage(c: V2Community) {
  const mod = actor();
  const senior = actor();
  const host = actor();
  const member = actor();
  const ids = { mod: random32(), senior: random32(), host: random32() };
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
  const grant = (pk: string, id: Uint8Array) =>
    c.edition({
      vsk: "3",
      eid: c.grantEid(pk),
      content: { member: pk, role_ids: [bytesToHex(id)] },
      by: c.owner,
    }).event;
  const channel = random32();
  const overwrite = (
    kind: "everyone" | "role",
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
  const events: OpenedEvent[] = [
    c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    }).event,
    role(
      ids.mod,
      "M",
      Permissions.MUTE_MEMBERS |
        Permissions.DEAFEN_MEMBERS |
        Permissions.MOVE_MEMBERS,
    ),
    role(ids.senior, "B", 0n),
    role(ids.host, "S", 0n),
    grant(mod.pk, ids.mod),
    grant(senior.pk, ids.senior),
    grant(host.pk, ids.host),
    c.edition({
      vsk: "2",
      eid: channel,
      content: { name: "stage", private: false },
      by: c.owner,
    }).event,
    overwrite(
      "everyone",
      c.everyone,
      0n,
      Permissions.SPEAK | Permissions.VIDEO,
    ),
    overwrite(
      "role",
      ids.host,
      Permissions.SPEAK |
        Permissions.VIDEO |
        Permissions.PRIORITY_SPEAKER |
        Permissions.MUTE_MEMBERS,
      0n,
    ),
  ];
  return { mod, senior, host, member, channel: bytesToHex(channel), events };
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

describe("on a Roles v2 Roster", () => {
  beforeAll(async () => {
    const c = v2Community();
    await prepareControlFold(openControlEditions(stage(c).events), c.cid);
  });
  beforeEach(() => {
    _resetControlMemosForTests();
    _resetRolesV2ForTests();
  });

  it("gates audio, video and priority by the Channel's resolved permissions", async () => {
    const c = v2Community();
    const s = stage(c);
    await prepareControlFold(openControlEditions(s.events), c.cid);
    const folded = fold(c, s.events);
    const none = { muted: false, deafened: false };
    const policy = (pk: string) =>
      memberMediaPolicy(
        channelPermissionsOf(folded, s.channel, pk),
        false,
        none,
      );
    expect(policy(s.member.pk)).toEqual({
      silenced: true,
      noVideo: true,
      priority: false,
    });
    expect(policy(s.host.pk)).toEqual({
      silenced: false,
      noVideo: false,
      priority: true,
    });
    expect(policy(c.owner.pk)).toMatchObject({
      silenced: false,
      noVideo: false,
    });
  });

  it("directs only with the bit held server-wide and a strict outrank", async () => {
    const c = v2Community();
    const s = stage(c);
    await prepareControlFold(openControlEditions(s.events), c.cid);
    const mayAct = callDirectiveAuthority(fold(c, s.events));
    const MUTE = Permissions.MUTE_MEMBERS;
    expect(mayAct(s.mod.pk, s.member.pk, MUTE)).toBe(true);
    expect(mayAct(s.mod.pk, s.member.pk, Permissions.MOVE_MEMBERS)).toBe(true);
    // Seniors outrank Mods: no strict outrank, no directive.
    expect(mayAct(s.mod.pk, s.senior.pk, MUTE)).toBe(false);
    // No bit.
    expect(mayAct(s.member.pk, s.host.pk, MUTE)).toBe(false);
    expect(mayAct(s.senior.pk, s.member.pk, MUTE)).toBe(false);
    // A Channel overwrite's MUTE_MEMBERS is not server-wide.
    expect(mayAct(s.host.pk, s.member.pk, MUTE)).toBe(false);
    // The owner directs anyone; nobody directs the owner.
    expect(mayAct(c.owner.pk, s.mod.pk, MUTE)).toBe(true);
    expect(mayAct(s.mod.pk, c.owner.pk, MUTE)).toBe(false);
  });
});

describe("on the legacy Roster", () => {
  function legacy(roster: CommunityRoles): FoldedControl {
    return {
      roster,
      ownerHex: "0".repeat(64),
      banned: new Set<string>(),
      rolesV2: false,
    } as unknown as FoldedControl;
  }
  const role = (
    id: string,
    position: number,
    permissions: bigint,
    scope: { kind: "server" } | { kind: "channel"; channelId: string },
  ) =>
    ({ roleId: id, name: id, position, permissions, scope, color: 0 }) as never;

  it("reads the bit from server-scoped Roles only, and needs a strict outrank", () => {
    const roster: CommunityRoles = {
      roles: [
        role("mod", 1, Permissions.MUTE_MEMBERS, { kind: "server" }),
        role("chan", 1, Permissions.MUTE_MEMBERS, {
          kind: "channel",
          channelId: CH,
        }),
        role("peer", 1, 0n, { kind: "server" }),
      ],
      grants: [
        { member: A, roleIds: ["mod"] },
        { member: B, roleIds: ["chan"] },
        { member: T, roleIds: ["peer"] },
      ] as never,
    };
    const mayAct = callDirectiveAuthority(legacy(roster));
    const roleless = "e".repeat(64);
    expect(mayAct(A, roleless, Permissions.MUTE_MEMBERS)).toBe(true);
    // Equal rank: no strict outrank.
    expect(mayAct(A, T, Permissions.MUTE_MEMBERS)).toBe(false);
    // Only a channel-scoped Role carries the bit: not server-wide.
    expect(mayAct(B, roleless, Permissions.MUTE_MEMBERS)).toBe(false);
  });
});
