/**
 * Timeouts (CORD-04 §8) on a Community on Roles v2: kind 3314 Guestbook
 * rumors, judged by `timeoutsOf` against the library's Roster, collapsing
 * the timed-out member's posts in grimoire's chat fold.
 *
 * Fixtures are hand-minted from the spec (`src/test/concord-roles-v2.ts`).
 * On `main` a 3314 is refused at the Guestbook fence and nothing collapses.
 */

import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} from "./control";
import { chatModerationOf, foldTimeline, type OpenedChat } from "./chat";
import { bytesToHex, random32 } from "./derive";
import { KIND_MESSAGE, KIND_TIMEOUT, PLANE_RULES, PLANE_KINDS } from "./kinds";
import { Permissions } from "./roles";
import { _resetRolesV2ForTests, timeoutRunsAt, timeoutsOf } from "./roles-v2";
import { buildRumor, type OpenedEvent } from "./stream";
import {
  actor,
  EVERYONE_DEFAULTS,
  v2Community,
  type Actor,
  type V2Community,
} from "@/test/concord-roles-v2";

const NOW = Math.floor(Date.now() / 1000);
const DAY = 24 * 60 * 60;

beforeAll(async () => {
  const c = v2Community();
  await prepareControlFold(openControlEditions(setup(c).events), c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
});

/** Owner switches; a Mod (rank "T", MODERATE_MEMBERS) and a member (rank "Z"). */
function setup(c: V2Community) {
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
  const events: OpenedEvent[] = [
    c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    }).event,
    role(modRole, "T", Permissions.MODERATE_MEMBERS),
    role(seniorRole, "B", 0n),
    modGrant.event,
    grantOf(senior, seniorRole).event,
  ];
  return {
    mod,
    senior,
    events,
    vac: ["vac", ...c.vac(mod.pk, 1n, modGrant.hash)],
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

/** A kind-3314 Guestbook rumor, as the store hands it back. */
function timeout(
  by: Actor,
  target: string,
  until: number | string,
  vac?: string[],
  at = NOW - 600,
): OpenedEvent {
  const tags = [["p", target], ["until", String(until)], ...(vac ? [vac] : [])];
  const rumor = buildRumor({
    kind: KIND_TIMEOUT,
    content: "",
    tags,
    pubkey: by.pk,
    createdAtSecs: at,
    ms: null,
  });
  return {
    rumorId: rumor.id,
    author: by.pk,
    kind: KIND_TIMEOUT,
    content: "",
    tags,
    createdAt: at,
    ms: at * 1000,
    sealKind: 20013,
  };
}

describe("the Guestbook fence", () => {
  it("admits Timeouts and Nicknames to the Guestbook, and keeps them out of chat", () => {
    expect(PLANE_RULES.guestbook.kinds).toContain(3314);
    expect(PLANE_RULES.guestbook.kinds).toContain(3315);
    expect(PLANE_KINDS.has(3314)).toBe(true);
  });
});

describe("timeoutsOf (CORD-04 §8)", () => {
  it("stands a Timeout from a MODERATE_MEMBERS holder who outranks the target", () => {
    const c = v2Community();
    const s = setup(c);
    const target = actor();
    const folded = fold(c, s.events);
    const t = timeoutsOf(folded, [timeout(s.mod, target.pk, NOW + DAY, s.vac)]);
    expect(t.get(target.pk)).toEqual({ from: NOW - 600, until: NOW + DAY });
    expect(timeoutRunsAt(t.get(target.pk), NOW)).toBe(true);
  });

  it("clamps `until` to 28 days past the rumor's own time", () => {
    const c = v2Community();
    const s = setup(c);
    const target = actor().pk;
    const folded = fold(c, s.events);
    const t = timeoutsOf(folded, [
      timeout(s.mod, target, NOW + 365 * DAY, s.vac),
    ]);
    expect(t.get(target)?.until).toBe(NOW - 600 + 28 * DAY);
  });

  it("ignores one aimed at the owner, at a senior, uncited, or from a non-moderator", () => {
    const c = v2Community();
    const s = setup(c);
    const folded = fold(c, s.events);
    const target = actor().pk;
    const t = timeoutsOf(folded, [
      timeout(s.mod, c.owner.pk, NOW + DAY, s.vac),
      timeout(s.mod, s.senior.pk, NOW + DAY, s.vac),
      timeout(s.mod, target, NOW + DAY),
      timeout(actor(), actor().pk, NOW + DAY),
    ]);
    expect(t.size).toBe(0);
  });

  it("drops one dated past the one-hour horizon", () => {
    const c = v2Community();
    const s = setup(c);
    const target = actor().pk;
    const folded = fold(c, s.events);
    const t = timeoutsOf(folded, [
      timeout(s.mod, target, NOW + 2 * DAY, s.vac, NOW + 2 * 3600),
    ]);
    expect(t.size).toBe(0);
  });

  it("lets the newest decide, so `until` 0 lifts it", () => {
    const c = v2Community();
    const s = setup(c);
    const target = actor().pk;
    const folded = fold(c, s.events);
    const t = timeoutsOf(folded, [
      timeout(s.mod, target, NOW + DAY, s.vac, NOW - 900),
      timeout(s.mod, target, 0, s.vac, NOW - 300),
    ]);
    expect(timeoutRunsAt(t.get(target), NOW)).toBe(false);
  });
});

describe("collapse while timed out (CORD-04 §8)", () => {
  it("collapses a post dated inside the window, not one before it", () => {
    const c = v2Community();
    const s = setup(c);
    const target = actor();
    const folded = fold(c, s.events);
    const timeouts = timeoutsOf(folded, [
      timeout(s.mod, target.pk, NOW + DAY, s.vac, NOW - 600),
    ]);
    const channel = bytesToHex(random32());
    const post = (at: number): OpenedChat =>
      ({
        rumorId: bytesToHex(random32()),
        author: target.pk,
        kind: KIND_MESSAGE,
        content: "x",
        tags: [],
        createdAt: at,
        ms: at * 1000,
        channelIdHex: channel,
        epoch: 0n,
      }) as OpenedChat;
    const before = post(NOW - 3600);
    const during = post(NOW - 60);
    const timeline = foldTimeline(
      [before, during],
      chatModerationOf(folded, c.cid, channel, timeouts),
      NOW,
    );
    expect(timeline.messages).toHaveLength(2);
    expect([...timeline.collapsed]).toEqual([[during.rumorId, "timeout"]]);
  });

  it("shows those posts again once the Timeout has ended (review of #479)", () => {
    const c = v2Community();
    const s = setup(c);
    const target = actor();
    const folded = fold(c, s.events);
    // An hour-long Timeout two days ago, and a post inside it.
    const from = NOW - 2 * DAY;
    const timeouts = timeoutsOf(folded, [
      timeout(s.mod, target.pk, from + 3600, s.vac, from),
    ]);
    const channel = bytesToHex(random32());
    const during = {
      rumorId: bytesToHex(random32()),
      author: target.pk,
      kind: KIND_MESSAGE,
      content: "x",
      tags: [],
      createdAt: from + 600,
      ms: (from + 600) * 1000,
      channelIdHex: channel,
      epoch: 0n,
    } as OpenedChat;
    const timeline = foldTimeline(
      [during],
      chatModerationOf(folded, c.cid, channel, timeouts),
      NOW,
    );
    expect(timeline.collapsed.size).toBe(0);
  });
});
