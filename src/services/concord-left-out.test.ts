/**
 * When the "keys changed and this device wasn't included" notice shows, and
 * what a dismissal covers. The evidence itself is the rekey watch's
 * (`concord-rekey-watch.test.ts`, "a rotation that left this device out").
 */

import { beforeEach, describe, expect, it } from "vitest";

import {
  dismissLeftOut,
  leftOutDismissedKey,
  leftOutNotice,
  readLeftOutDismissal,
} from "@/services/concord-left-out";
import db from "@/services/db";

const me = "aa".repeat(32);
const other = "bb".repeat(32);
const idHex = "11".repeat(32);
const otherId = "22".repeat(32);

const base = {
  leftOut: 3n as bigint | undefined,
  rootEpoch: 2n,
  stranded: false,
  dismissed: undefined as bigint | undefined | "loading",
};

describe("leftOutNotice", () => {
  it("shows for a rotation newer than the held epoch that was not adopted", () => {
    expect(leftOutNotice(base)).toBe(3n);
  });

  it("stays hidden while the watch has reported nothing (a slow load)", () => {
    expect(leftOutNotice({ ...base, leftOut: undefined })).toBeUndefined();
  });

  it("stays hidden until the dismissal has been read", () => {
    expect(leftOutNotice({ ...base, dismissed: "loading" })).toBeUndefined();
  });

  it("lifts once the epoch is held", () => {
    // The list caught up, or a later round adopted it after all.
    expect(leftOutNotice({ ...base, rootEpoch: 3n })).toBeUndefined();
    expect(leftOutNotice({ ...base, rootEpoch: 4n })).toBeUndefined();
  });

  it("yields to the stale-invite banner", () => {
    expect(leftOutNotice({ ...base, stranded: true })).toBeUndefined();
  });

  it("stays dismissed for the epoch it was dismissed at", () => {
    expect(leftOutNotice({ ...base, dismissed: 3n })).toBeUndefined();
  });

  it("shows again for a NEWER epoch than the one dismissed", () => {
    expect(leftOutNotice({ ...base, leftOut: 4n, dismissed: 3n })).toBe(4n);
  });
});

describe("the dismissal", () => {
  beforeEach(async () => {
    await db.concordKv.clear();
  });

  it("is absent until something is dismissed", async () => {
    expect(await readLeftOutDismissal(me, idHex)).toBeUndefined();
  });

  it("is kept per community and epoch", async () => {
    await dismissLeftOut(me, idHex, 3n);
    expect(await readLeftOutDismissal(me, idHex)).toBe(3n);
    expect(await readLeftOutDismissal(me, otherId)).toBeUndefined();
    // …so the notice is gone here at epoch 3, and nowhere else.
    expect(
      leftOutNotice({
        ...base,
        dismissed: await readLeftOutDismissal(me, idHex),
      }),
    ).toBeUndefined();
    expect(
      leftOutNotice({
        ...base,
        dismissed: await readLeftOutDismissal(me, otherId),
      }),
    ).toBe(3n);
    expect(
      leftOutNotice({
        ...base,
        leftOut: 4n,
        dismissed: await readLeftOutDismissal(me, idHex),
      }),
    ).toBe(4n);
  });

  it("is kept per account", async () => {
    await dismissLeftOut(me, idHex, 3n);
    expect(await readLeftOutDismissal(other, idHex)).toBeUndefined();
  });

  it("never moves backwards", async () => {
    await dismissLeftOut(me, idHex, 5n);
    await dismissLeftOut(me, idHex, 3n);
    expect(await readLeftOutDismissal(me, idHex)).toBe(5n);
  });

  it("reads a corrupt row as no dismissal", async () => {
    await db.concordKv.put({
      key: leftOutDismissedKey(me, idHex),
      value: { epoch: 3 },
    });
    expect(await readLeftOutDismissal(me, idHex)).toBeUndefined();
  });

  it("writes nothing but its own row", async () => {
    await dismissLeftOut(me, idHex, 3n);
    expect(await db.concordKv.toCollection().primaryKeys()).toEqual([
      leftOutDismissedKey(me, idHex),
    ]);
  });
});
