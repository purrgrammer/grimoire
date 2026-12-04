/**
 * CORD-03 §1 "What moves": in a Channel whose Writers ledger's newest moving
 * entry is a writer entry, posts belong at the writer address. Grimoire can't
 * write there yet, so it must not offer or send them at the read address.
 *
 * Fixtures are hand-minted from the spec (`src/test/concord-roles-v2.ts`).
 */

import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} from "./control";
import { bytesToHex, random32 } from "./derive";
import { KIND_DELETE, KIND_EDIT, KIND_MESSAGE, KIND_REACTION } from "./kinds";
import {
  _resetRolesV2ForTests,
  writerRouting,
  writesMoveAway,
} from "./roles-v2";
import type { OpenedEvent } from "./stream";
import {
  EVERYONE_DEFAULTS,
  v2Community,
  writersLedger,
  type V2Community,
} from "@/test/concord-roles-v2";

function base(c: V2Community, channel: Uint8Array): OpenedEvent[] {
  return [
    c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    }).event,
    c.edition({
      vsk: "2",
      eid: channel,
      content: { name: "announcements", private: false },
      by: c.owner,
    }).event,
  ];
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

beforeAll(async () => {
  const c = v2Community();
  await prepareControlFold(openControlEditions(base(c, random32())), c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
});

describe("writer routing (CORD-03 §1)", () => {
  it("moves posts and edits, not reactions or deletions, while a writer window gates posting", () => {
    const c = v2Community();
    const ch = random32();
    const folded = fold(c, [...base(c, ch), ...writersLedger(c, ch)]);
    const id = bytesToHex(ch);
    expect(writerRouting(folded, id)).toEqual({ locked: false });
    expect(writesMoveAway(folded, id, KIND_MESSAGE)).toBe(true);
    expect(writesMoveAway(folded, id, KIND_EDIT)).toBe(true);
    expect(writesMoveAway(folded, id, KIND_REACTION)).toBe(false);
    expect(writesMoveAway(folded, id, KIND_DELETE)).toBe(false);
  });

  it("moves everything while the window is Locked", () => {
    const c = v2Community();
    const ch = random32();
    const folded = fold(c, [
      ...base(c, ch),
      ...writersLedger(c, ch, { locked: true }),
    ]);
    const id = bytesToHex(ch);
    expect(writerRouting(folded, id)).toEqual({ locked: true });
    expect(writesMoveAway(folded, id, KIND_REACTION)).toBe(true);
    expect(writesMoveAway(folded, id, KIND_DELETE)).toBe(true);
  });

  it("moves nothing once the ledger reopens the Channel", () => {
    const c = v2Community();
    const ch = random32();
    const folded = fold(c, [
      ...base(c, ch),
      ...writersLedger(c, ch, { reopened: true }),
    ]);
    expect(writerRouting(folded, bytesToHex(ch))).toBeUndefined();
    expect(writesMoveAway(folded, bytesToHex(ch), KIND_MESSAGE)).toBe(false);
  });

  it("moves nothing in an open Channel or in another Channel", () => {
    const c = v2Community();
    const ch = random32();
    const other = random32();
    const folded = fold(c, [...base(c, ch), ...writersLedger(c, other)]);
    expect(writesMoveAway(folded, bytesToHex(ch), KIND_MESSAGE)).toBe(false);
    const open = fold(c, base(c, ch));
    expect(writerRouting(open, bytesToHex(ch))).toBeUndefined();
  });
});
