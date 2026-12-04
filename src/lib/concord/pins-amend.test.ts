/**
 * Pins against the Chat plane this client holds (CORD-04 §7): deletes hide,
 * Edits show and mark, moderation suppression extends to the entry.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { KIND_DELETE, KIND_EDIT, KIND_MESSAGE } from "@/lib/concord/kinds";
import {
  amendPins,
  type PinAmendment,
  type VerifiedPin,
} from "@/lib/concord/pins";
import { readPinAmendments } from "@/services/concord-rumor-store";
import db from "@/services/db";

const ALICE = "a".repeat(64);
const MOD = "b".repeat(64);
const MALLORY = "c".repeat(64);
const CHANNEL = "e".repeat(64);
const OTHER_CHANNEL = "f".repeat(64);
const COMMUNITY = "9".repeat(64);

let seq = 0;
const id = () => (++seq).toString(16).padStart(64, "0");

function pin(over: Partial<VerifiedPin> = {}): VerifiedPin {
  return {
    rumorId: id(),
    authorHex: ALICE,
    kind: KIND_MESSAGE,
    content: "pinned words",
    createdAt: 1_000,
    tags: [["ms", "500"]],
    ...over,
  };
}

function amendment(
  over: Partial<PinAmendment> & { kind: number; author: string },
): PinAmendment {
  const createdAt = over.createdAt ?? 2_000;
  return {
    rumorId: id(),
    content: "",
    tags: [],
    createdAt,
    ms: createdAt * 1000,
    ...over,
  };
}

const del = (author: string, target: string, createdAt = 2_000) =>
  amendment({ kind: KIND_DELETE, author, tags: [["e", target]], createdAt });
const edit = (
  author: string,
  target: string,
  content: string,
  createdAt = 2_000,
) =>
  amendment({
    kind: KIND_EDIT,
    author,
    content,
    tags: [["e", target]],
    createdAt,
  });

beforeEach(() => {
  seq = 0;
});

describe("amendPins — deletes (CORD-04 §7 'Self-erasure outranks curation')", () => {
  it("hides a pin its author deleted", () => {
    const p = pin();
    expect(amendPins([p], [del(ALICE, p.rumorId)])).toEqual([]);
  });

  it("ignores a delete by someone else who may not moderate", () => {
    const p = pin();
    expect(amendPins([p], [del(MALLORY, p.rumorId)])).toEqual([p]);
  });

  it("extends an authorized moderator delete to the pin", () => {
    const p = pin();
    const out = amendPins([p], [del(MOD, p.rumorId)], {
      canDelete: (deleter) => deleter === MOD,
    });
    expect(out).toEqual([]);
  });

  it("suppresses a banned author's pin", () => {
    const p = pin();
    expect(amendPins([p], [], { banned: new Set([ALICE]) })).toEqual([]);
  });

  it("honors a self-delete after a dissolution, but no moderator's", () => {
    const a = pin();
    const b = pin();
    const out = amendPins(
      [a, b],
      [del(ALICE, a.rumorId, 3_000), del(MOD, b.rumorId, 3_000)],
      { canDelete: () => true, dissolvedAtMs: 2_500_000 },
    );
    expect(out.map((p) => p.rumorId)).toEqual([b.rumorId]);
  });
});

describe("amendPins — Edits ('A client that can apply an Edit locally MUST do so')", () => {
  it("shows the author's newest Edit and marks it local", () => {
    const p = pin();
    const out = amendPins(
      [p],
      [
        edit(ALICE, p.rumorId, "first fix", 2_000),
        edit(ALICE, p.rumorId, "second fix", 3_000),
      ],
    );
    expect(out[0].edited).toMatchObject({ content: "second fix", local: true });
  });

  it("ignores an Edit by anyone but the author", () => {
    const p = pin();
    expect(
      amendPins([p], [edit(MALLORY, p.rumorId, "forged")])[0].edited,
    ).toBeUndefined();
  });

  it("keeps the proven bundle when the local Edit is not newer", () => {
    const bundle = { content: "bundled", createdAt: 5_000, rumorId: id() };
    const p = pin({ edited: bundle });
    const out = amendPins([p], [edit(ALICE, p.rumorId, "older", 4_000)]);
    expect(out[0].edited).toEqual(bundle);
  });

  it("does not take an Edit from the same millisecond-less second as the pin for newer", () => {
    const p = pin({ createdAt: 1_000, tags: [["ms", "900"]] });
    const same = amendment({
      kind: KIND_EDIT,
      author: ALICE,
      content: "same instant",
      tags: [["e", p.rumorId]],
      createdAt: 1_000,
      ms: 1_000_500,
    });
    expect(amendPins([p], [same])[0].edited).toBeUndefined();
  });
});

describe("readPinAmendments — what the store holds for these pins", () => {
  beforeEach(async () => {
    await db.concordRumors.clear();
  });

  it("returns the deletes and Edits naming a pinned id in this channel only", async () => {
    const target = id();
    const row = (
      kind: number,
      channel: string,
      e: string,
    ): Parameters<typeof db.concordRumors.put>[0] => ({
      id: id(),
      communityId: COMMUNITY,
      kind,
      channel,
      created_at: 2_000,
      pubkey: ALICE,
      content: "",
      tags: [["e", e]],
    });
    const hit1 = row(KIND_DELETE, CHANNEL, target);
    const hit2 = row(KIND_EDIT, CHANNEL, target);
    await db.concordRumors.bulkPut([
      hit1,
      hit2,
      row(KIND_DELETE, OTHER_CHANNEL, target),
      row(KIND_DELETE, CHANNEL, id()),
      row(KIND_MESSAGE, CHANNEL, target),
    ]);
    const got = await readPinAmendments(COMMUNITY, CHANNEL, new Set([target]));
    expect(got.map((g) => g.rumorId).sort()).toEqual([hit1.id, hit2.id].sort());
  });
});
