/**
 * CORD-03 §2 and §4 on a Roles v2 Community, end to end: hand-minted Control
 * editions → `foldControlState` (the library's fold) → `channelsView` → the
 * sidebar's grouping. Fixtures come from the spec (`src/test/concord-roles-v2`),
 * never from the library under test.
 *
 * Before this change the fold's Categories, and every Channel's `position`,
 * `category`, `topic` and `view`, were dropped on the way to the sidebar.
 */

import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { channelsView, groupChannelsByCategory } from "./channels";
import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} from "./control";
import { bytesToHex, random32 } from "./derive";
import { _resetRolesV2ForTests } from "./roles-v2";
import type { OpenedEvent } from "./stream";
import type { Community } from "./types";
import {
  EVERYONE_DEFAULTS,
  v2Community,
  type V2Community,
} from "@/test/concord-roles-v2";

function switched(c: V2Community): OpenedEvent[] {
  return [
    c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    }).event,
  ];
}

beforeAll(async () => {
  const c = v2Community();
  await prepareControlFold(openControlEditions(switched(c)), c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
});

function communityOf(c: V2Community): Community {
  return {
    id: c.cid,
    idHex: c.cidHex,
    owner: c.owner.pk,
    ownerSalt: random32(),
    root: c.root,
    rootEpoch: 0n,
    heldRoots: [{ epoch: 0n, key: c.root }],
    privateChannels: [],
    relays: ["wss://a.example"],
    name: "Display Lab",
  };
}

function sidebar(c: V2Community, events: OpenedEvent[]) {
  const folded = foldControlState(
    openControlEditions(events),
    c.cid,
    c.owner.pk,
    undefined,
    undefined,
    true,
    { root: c.root, rootEpoch: 0n },
  );
  const channels = channelsView(communityOf(c), folded);
  return {
    folded,
    channels,
    ...groupChannelsByCategory(channels, (ch) => ch.category),
  };
}

function channel(c: V2Community, content: Record<string, unknown>) {
  return c.edition({
    vsk: "2",
    eid: random32(),
    content: { private: false, ...content },
    by: c.owner,
  }).event;
}

describe("CORD-03 §4 Categories on Roles v2", () => {
  it("folds Categories (vsk 15) and files Channels under them in rank-key order", () => {
    const c = v2Community();
    const info = random32();
    const projects = random32();
    const { folded, uncategorized, categories } = sidebar(c, [
      ...switched(c),
      c.edition({
        vsk: "15",
        eid: info,
        content: { name: "Info", position: "b" },
        by: c.owner,
      }).event,
      c.edition({
        vsk: "15",
        eid: projects,
        content: { name: "Projects", position: "a" },
        by: c.owner,
      }).event,
      channel(c, { name: "welcome", topic: "Say hi" }),
      channel(c, { name: "rules", category: bytesToHex(info), position: "b" }),
      channel(c, { name: "news", category: bytesToHex(info), position: "a" }),
      channel(c, {
        name: "ideas",
        category: bytesToHex(projects),
        view: "forum",
      }),
    ]);
    expect(folded.rolesV2).toBe(true);
    expect(folded.categories?.map((k) => k.name)).toEqual(["Projects", "Info"]);
    expect(uncategorized.map((ch) => [ch.name, ch.topic])).toEqual([
      ["welcome", "Say hi"],
    ]);
    expect(categories.map((g) => g.name)).toEqual(["Projects", "Info"]);
    expect(categories[0].channels.map((ch) => [ch.name, ch.view])).toEqual([
      ["ideas", "forum"],
    ]);
    expect(categories[1].channels.map((ch) => ch.name)).toEqual([
      "news",
      "rules",
    ]);
  });

  it("deleting a Category is terminal and unfiles its Channels", () => {
    const c = v2Community();
    const archive = random32();
    const live = c.edition({
      vsk: "15",
      eid: archive,
      content: { name: "Archive" },
      by: c.owner,
    });
    const tombstone = c.edition({
      vsk: "15",
      eid: archive,
      version: 2n,
      prev: live.hash,
      content: { deleted: true },
      by: c.owner,
    });
    const { folded, uncategorized, categories } = sidebar(c, [
      ...switched(c),
      live.event,
      tombstone.event,
      channel(c, { name: "old", category: bytesToHex(archive) }),
    ]);
    expect(folded.categories).toEqual([]);
    expect(categories).toEqual([]);
    expect(uncategorized.map((ch) => ch.name)).toEqual(["old"]);
  });

  it("cuts a Category name past 64 bytes rather than dropping it", () => {
    const c = v2Community();
    const long = random32();
    const { categories } = sidebar(c, [
      ...switched(c),
      c.edition({
        vsk: "15",
        eid: long,
        content: { name: "€".repeat(30) },
        by: c.owner,
      }).event,
      channel(c, { name: "x", category: bytesToHex(long) }),
    ]);
    expect(categories.map((g) => g.name)).toEqual(["€".repeat(21)]);
  });

  it("cuts a Channel name past 64 bytes rather than refusing the edition (CORD-03 §2)", () => {
    const c = v2Community();
    const { channels } = sidebar(c, [
      ...switched(c),
      channel(c, { name: "é".repeat(40) }),
    ]);
    expect(channels.map((ch) => ch.name)).toEqual(["é".repeat(32)]);
  });

  it("reads `voice: true` as the voice view when `view` is absent", () => {
    const c = v2Community();
    const { channels } = sidebar(c, [
      ...switched(c),
      channel(c, { name: "lounge", voice: true }),
    ]);
    expect(channels[0].view).toBe("voice");
  });
});
