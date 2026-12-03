/**
 * The resolution cache (#301): served from memory while nothing under it has
 * been written, and dropped by exactly the writes that can change it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";

import {
  bytesToHex,
  communityIdOf,
  hex32,
  random32,
} from "@/lib/concord/derive";
import { _resetControlMemosForTests } from "@/lib/concord/control";
import { KIND_MESSAGE, VSK_CHANNEL } from "@/lib/concord/kinds";
import { buildRumor, type OpenedWireEvent } from "@/lib/concord/stream";
import { editionHash } from "@/lib/concord/version";

const SK = vi.hoisted(() => new Uint8Array(32).fill(5));
vi.mock("@/services/accounts", async () => {
  const { getPublicKey } = await import("nostr-tools/pure");
  return { default: { active$: { value: { pubkey: getPublicKey(SK) } } } };
});

/** Counted, so a test can tell a cached answer from a re-read. */
const planeReads = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/services/concord-rumor-store", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/services/concord-rumor-store")>();
  return {
    ...real,
    queryPlane: (...args: Parameters<typeof real.queryPlane>) => {
      planeReads.count++;
      return real.queryPlane(...args);
    },
  };
});

const { resolveChannel, _resetResolvedChannelsForTests } =
  await import("./concord-channel-resolve");
const { writeOpened, writeChatRumors } =
  await import("@/services/concord-rumor-store");
const { _resetConcordStateForTests } = await import("@/services/concord-state");
const { default: db } = await import("@/services/db");

const me = getPublicKey(SK);
const owner = getPublicKey(generateSecretKey());
const salt = random32();
const cid = communityIdOf(hex32(owner), salt);
const idHex = bytesToHex(cid);
const root = random32();
const channelId = random32();
const channelIdHex = bytesToHex(channelId);

let seq = 0;

function edition(
  content: { name: string; private: boolean },
  version = 1n,
  prevHash?: Uint8Array,
): OpenedWireEvent {
  const body = JSON.stringify(content);
  const tags = [
    ["vsk", VSK_CHANNEL],
    ["eid", channelIdHex],
    ["ev", version.toString()],
    ...(prevHash ? [["ep", bytesToHex(prevHash)]] : []),
  ];
  const createdAt = 1_700_000_000 + seq++;
  const rumor = buildRumor({
    kind: 3308,
    content: body,
    tags,
    pubkey: owner,
    createdAtSecs: createdAt,
    ms: null,
  });
  return {
    rumorId: rumor.id,
    author: owner,
    kind: 3308,
    content: body,
    tags,
    createdAt,
    ms: createdAt * 1000,
    wrapId: rumor.id,
    streamPk: "aa".repeat(32),
    sealKind: 20014,
    seal: {} as never,
  };
}

async function storeMembership(): Promise<void> {
  await db.concordCommunities.put({
    pubkey: me,
    idHex,
    entry: {
      community_id: idHex,
      added_at: 1,
      current: {
        owner,
        owner_salt: bytesToHex(salt),
        community_root: bytesToHex(root),
        root_epoch: 0,
        name: "Test",
      },
    },
    name: "Test",
    listEventId: "e",
    listCreatedAt: 1,
    updatedAt: 1,
  });
}

const general = { name: "general", private: false };

async function seed(): Promise<void> {
  await storeMembership();
  await writeOpened(idHex, [edition(general)], "control", {
    refounded: false,
  });
}

/** Let Dexie's post-commit `storagemutated` land. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  await db.concordCommunities.clear();
  await db.concordRumors.clear();
  await db.concordSnapshots.clear();
  await db.concordKv.clear();
  _resetResolvedChannelsForTests();
  _resetConcordStateForTests();
  _resetControlMemosForTests();
  planeReads.count = 0;
});

describe("resolveChannel's cache", () => {
  it("serves a repeat resolve without re-reading the control plane", async () => {
    await seed();
    const first = await resolveChannel(idHex, channelIdHex);
    expect(first.channel.name).toBe("general");
    expect(planeReads.count).toBe(1);

    await resolveChannel(idHex, channelIdHex);
    await resolveChannel(idHex, channelIdHex);
    expect(planeReads.count).toBe(1);
  });

  it("shares one resolution between overlapping callers", async () => {
    await seed();
    const [a, b, c] = await Promise.all([
      resolveChannel(idHex, channelIdHex),
      resolveChannel(idHex, channelIdHex),
      resolveChannel(idHex, channelIdHex),
    ]);
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(planeReads.count).toBe(1);
  });

  it("is NOT dropped by a chat message landing", async () => {
    await seed();
    await resolveChannel(idHex, channelIdHex);
    await writeChatRumors(
      idHex,
      [
        {
          rumorId: "11".repeat(32),
          author: owner,
          kind: KIND_MESSAGE,
          content: "hi",
          tags: [],
          ms: 1_700_100_000_000,
          createdAt: 1_700_100_000,
          channel: channelIdHex,
        },
      ],
      1_800_000_000,
    );
    await settle();
    await resolveChannel(idHex, channelIdHex);
    expect(planeReads.count).toBe(1);
  });

  it("is dropped by a control edition, and the next resolve sees it", async () => {
    await seed();
    expect((await resolveChannel(idHex, channelIdHex)).channel.name).toBe(
      "general",
    );

    const renamed = { name: "lobby", private: false };
    const prev = editionHash(
      channelId,
      1n,
      undefined,
      new TextEncoder().encode(JSON.stringify(general)),
    );
    await writeOpened(idHex, [edition(renamed, 2n, prev)], "control", {
      refounded: false,
    });
    // No settle: Dexie fires the mutation at commit, so even a read issued
    // straight after the write — what a doorbell's re-read is — sees it.
    expect((await resolveChannel(idHex, channelIdHex)).channel.name).toBe(
      "lobby",
    );
    expect(planeReads.count).toBe(2);
  });

  it("is dropped by a Community List change", async () => {
    await seed();
    await resolveChannel(idHex, channelIdHex);
    await storeMembership();
    await resolveChannel(idHex, channelIdHex);
    expect(planeReads.count).toBe(2);
  });

  it("does not keep a refusal", async () => {
    await writeOpened(idHex, [edition(general)], "control", {
      refounded: false,
    });
    await expect(resolveChannel(idHex, channelIdHex)).rejects.toThrow(
      /Community List/,
    );
    await storeMembership();
    expect((await resolveChannel(idHex, channelIdHex)).channel.name).toBe(
      "general",
    );
  });
});
