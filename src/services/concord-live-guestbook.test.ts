/**
 * After a Refounding, only the live epoch's Guestbook counts for Nicknames and
 * Timeouts (CORD-04 §8, §10): "A Refounding starts a fresh Guestbook, and only
 * the live epoch's Nicknames count."
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { NostrEvent } from "nostr-tools";

import { bytesToHex, guestbookGroupKey, random32 } from "@/lib/concord/derive";
import {
  KIND_JOIN_LEAVE,
  KIND_NICKNAME,
  KIND_SEAL_ENCRYPTED,
} from "@/lib/concord/kinds";
import type { OpenedWireEvent } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";
import {
  pruneControlSnapshots,
  queryLiveGuestbook,
  queryPlane,
  writeOpened,
} from "@/services/concord-rumor-store";
import db from "@/services/db";

const ALICE = "a".repeat(64);

function community(rootEpoch: bigint): Community {
  const id = random32();
  const heldRoots = [{ epoch: 0n, key: random32() }];
  if (rootEpoch > 0n) heldRoots.push({ epoch: rootEpoch, key: random32() });
  return {
    id,
    idHex: bytesToHex(id),
    owner: ALICE,
    ownerSalt: random32(),
    root: heldRoots[heldRoots.length - 1].key,
    rootEpoch,
    heldRoots,
    privateChannels: [],
    relays: [],
    name: "Test",
  };
}

const pkAt = (c: Community, epoch: bigint) => {
  const held = c.heldRoots.find((h) => h.epoch === epoch)!;
  return guestbookGroupKey(held.key, c.id, held.epoch).pk;
};

let seq = 0;
function rumor(
  kind: number,
  content: string,
  streamPk: string,
  rumorId = (++seq).toString(16).padStart(64, "0"),
): OpenedWireEvent {
  return {
    rumorId,
    author: ALICE,
    kind,
    content,
    tags: kind === KIND_NICKNAME ? [["p", ALICE]] : [],
    createdAt: 1_000 + seq,
    ms: (1_000 + seq) * 1000,
    wrapId: `w${rumorId}`.slice(0, 64),
    streamPk,
    sealKind: KIND_SEAL_ENCRYPTED,
    seal: {} as NostrEvent,
  };
}

beforeEach(async () => {
  await db.concordRumors.clear();
  await db.concordSnapshots.clear();
});

describe("queryLiveGuestbook", () => {
  it("reads every row of a Community that never Refounded", async () => {
    const c = community(0n);
    await writeOpened(
      c.idHex,
      [rumor(KIND_NICKNAME, "Al", pkAt(c, 0n))],
      "guestbook",
      { refounded: false },
    );
    expect((await queryLiveGuestbook(c)).map((r) => r.content)).toEqual(["Al"]);
  });

  it("after a Refounding, drops what arrived only at a retired epoch's address", async () => {
    const c = community(1n);
    await writeOpened(
      c.idHex,
      [
        rumor(KIND_NICKNAME, "old name", pkAt(c, 0n)),
        rumor(KIND_NICKNAME, "live name", pkAt(c, 1n)),
      ],
      "guestbook",
      { refounded: true },
    );
    expect((await queryLiveGuestbook(c)).map((r) => r.content)).toEqual([
      "live name",
    ]);
    // Membership still reads across every held epoch.
    expect(await queryPlane(c.idHex, "guestbook")).toHaveLength(2);
  });

  it("counts a re-issued rumor, identical in both epochs, as live", async () => {
    const c = community(1n);
    const id = "f".repeat(64);
    await writeOpened(
      c.idHex,
      [rumor(KIND_NICKNAME, "kept", pkAt(c, 1n), id)],
      "guestbook",
      { refounded: true },
    );
    await writeOpened(
      c.idHex,
      [rumor(KIND_NICKNAME, "kept", pkAt(c, 0n), id)],
      "guestbook",
      { refounded: true },
    );
    expect((await queryLiveGuestbook(c)).map((r) => r.content)).toEqual([
      "kept",
    ]);
  });

  it("counts nothing from a Refounded Community it has no arrival record for", async () => {
    const c = community(1n);
    await db.concordRumors.put({
      id: "e".repeat(64),
      communityId: c.idHex,
      kind: KIND_NICKNAME,
      created_at: 1_000,
      pubkey: ALICE,
      content: "unrecorded",
      tags: [["p", ALICE]],
    });
    expect(await queryLiveGuestbook(c)).toEqual([]);
  });

  it("keeps the live Guestbook's record through a prune that names it", async () => {
    const c = community(1n);
    await writeOpened(
      c.idHex,
      [
        rumor(KIND_JOIN_LEAVE, "join", pkAt(c, 1n)),
        rumor(KIND_NICKNAME, "n", pkAt(c, 1n)),
      ],
      "guestbook",
      { refounded: true },
    );
    await pruneControlSnapshots(c.idHex, [pkAt(c, 0n), pkAt(c, 1n)]);
    expect((await queryLiveGuestbook(c)).map((r) => r.content).sort()).toEqual([
      "join",
      "n",
    ]);
  });
});

describe("arrival records under concurrent sweeps", () => {
  it("loses no id when two relays record the same address at once", async () => {
    const c = community(1n);
    const pk = pkAt(c, 1n);
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        writeOpened(c.idHex, [rumor(KIND_NICKNAME, `n${i}`, pk)], "guestbook", {
          refounded: true,
        }),
      ),
    );
    expect(await queryLiveGuestbook(c)).toHaveLength(8);
  });
});
