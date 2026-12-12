/**
 * The rekey watch end to end: a real rotation on a mock relay, wrapped under a
 * real rekey address, with a real pairwise-encrypted blob.
 *
 * Nothing here mints anything the way armada does — the fixtures below ARE the
 * rotator, because grimoire never rotates and ships no builder.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RelayPool } from "applesauce-relay";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip44,
} from "nostr-tools";
import type { NostrEvent } from "nostr-tools";

import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  type FoldedControl,
} from "@/lib/concord/control";
import { _resetRolesV2ForTests, loadRolesV2 } from "@/lib/concord/roles-v2";
import { actor, EVERYONE_DEFAULTS, v2Community } from "@/test/concord-roles-v2";
import {
  baseRekeyGroupKey,
  bytesToHex,
  channelRekeyGroupKey,
  epochKeyCommitment,
  grantLocator,
  hexToBytes,
  random32,
  type GroupKey,
} from "@/lib/concord/derive";
import { KIND_REKEY, KIND_SEAL_ENCRYPTED } from "@/lib/concord/kinds";
import { myLocator, ROOT_SCOPE_HEX } from "@/lib/concord/rekey";
import {
  deriveConcordKeys,
  readChannelRekey,
  readRekey,
} from "@applesauce/concord/helpers";
import type { DecodedEvent, JoinMaterial } from "@applesauce/concord";
import { queryRekeyRounds } from "@/services/concord-rumor-store";
import { Permissions } from "@/lib/concord/roles";
import { buildRumor, sealRumor, wrapSeal } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";
import {
  applyAdoption,
  readAdoption,
  writeAdoption,
} from "@/services/concord-adoptions";
import {
  _configureRekeyPagingForTests,
  _resetRekeyCursorsForTests,
  watchBaseRekey,
  keylessConversions,
  watchChannelRekeys,
} from "@/services/concord-rekey-watch";
import { _resetDissolutionForTests } from "@/services/concord-dissolution";
import db from "@/services/db";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";

let relay: MockRelay | undefined;
let pool: RelayPool | undefined;

const root = random32();
const communityId = random32();
const idHex = bytesToHex(communityId);
const channelId = random32();
const channelKey = random32();

/** The rotator: an owner, so no `vac` citation is needed. */
const rotatorSk = generateSecretKey();
const rotator = getPublicKey(rotatorSk);
/** The viewer, holding a real key so the pairwise ECDH is real. */
const meSk = generateSecretKey();
const me = getPublicKey(meSk);

const NOW = Math.floor(Date.now() / 1000);
const JOINED_MS = (NOW - 3600) * 1000;

function community(over: Partial<Community> = {}): Community {
  return {
    id: communityId,
    idHex,
    owner: rotator,
    ownerSalt: random32(),
    root,
    rootEpoch: 1n,
    heldRoots: [{ epoch: 1n, key: root }],
    privateChannels: [
      { id: channelId, key: channelKey, epoch: 1n, name: "#p" },
    ],
    relays: relay ? [relay.url] : [],
    name: "Test",
    ...over,
  };
}

function folded(over: Partial<FoldedControl> = {}): FoldedControl {
  return {
    roster: { roles: [], grants: [] },
    ownerHex: rotator,
    channels: new Map(),
    banned: new Set(),
    bannedAt: new Map(),
    pins: new Map(),
    inviteLinks: new Map(),
    heads: new Map(),
    incomplete: [],
    ...over,
  };
}

const viewer = {
  pubkey: me,
  signer: {
    nip44: {
      decrypt: async (pubkey: string, ciphertext: string) =>
        nip44.decrypt(ciphertext, nip44.getConversationKey(meSk, pubkey)),
    },
  },
};

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** `scope_id[32] ‖ epoch_be[8] ‖ new_key[32]`, plus the base tail if given. */
function wrappedPlain(
  scopeId: Uint8Array,
  epoch: bigint,
  newKey: Uint8Array,
  controlPk?: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(controlPk ? 104 : 72);
  out.set(scopeId, 0);
  new DataView(out.buffer).setBigUint64(32, epoch, false);
  out.set(newKey, 40);
  if (controlPk) out.set(controlPk, 72);
  return out;
}

/**
 * One rotation chunk on the wire: a 3303 rumor, encrypted-sealed by the
 * rotator's real key, wrapped under the rekey address.
 */
async function rotationWrap(opts: {
  address: GroupKey;
  scopeIdHex: string;
  newEpoch: bigint;
  prevEpoch: bigint;
  prevKey: Uint8Array;
  blobs: Array<{ locator: string; wrapped: string }>;
  chunk?: [number, number];
  createdAt?: number;
  vac?: string[];
  rotatorSk?: Uint8Array;
  /** Collects the rumor's id: the store reads rounds back in id order. */
  rumorIds?: string[];
}): Promise<NostrEvent> {
  const chunk = opts.chunk ?? [1, 1];
  const signSk = opts.rotatorSk ?? rotatorSk;
  const signPk = getPublicKey(signSk);
  const createdAt = opts.createdAt ?? NOW - 60;
  const rumor = buildRumor({
    kind: KIND_REKEY,
    content: JSON.stringify(opts.blobs),
    tags: [
      ["scope", opts.scopeIdHex],
      ["newepoch", opts.newEpoch.toString()],
      ["prevepoch", opts.prevEpoch.toString()],
      [
        "prevcommit",
        bytesToHex(epochKeyCommitment(opts.prevEpoch, opts.prevKey)),
      ],
      ["chunk", chunk[0].toString(), chunk[1].toString()],
      ...(opts.vac ? [opts.vac] : []),
    ],
    pubkey: signPk,
    createdAtSecs: createdAt,
    ms: null,
  });
  opts.rumorIds?.push(rumor.id);
  const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, opts.address, {
    signEvent: async (t) =>
      finalizeEvent({ ...t, created_at: createdAt }, signSk),
  });
  const wrapped = wrapSeal(seal, opts.address);
  return finalizeEvent(
    {
      kind: wrapped.kind,
      content: wrapped.content,
      tags: wrapped.tags,
      created_at: createdAt,
    },
    opts.address.sk!,
  );
}

/** A blob addressed to the viewer, pairwise-encrypted by the rotator. */
function blobForMe(
  plain: Uint8Array,
  scopeIdHex: string,
  epoch: bigint,
  fromSk: Uint8Array = rotatorSk,
) {
  return {
    locator: myLocator(getPublicKey(fromSk), me, scopeIdHex, epoch),
    wrapped: nip44.encrypt(
      bytesToBase64(plain),
      nip44.getConversationKey(fromSk, me),
    ),
  };
}

/**
 * A fold in which `actor` holds `permission` at `position`, plus the `vac` tag
 * their rotation must cite (CORD-04 §5). Without the citation an authorized
 * non-owner is refused outright, so this is the only way to reach a rotation
 * that IS authorized and still does not outrank the viewer.
 */
function foldWithGrant(
  actor: string,
  permission: bigint,
  position: number,
  opts: {
    /** Leave the viewer roleless (outranked by any ranked actor). */
    viewerRoleless?: boolean;
    /**
     * Further members holding the same role, at `position` or their own. A
     * peer with its own position holds `permissions` (default: the actor's).
     */
    peers?: Array<{ member: string; position?: number; permissions?: bigint }>;
  } = {},
): { fold: FoldedControl; vac: string[] } {
  const eid = bytesToHex(grantLocator(communityId, hexToBytes(actor)));
  const hash = "ab".repeat(32);
  const peers = opts.peers ?? [];
  return {
    fold: folded({
      ownerHex: OWNER,
      heads: new Map([[eid, { version: 1n, hash: hexToBytes(hash) }]]),
      roster: {
        roles: [
          {
            roleId: "r1",
            name: "Staff",
            position,
            permissions: permission,
            scope: { kind: "server" as const },
            color: 0,
          },
          ...peers
            .filter((p) => p.position !== undefined)
            .map((p) => ({
              roleId: `r-${p.member.slice(0, 8)}`,
              name: "Peer",
              position: p.position!,
              permissions: p.permissions ?? permission,
              scope: { kind: "server" as const },
              color: 0,
            })),
        ],
        grants: [
          { member: actor, roleIds: ["r1"] },
          ...(opts.viewerRoleless ? [] : [{ member: me, roleIds: ["r1"] }]),
          ...peers.map((p) => ({
            member: p.member,
            roleIds: [
              p.position === undefined ? "r1" : `r-${p.member.slice(0, 8)}`,
            ],
          })),
        ],
      },
    }),
    vac: ["vac", eid, "1", hash],
  };
}

/** The owner of every `foldWithGrant` fold — never the rotator. */
const OWNER = "ff".repeat(32);

/** A blob at `member`'s locator; opaque to the viewer, present is all that counts. */
function blobFor(member: string, scopeIdHex: string, epoch: bigint) {
  return {
    locator: myLocator(rotator, member, scopeIdHex, epoch),
    wrapped: "x",
  };
}

beforeEach(async () => {
  await db.concordRumors.clear();
  await db.concordAdoptions.clear();
  await db.concordKv.clear();
  await _resetRekeyCursorsForTests();
  // The dissolution verdict is a SESSION memo as well as a row — clearing the
  // table alone leaves a buried community buried for every later test.
  await _resetDissolutionForTests();
});

afterEach(async () => {
  _configureRekeyPagingForTests(200);
  pool?.close();
  pool = undefined;
  await relay?.close();
  relay = undefined;
});

describe("watchBaseRekey", () => {
  const nextEpoch = 2n;
  const newRoot = random32();
  const address = () => baseRekeyGroupKey(root, communityId, nextEpoch);

  it("adopts a complete, authorized, continuity-checked rotation", async () => {
    const blob = blobForMe(
      wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
      ROOT_SCOPE_HEX,
      nextEpoch,
    );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [blob],
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchBaseRekey(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result).toEqual({ adopted: true, excluded: false, stranded: false });

    // …and the adoption layers onto the community the next read produces.
    const row = await readAdoption(me, idHex);
    const { community: rotated } = applyAdoption(community(), row);
    expect(rotated.rootEpoch).toBe(nextEpoch);
    expect(bytesToHex(rotated.root)).toBe(bytesToHex(newRoot));
    expect(rotated.refounder).toBe(rotator);
    // The prior root stays held, with the rotation's publish time as its
    // hard read cutoff.
    const prior = rotated.heldRoots.find((r) => r.epoch === 1n);
    expect(bytesToHex(prior!.key)).toBe(bytesToHex(root));
    expect(prior!.retiredAt).toBeGreaterThan(0);
  });

  it("carries the next epoch's control address out of a 104-byte blob", async () => {
    // A real x-only point: the library's decoder refuses any other.
    const controlPk = hexToBytes(getPublicKey(generateSecretKey()));
    const blob = blobForMe(
      wrappedPlain(new Uint8Array(32), nextEpoch, newRoot, controlPk),
      ROOT_SCOPE_HEX,
      nextEpoch,
    );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [blob],
        }),
      ],
    });
    pool = new RelayPool();

    await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });
    const { community: rotated } = applyAdoption(
      community(),
      await readAdoption(me, idHex),
    );
    expect(rotated.controlPk).toBe(bytesToHex(controlPk));
  });

  it("does NOT adopt a rotation from an unauthorized rotator", async () => {
    // A removed member still holding the prior root can construct a perfect
    // rotation. Authority is the roster, never key possession.
    const blob = blobForMe(
      wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
      ROOT_SCOPE_HEX,
      nextEpoch,
    );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [blob],
        }),
      ],
    });
    pool = new RelayPool();

    // Someone else owns the community, and the rotator holds no BAN.
    const result = await watchBaseRekey(
      community(),
      folded({ ownerHex: "ff".repeat(32) }),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.adopted).toBe(false);
    expect(await readAdoption(me, idHex)).toBeUndefined();
  });

  it("does NOT adopt from a BANNED rotator, even one who could otherwise act", async () => {
    const blob = blobForMe(
      wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
      ROOT_SCOPE_HEX,
      nextEpoch,
    );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [blob],
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchBaseRekey(
      community(),
      folded({ banned: new Set([rotator]) }),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.adopted).toBe(false);
  });

  it("does NOT adopt a rotation that does not extend the key we hold", async () => {
    // Continuity is the proof the rotation is OURS to take. Waiving it lets one
    // authorized rotator fork a lagging member onto a branch neither can see.
    const blob = blobForMe(
      wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
      ROOT_SCOPE_HEX,
      nextEpoch,
    );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: random32(), // a different chain
          blobs: [blob],
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchBaseRekey(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.adopted).toBe(false);
  });

  it("treats a MISSING CHUNK as neither an adoption nor a removal", async () => {
    // Only once all `n` chunks are held and none carries our locator have we
    // been removed. A missing chunk is never an exclusion.
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
          chunk: [1, 2],
        }),
      ],
    });
    pool = new RelayPool();

    expect(
      await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
  });

  it("records an exclusion when a complete rotation carries no blob for us", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchBaseRekey(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result).toEqual({
      adopted: false,
      excluded: true,
      stranded: false,
      leftOut: 2n,
    });
    expect((await readAdoption(me, idHex))?.excludedAtEpoch).toBe("2");
  });

  it("reports a rotation that PREDATES our join as a STRAND, not a removal", async () => {
    // A stale public invite drops a joiner ONTO a historical Refounding: it is
    // complete, continuity-valid, and has no blob at their locator. Reading
    // that as a removal ejects every fresh joiner seconds after they arrive.
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
          createdAt: NOW - 7200, // before JOINED_MS
        }),
      ],
    });
    pool = new RelayPool();

    // Neither an adoption nor an exclusion — and the third answer matters,
    // because there is no forward path on the wire: the rekey for the epoch we
    // hold was minted before our pubkey existed, so it can never carry our
    // blob. Only a refreshed link or a direct invite heals it, and the reader
    // has to be told that rather than left staring at an unreadable community.
    expect(
      await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: true });
  });
});

describe("the join-time guard", () => {
  const nextEpoch = 2n;

  it("does not cut us out on a base rotation from a peer who does not outrank us", async () => {
    // CORD-06 §Authority on the BASE half: "the Rotator must strictly outrank
    // every removed target". Every other base test uses the owner, who
    // outranks everyone, so this is the only one the gate is reachable from.
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1);
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
          vac,
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }))
        .excluded,
    ).toBe(false);
  });

  it("does not cut us from a CHANNEL on a rotation that predates our join", async () => {
    // A stale public invite lands a joiner on a channel epoch the community has
    // already rotated past. That rotation is history they were never part of,
    // and reading it as a removal takes the room away seconds after they arrive.
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
          createdAt: NOW - 7200, // before JOINED_MS
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
        pool,
      }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
  });
});

describe("the strand signal", () => {
  const nextEpoch = 2n;

  it("does NOT strand on a rotation from someone who does not outrank us", async () => {
    // Tested on the join time, not on the negation of "could exclude me": a
    // peer's rotation is not our removal AND not our strand — it is simply not
    // about us. Negating the conjunction would route every peer-rank rotation
    // here and tell the user their invite link is stale when it is fine.
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1);
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
          vac,
          // AFTER our join, so it is the exclusion branch that is being
          // declined, not the strand branch.
          createdAt: NOW - 60,
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }),
    ).toEqual({
      adopted: false,
      excluded: false,
      stranded: false,
      leftOut: 2n,
    });
  });

  it("does not strand when the rotation carried our blob after all", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, random32()),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
          ],
          createdAt: NOW - 7200, // predates the join, but addressed to us
        }),
      ],
    });
    pool = new RelayPool();
    const out = await watchBaseRekey(community(), folded(), viewer, JOINED_MS, {
      pool,
    });
    expect(out.adopted).toBe(true);
    expect(out.stranded).toBe(false);
  });
});

describe("channel cursor housekeeping", () => {
  it("drops the cursors of windows it has stopped watching", async () => {
    // The scope key names the exact (channel, epoch) set, so every adoption
    // mints a new one and abandons the last. Nothing collected them.
    relay = await startMockRelay({ kind: "paged", events: [] });
    pool = new RelayPool();

    await db.concordKv.put({
      key: `rekey-cursor:chan:${idHex}:stale-window|${relay.url}`,
      value: 1_700_000_000,
    });
    await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
      pool,
    });
    // Give the fire-and-forget prune a turn.
    await new Promise((resolve) => setTimeout(resolve, 50));

    const left = await db.concordKv
      .where("key")
      .startsWith(`rekey-cursor:chan:${idHex}:`)
      .primaryKeys();
    expect(left.some((k) => String(k).includes("stale-window"))).toBe(false);
  });
});

describe("watchChannelRekeys", () => {
  const nextEpoch = 2n;
  const newChannelKey = random32();
  const address = (epoch: bigint) =>
    channelRekeyGroupKey(root, channelId, epoch);

  it("adopts a channel rotation and retains the key it steps off", async () => {
    const blob = blobForMe(
      wrappedPlain(channelId, nextEpoch, newChannelKey),
      bytesToHex(channelId),
      nextEpoch,
    );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [blob],
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchChannelRekeys(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.adopted).toBe(true);

    const { community: rotated } = applyAdoption(
      community(),
      await readAdoption(me, idHex),
    );
    const channel = rotated.privateChannels[0];
    expect(channel.epoch).toBe(nextEpoch);
    expect(bytesToHex(channel.key)).toBe(bytesToHex(newChannelKey));
    // The prior generation stays readable — dropping it would trade a rotation
    // for a hole in the conversation.
    expect(bytesToHex(channel.priors![0].key)).toBe(bytesToHex(channelKey));
    expect(channel.priors![0].retiredAt).toBeGreaterThan(0);
  });

  it("walks a two-epoch gap in one pass, retaining every key it passes", async () => {
    // The lookahead window is what makes this reachable at all: a member who
    // missed epoch 2 would otherwise poll an address that is never published
    // to again.
    const mid = random32();
    const end = random32();
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(2n),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: 2n,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, 2n, mid),
              bytesToHex(channelId),
              2n,
            ),
          ],
        }),
        await rotationWrap({
          address: address(3n),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: 3n,
          prevEpoch: 2n,
          prevKey: mid,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, 3n, end),
              bytesToHex(channelId),
              3n,
            ),
          ],
        }),
      ],
    });
    pool = new RelayPool();

    await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
      pool,
    });
    const { community: rotated } = applyAdoption(
      community(),
      await readAdoption(me, idHex),
    );
    const channel = rotated.privateChannels[0];
    expect(channel.epoch).toBe(3n);
    expect(bytesToHex(channel.key)).toBe(bytesToHex(end));
    expect(channel.priors!.map((p) => bytesToHex(p.key))).toEqual([
      bytesToHex(mid),
      bytesToHex(channelKey),
    ]);
  });

  it("refuses a blob minted for the BASE spliced onto a channel", async () => {
    // Scope binds inside the ciphertext. The event's tags say this channel; the
    // blob says the root, so it is not a key we can carry forward.
    const blob = blobForMe(
      wrappedPlain(new Uint8Array(32), nextEpoch, newChannelKey),
      bytesToHex(channelId),
      nextEpoch,
    );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [blob],
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchChannelRekeys(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.adopted).toBe(false);
  });

  it("drops a channel a rotation cut us out of", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchChannelRekeys(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.excluded).toBe(true);

    const { community: cut } = applyAdoption(
      community(),
      await readAdoption(me, idHex),
    );
    expect(cut.privateChannels).toHaveLength(0);
  });

  it("does NOT cut us out on a rotation from someone who does not outrank us", async () => {
    // CORD-06 §Authority: "the Rotator must strictly outrank every removed
    // target". A peer's rotation is no more our removal than a forged one. The
    // rotator here IS authorized — same role, cited Grant — and equal rank is
    // the only thing stopping it.
    const { fold, vac } = foldWithGrant(
      rotator,
      Permissions.MANAGE_CHANNELS,
      1,
    );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
          vac,
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchChannelRekeys(
      community(),
      fold,
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.excluded).toBe(false);

    // The SAME rotation from someone who OUTRANKS us is our removal — which is
    // what proves the rank comparison is doing the work above.
    await db.concordAdoptions.clear();
    const senior = foldWithGrant(rotator, Permissions.MANAGE_CHANNELS, 1);
    senior.fold.roster.roles.push({
      roleId: "r0",
      name: "Boss",
      position: 0,
      permissions: Permissions.MANAGE_CHANNELS,
      scope: { kind: "server" as const },
      color: 0,
    });
    senior.fold.roster.grants = [
      { member: rotator, roleIds: ["r0"] },
      { member: me, roleIds: ["r1"] },
    ];
    expect(
      (
        await watchChannelRekeys(community(), senior.fold, viewer, JOINED_MS, {
          pool,
        })
      ).excluded,
    ).toBe(true);
  });

  it("lets a LATER exclusion override an earlier adoption", async () => {
    // The walk is ascending and the newest word wins: a key handed to us at
    // epoch 2 does not survive a rotation at epoch 3 that skipped us. Keeping
    // the adoption would leave a room in the sidebar we were already cut from.
    const mid = random32();
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(2n),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: 2n,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, 2n, mid),
              bytesToHex(channelId),
              2n,
            ),
          ],
        }),
        await rotationWrap({
          address: address(3n),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: 3n,
          prevEpoch: 2n,
          prevKey: mid,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchChannelRekeys(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.excluded).toBe(true);
    expect(result.adopted).toBe(false);

    const { community: cut } = applyAdoption(
      community(),
      await readAdoption(me, idHex),
    );
    expect(cut.privateChannels).toHaveLength(0);
  });

  it("does NOT adopt a channel rotation off a key we do not hold", async () => {
    // Continuity gates ADOPTION epoch by epoch as the chain is walked. A
    // rotation addressed to us but minted off a different key would fork us
    // onto a branch neither side can detect.
    const blob = blobForMe(
      wrappedPlain(channelId, nextEpoch, newChannelKey),
      bytesToHex(channelId),
      nextEpoch,
    );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: random32(), // a different chain
          blobs: [blob],
        }),
      ],
    });
    pool = new RelayPool();

    // Addressed to us, so it is not a removal either — the window keeps polling
    // in case the missing link shows up.
    expect(
      await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
        pool,
      }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
  });
});

describe("the CORD-04 §5 citation gate", () => {
  const nextEpoch = 2n;
  const newRoot = random32();

  /** A rotation from an authorized non-owner, citing `vac`. */
  async function rotationCiting(vac: string[]): Promise<MockRelay> {
    return startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
            // A non-owner's base rotation must carry the owner (CORD-06 §2).
            blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch),
          ],
          vac,
        }),
      ],
    });
  }

  it("adopts from an authorized non-owner citing the Grant we folded", async () => {
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1);
    relay = await rotationCiting(vac);
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }))
        .adopted,
    ).toBe(true);
  });

  it("REFUSES the same rotation citing a Grant version we have not read", async () => {
    // The whole community's keys turn on this: a just-demoted admin's
    // Refounding must not be honored by a client one sweep behind. Citing v9
    // when our fold is at v1 means we cannot confirm the authority — fail
    // closed and let it self-heal when the Grant arrives.
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1);
    relay = await rotationCiting([vac[0], vac[1], "9", vac[3]]);
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }))
        .adopted,
    ).toBe(false);
  });

  it("REFUSES a rotation citing a non-canonical fork of its own Grant", async () => {
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1);
    relay = await rotationCiting([vac[0], vac[1], vac[2], "cd".repeat(32)]);
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }))
        .adopted,
    ).toBe(false);
  });

  it("REFUSES an authorized non-owner rotation with no citation at all", async () => {
    const { fold } = foldWithGrant(rotator, Permissions.BAN, 1);
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
          ],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }))
        .adopted,
    ).toBe(false);
  });
});

describe("removal verdicts on the base path (CORD-06 §2)", () => {
  const nextEpoch = 2n;
  const newRoot = random32();
  const address = () => baseRekeyGroupKey(root, communityId, nextEpoch);

  it("reads a rotation carrying NO blob as removing nobody", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
  });

  it("never reads a blob at our locator that won't OPEN as a removal", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            {
              locator: myLocator(rotator, me, ROOT_SCOPE_HEX, nextEpoch),
              wrapped: "not-a-ciphertext",
            },
          ],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }),
    ).toEqual({
      adopted: false,
      excluded: false,
      stranded: false,
      leftOut: 2n,
    });
  });

  it("treats a blob width it doesn't understand as carrying no removal verdict", async () => {
    // CORD-06 §1: a later revision may deliver keys in a new shape; an older
    // client must not read that as being cut out.
    const odd = new Uint8Array(120);
    odd.set(wrappedPlain(new Uint8Array(32), nextEpoch, newRoot), 0);
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [blobForMe(odd, ROOT_SCOPE_HEX, nextEpoch)],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }),
    ).toEqual({
      adopted: false,
      excluded: false,
      stranded: false,
      leftOut: 2n,
    });
  });

  it("does not ADOPT a non-owner base rotation carrying no blob for the owner", async () => {
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1, {
      viewerRoleless: true,
    });
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
          ],
          vac,
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }),
    ).toEqual({
      adopted: false,
      excluded: false,
      stranded: false,
      leftOut: 2n,
    });
  });

  it("does not read a REMOVAL off a non-owner base rotation carrying no blob for the owner", async () => {
    // The rotator outranks the roleless viewer, so without the owner rule this
    // is a textbook exclusion — and exactly how a BAN holder would cut the
    // owner out of their own Community through every member's client.
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1, {
      viewerRoleless: true,
    });
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [{ locator: "ee".repeat(32), wrapped: "x" }],
          vac,
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }),
    ).toEqual({
      adopted: false,
      excluded: false,
      stranded: false,
      leftOut: 2n,
    });
  });

  it("does not adopt a non-owner base rotation omitting a BAN holder its Rotator can't act on", async () => {
    const peer = "cd".repeat(32);
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1, {
      viewerRoleless: true,
      peers: [{ member: peer }], // same role, same position: not outranked
    });
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
            blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch),
          ],
          vac,
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }),
    ).toEqual({
      adopted: false,
      excluded: false,
      stranded: false,
      leftOut: 2n,
    });
  });

  it("adopts when the only BAN holder omitted is one the Rotator outranks", async () => {
    // The rule guards peers and superiors, not a Refounding's actual target.
    const target = "cd".repeat(32);
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1, {
      viewerRoleless: true,
      peers: [{ member: target, position: 5 }],
    });
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
            blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch),
          ],
          vac,
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }))
        .adopted,
    ).toBe(true);
  });
});

describe("the address binding (CORD-06 §2)", () => {
  it("drops a rumor whose newepoch is not the epoch its address was derived for", async () => {
    // Published at the channel's epoch-2 rekey address, but claiming to open
    // epoch 3. The channel window reads epochs +1..+8 back from the store, so
    // without the binding this complete, owner-signed set with no blob for us
    // is read as a cut at an epoch nobody rotated to.
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, 2n),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: 3n,
          prevEpoch: 2n,
          prevKey: random32(),
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
        }),
      ],
    });
    pool = new RelayPool();

    const result = await watchChannelRekeys(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result).toEqual({
      adopted: false,
      excluded: false,
      stranded: false,
    });
    expect(
      await queryRekeyRounds(idHex, [
        { scopeIdHex: bytesToHex(channelId), newEpoch: 3n },
      ]),
    ).toEqual([]);
  });
});

describe("idempotence", () => {
  const nextEpoch = 2n;

  it("does not re-adopt a channel rotation it has already recorded", async () => {
    // The loop this closes: the walk reads the `Community` prop, which only
    // advances when the caller reloads the list — so without a check against
    // what is STORED, every poll re-adopted the same rotation and appended
    // another copy of the key it stepped off, forever.
    const newKey = random32();
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, nextEpoch, newKey),
              bytesToHex(channelId),
              nextEpoch,
            ),
          ],
        }),
      ],
    });
    pool = new RelayPool();

    const results = [];
    for (let i = 0; i < 3; i++) {
      results.push(
        await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
          pool,
        }),
      );
    }
    expect(results.map((r) => r.adopted)).toEqual([true, false, false]);
    const row = await readAdoption(me, idHex);
    expect(row?.channels[0].priors).toHaveLength(1);
  });

  it("does not duplicate a prior the stored row already carries", async () => {
    // Reachable whenever the stored row leads the Community: the walk steps off
    // epoch 1, and the row already lists epoch 1 as a prior. A prior is a KEY,
    // and every duplicate becomes a stream key the reader derives and
    // subscribes at.
    const two = random32();
    const three = random32();
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, 2n),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: 2n,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, 2n, two),
              bytesToHex(channelId),
              2n,
            ),
          ],
        }),
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, 3n),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: 3n,
          prevEpoch: 2n,
          prevKey: two,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, 3n, three),
              bytesToHex(channelId),
              3n,
            ),
          ],
        }),
      ],
    });
    pool = new RelayPool();

    // The row already knows about epoch 2, with epoch 1 retained behind it —
    // the state a previous poll left before the list caught up.
    await writeAdoption(me, idHex, {
      channels: [
        {
          idHex: bytesToHex(channelId),
          epoch: "2",
          key: bytesToHex(two),
          priors: [{ epoch: "1", key: bytesToHex(channelKey) }],
        },
      ],
    });

    // The Community is still at epoch 1, so the walk re-steps 1 → 2 → 3.
    await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
      pool,
    });
    const stored = await readAdoption(me, idHex);
    const epochs = (stored?.channels[0].priors ?? []).map((p) => p.epoch);
    expect(epochs).toEqual([...new Set(epochs)]);
    expect(epochs.sort()).toEqual(["1", "2"]);
  });

  it("reports an adoption even when another channel was cut in the same pass", async () => {
    // `adopted && !excluded` hid this, so the caller never reloaded, so the
    // adoption never reached the `Community` — and the walk repeated forever.
    const otherId = random32();
    const otherKey = random32();
    const newKey = random32();
    const c = () =>
      community({
        privateChannels: [
          { id: channelId, key: channelKey, epoch: 1n, name: "#a" },
          { id: otherId, key: otherKey, epoch: 1n, name: "#b" },
        ],
      });
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, nextEpoch, newKey),
              bytesToHex(channelId),
              nextEpoch,
            ),
          ],
        }),
        await rotationWrap({
          address: channelRekeyGroupKey(root, otherId, nextEpoch),
          scopeIdHex: bytesToHex(otherId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: otherKey,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
        }),
      ],
    });
    pool = new RelayPool();

    const first = await watchChannelRekeys(c(), folded(), viewer, JOINED_MS, {
      pool,
    });
    expect(first).toEqual({ adopted: true, excluded: true, stranded: false });
    // And the second pass is quiet, so the caller is asked to reload once.
    expect(
      await watchChannelRekeys(c(), folded(), viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
  });

  it("does not re-announce a base adoption it has already recorded", async () => {
    const newRoot = random32();
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
          ],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }))
        .adopted,
    ).toBe(true);
    expect(
      (await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }))
        .adopted,
    ).toBe(false);
  });

  it("does not re-announce a base exclusion it has already recorded", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }))
        .excluded,
    ).toBe(true);
    expect(
      (await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }))
        .excluded,
    ).toBe(false);
  });
});

describe("the dissolution guard", () => {
  const nextEpoch = 2n;

  /** Record the community as dissolved the way a real probe would. */
  const bury = () =>
    db.concordKv.put({ key: `concord-dissolved:${idHex}`, value: 5_000 });

  it("refuses to advance the ROOT past the owner's tombstone", async () => {
    // Death wins every race (CORD-02 §9): a Refounding never crosses it.
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, random32()),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
          ],
        }),
      ],
    });
    pool = new RelayPool();
    await bury();

    expect(
      await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
    // Not even a request: the grave is checked before any address is derived.
    expect(relay.reqFilters()).toHaveLength(0);
  });

  it("refuses to advance a CHANNEL past it either", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, nextEpoch, random32()),
              bytesToHex(channelId),
              nextEpoch,
            ),
          ],
        }),
      ],
    });
    pool = new RelayPool();
    await bury();

    expect(
      await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
        pool,
      }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
    expect(relay.reqFilters()).toHaveLength(0);
  });
});

describe("the rekey cursor", () => {
  it("advances per relay once the rounds are stored, and resumes from it", async () => {
    const nextEpoch = 2n;
    const created = NOW - 120;
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
          createdAt: created,
        }),
      ],
    });
    pool = new RelayPool();

    await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });
    await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });
    const asks = relay.reqFilters();
    expect(asks[0].since).toBeUndefined();
    expect(asks[1].since).toBe(created);
  });

  it("pages past the relay's per-filter limit before advancing", async () => {
    // A rotation deeper than one page: without the walk, the cursor would jump
    // to the newest chunk and the ones below it would never be asked for again.
    const nextEpoch = 2n;
    const address = baseRekeyGroupKey(root, communityId, nextEpoch);
    const chunk = (n: number, createdAt: number) =>
      rotationWrap({
        address,
        scopeIdHex: ROOT_SCOPE_HEX,
        newEpoch: nextEpoch,
        prevEpoch: 1n,
        prevKey: root,
        blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
        chunk: [n, 3],
        createdAt,
      });
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await chunk(1, NOW - 300),
        await chunk(2, NOW - 200),
        await chunk(3, NOW - 100),
      ],
    });
    pool = new RelayPool();
    _configureRekeyPagingForTests(2);

    await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });

    // All three chunks landed, not just the newest page…
    const stored = await db.concordRumors
      .where("communityId")
      .equals(idHex)
      .toArray();
    expect(stored.filter((r) => r.kind === KIND_REKEY)).toHaveLength(3);
    // …and only then did the cursor move to the newest of them.
    await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });
    const asks = relay.reqFilters();
    expect(asks[asks.length - 1].since).toBe(NOW - 100);
  });

  it("stays put when the walk is truncated", async () => {
    // A relay capping its pages BELOW what we asked for cannot prove it served
    // a whole second, so the pager stops and says so. Advancing over that would
    // bury the chunks it never handed us.
    const nextEpoch = 2n;
    const address = baseRekeyGroupKey(root, communityId, nextEpoch);
    const at = NOW - 100;
    const chunk = (n: number) =>
      rotationWrap({
        address,
        scopeIdHex: ROOT_SCOPE_HEX,
        newEpoch: nextEpoch,
        prevEpoch: 1n,
        prevKey: root,
        blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
        chunk: [n, 3],
        createdAt: at,
      });
    relay = await startMockRelay({
      kind: "paged",
      pageLimit: 2,
      events: [await chunk(1), await chunk(2), await chunk(3)],
    });
    pool = new RelayPool();
    _configureRekeyPagingForTests(2);

    await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });
    await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });
    const asks = relay.reqFilters();
    expect(asks[asks.length - 1].since).toBeUndefined();
  });

  it("stays put when the store refuses the write", async () => {
    // A chunk dropped behind an advanced `since` is never served again, and its
    // rotation then stays incomplete for good — the member never adopts and
    // every message under the new epoch stays undecryptable.
    const nextEpoch = 2n;
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [{ locator: "ff".repeat(32), wrapped: "x" }],
        }),
      ],
    });
    pool = new RelayPool();

    // A closed table is the cheapest real write failure.
    const original = db.concordRumors.bulkPut.bind(db.concordRumors);
    db.concordRumors.bulkPut = (() =>
      Promise.reject(
        new Error("nope"),
      )) as unknown as typeof db.concordRumors.bulkPut;
    try {
      await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });
    } finally {
      db.concordRumors.bulkPut = original;
    }
    await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });
    expect(relay.reqFilters()[1].since).toBeUndefined();
  });
});

describe("a Refounding under Roles v2 authority (CORD-04 §2)", () => {
  // The flag day: a client folding only the legacy Roster reads a v2 admin as
  // roleless, drops their Refounding on the BAN check, and freezes at this
  // epoch. Here the fold is the real one, over hand-minted v2 editions.
  const nextEpoch = 2n;
  const newRoot = random32();

  async function v2Fold() {
    _resetControlMemosForTests();
    _resetRolesV2ForTests();
    await loadRolesV2();
    const owner = actor();
    const c = v2Community({ owner, cid: communityId });
    const roleId = random32();
    const everyone = c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: owner,
    });
    const role = c.edition({
      vsk: "13",
      eid: roleId,
      content: {
        role_id: bytesToHex(roleId),
        name: "Admins",
        rank: "M",
        permissions: (Permissions.BAN | Permissions.MANAGE_ROLES).toString(),
        color: 0,
      },
      by: owner,
    });
    // The rotator of this file is the v2 admin.
    const grant = c.edition({
      vsk: "3",
      eid: c.grantEid(rotator),
      content: { member: rotator, role_ids: [bytesToHex(roleId)] },
      by: owner,
    });
    const fold = foldControlState(
      openControlEditions([everyone.event, role.event, grant.event]),
      communityId,
      owner.pk,
    );
    return {
      owner: owner.pk,
      fold,
      vac: ["vac", ...c.vac(rotator, 1n, grant.hash)],
    };
  }

  it("adopts a Refounding signed by a Roles v2 admin", async () => {
    const { owner, fold, vac } = await v2Fold();
    expect(fold.rolesV2).toBe(true);
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
            blobFor(owner, ROOT_SCOPE_HEX, nextEpoch),
          ],
          vac,
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      (
        await watchBaseRekey(community({ owner }), fold, viewer, JOINED_MS, {
          pool,
        })
      ).adopted,
    ).toBe(true);
  });
});

describe("keyless conversions (CORD-03 §2 Convert → Private)", () => {
  // The community's own root here: the conversion commits to (n − 1, root).
  const convId = random32();
  const convIdHex = bytesToHex(convId);
  const convEpoch = 1n;
  const convKey = random32();
  const sealedFold = (over: Partial<FoldedControl> = {}) =>
    folded({
      rolesV2: true,
      channels: new Map([
        [
          convIdHex,
          {
            channelIdHex: convIdHex,
            name: "",
            isPrivate: true,
            deleted: false,
            metadata: { sealedEpoch: convEpoch.toString() } as never,
          },
        ],
      ]),
      ...over,
    } as Partial<FoldedControl>);
  const publicHolder = () => community({ privateChannels: [] });

  async function conversion(
    opts: { prevKey?: Uint8Array; rotatorSk?: Uint8Array; vac?: string[] } = {},
  ) {
    const signSk = opts.rotatorSk ?? rotatorSk;
    return rotationWrap({
      address: channelRekeyGroupKey(root, convId, convEpoch),
      scopeIdHex: convIdHex,
      newEpoch: convEpoch,
      prevEpoch: convEpoch - 1n,
      prevKey: opts.prevKey ?? root,
      blobs: [
        blobForMe(
          wrappedPlain(convId, convEpoch, convKey),
          convIdHex,
          convEpoch,
          signSk,
        ),
      ],
      rotatorSk: signSk,
      ...(opts.vac ? { vac: opts.vac } : {}),
    });
  }

  it("lists a sealed Channel it holds no key for at the sealed edition's epoch", () => {
    expect(keylessConversions(publicHolder(), sealedFold())).toEqual([
      { id: convId, idHex: convIdHex, epoch: convEpoch },
    ]);
    // A legacy Roster has no sealed form.
    expect(
      keylessConversions(publicHolder(), sealedFold({ rolesV2: undefined })),
    ).toEqual([]);
  });

  it("fetches and adopts the key a conversion hands out, committing to the root", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [await conversion()],
    });
    pool = new RelayPool();

    const result = await watchChannelRekeys(
      publicHolder(),
      sealedFold(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.adopted).toBe(true);
    const { community: after } = applyAdoption(
      publicHolder(),
      await readAdoption(me, idHex),
    );
    expect(after.privateChannels).toHaveLength(1);
    expect(bytesToHex(after.privateChannels[0].id)).toBe(convIdHex);
    expect(after.privateChannels[0].epoch).toBe(convEpoch);
    expect(bytesToHex(after.privateChannels[0].key)).toBe(bytesToHex(convKey));
  });

  it("adopts at a later sealed head on authority alone, holding no key to check continuity against", async () => {
    // Offline through the conversion at 1; the head is now sealed at 2, and
    // the rotation there extends key 1, not the root (CORD-06 §2: "A member
    // holding no key for the scope yet … adopts on authority and the blob's
    // binding alone").
    const later = 2n;
    const laterKey = random32();
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, convId, later),
          scopeIdHex: convIdHex,
          newEpoch: later,
          prevEpoch: later - 1n,
          prevKey: convKey,
          blobs: [
            blobForMe(wrappedPlain(convId, later, laterKey), convIdHex, later),
          ],
        }),
      ],
    });
    pool = new RelayPool();
    const fold = sealedFold();
    (
      fold.channels.get(convIdHex)!.metadata as { sealedEpoch?: string }
    ).sealedEpoch = later.toString();
    const result = await watchChannelRekeys(
      publicHolder(),
      fold,
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.adopted).toBe(true);
    const { community: after } = applyAdoption(
      publicHolder(),
      await readAdoption(me, idHex),
    );
    expect(after.privateChannels[0].epoch).toBe(later);
    expect(bytesToHex(after.privateChannels[0].key)).toBe(bytesToHex(laterKey));
  });

  it("extends an earlier private era's key across a re-privatisation committing to the root", async () => {
    // Held private at 1, made public, now private again at 2: the rotation
    // commits to (1, root), the exception CORD-06 §2 names for "a holder of an
    // earlier private era's key as well".
    const oldKey = random32();
    const nextKey = random32();
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, convId, 2n),
          scopeIdHex: convIdHex,
          newEpoch: 2n,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [blobForMe(wrappedPlain(convId, 2n, nextKey), convIdHex, 2n)],
        }),
      ],
    });
    pool = new RelayPool();
    const holder = community({
      privateChannels: [{ id: convId, key: oldKey, epoch: 1n, name: "#p" }],
    });
    const result = await watchChannelRekeys(
      holder,
      sealedFold(),
      viewer,
      JOINED_MS,
      { pool },
    );
    expect(result.adopted).toBe(true);
    const { community: after } = applyAdoption(
      holder,
      await readAdoption(me, idHex),
    );
    expect(bytesToHex(after.privateChannels[0].key)).toBe(bytesToHex(nextKey));
  });

  it("adopts on channel-rotation authority only, never from a member without it", async () => {
    const otherSk = generateSecretKey();
    const other = getPublicKey(otherSk);
    const cases: Array<[bigint, boolean]> = [
      [Permissions.KICK, false],
      [Permissions.MANAGE_CHANNELS, true],
    ];
    for (const [bit, adopts] of cases) {
      await db.concordAdoptions.clear();
      await db.concordRumors.clear();
      await _resetRekeyCursorsForTests();
      const { fold, vac } = foldWithGrant(other, bit, 1);
      relay = await startMockRelay({
        kind: "paged",
        events: [await conversion({ rotatorSk: otherSk, vac })],
      });
      pool = new RelayPool();
      const result = await watchChannelRekeys(
        publicHolder(),
        sealedFold({
          roster: fold.roster,
          heads: fold.heads,
          ownerHex: fold.ownerHex,
        }),
        viewer,
        JOINED_MS,
        { pool },
      );
      expect(result.adopted).toBe(adopts);
      pool.close();
      await relay.close();
      relay = undefined;
    }
  });
});

// ── Plan item 4b: the rotation reader on the library's codec ────────────────

describe("the omission rule reaches every Grant holder (CORD-06 §2, §3)", () => {
  const nextEpoch = 2n;
  const newRoot = random32();
  const address = () => baseRekeyGroupKey(root, communityId, nextEpoch);
  /** Holds a Role above the Rotator's, with NO permission bit at all. */
  const superior = "cd".repeat(32);

  const rotation = async (
    vac: string[],
    blobs: Array<{ locator: string; wrapped: string }>,
  ) =>
    startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs,
          vac,
        }),
      ],
    });
  const mine = () =>
    blobForMe(
      wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
      ROOT_SCOPE_HEX,
      nextEpoch,
    );

  it("does not ADOPT a non-owner base rotation omitting a Grant holder its Rotator can't act on, BAN holder or not", async () => {
    // §2: "A non-owner base rotation with no blob for the owner, or for a
    // Grant holder its Rotator can't act on with BAN, is neither adopted nor
    // read as a removal by anyone." The rule is rank, not the target's bits.
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 5, {
      viewerRoleless: true,
      peers: [{ member: superior, position: 1, permissions: 0n }],
    });
    relay = await rotation(vac, [
      mine(),
      blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch),
    ]);
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }),
    ).toEqual({
      adopted: false,
      excluded: false,
      stranded: false,
      leftOut: 2n,
    });
  });

  it("does not read a REMOVAL off one either: the Rotator must strictly outrank every removed target", async () => {
    // §3: "In both, the Rotator must strictly outrank every removed target."
    // The viewer is roleless and gets no blob: a textbook cut, were the
    // rotation honorable at all.
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 5, {
      viewerRoleless: true,
      peers: [{ member: superior, position: 1, permissions: 0n }],
    });
    relay = await rotation(vac, [blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch)]);
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }),
    ).toEqual({
      adopted: false,
      excluded: false,
      stranded: false,
      leftOut: 2n,
    });
    expect((await readAdoption(me, idHex))?.excludedAtEpoch).toBeUndefined();
  });

  it("holds for a PEER at the Rotator's own rank: equal cannot act on equal", async () => {
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 5, {
      viewerRoleless: true,
      peers: [{ member: superior, position: 5, permissions: 0n }],
    });
    relay = await rotation(vac, [
      mine(),
      blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch),
    ]);
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }))
        .adopted,
    ).toBe(false);
  });

  it("adopts once that Grant holder's blob is there", async () => {
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 5, {
      viewerRoleless: true,
      peers: [{ member: superior, position: 1, permissions: 0n }],
    });
    relay = await rotation(vac, [
      mine(),
      blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch),
      blobFor(superior, ROOT_SCOPE_HEX, nextEpoch),
    ]);
    pool = new RelayPool();
    expect(
      (await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }))
        .adopted,
    ).toBe(true);
  });

  it("adopts when the Grant holder left out is one the Rotator outranks, or is banned", async () => {
    // The rule guards peers and superiors, not a Refounding's actual targets;
    // "a Grant to a banned member is settled as absent outright" (CORD-04 §1).
    const banned = "ce".repeat(32);
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 5, {
      viewerRoleless: true,
      peers: [
        { member: superior, position: 9, permissions: 0n },
        { member: banned, position: 1, permissions: 0n },
      ],
    });
    relay = await rotation(vac, [
      mine(),
      blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch),
    ]);
    pool = new RelayPool();
    expect(
      (
        await watchBaseRekey(
          community(),
          { ...fold, banned: new Set([banned]) },
          viewer,
          JOINED_MS,
          { pool },
        )
      ).adopted,
    ).toBe(true);
  });

  it("lets the OWNER leave anyone out", async () => {
    const { fold } = foldWithGrant(rotator, Permissions.BAN, 5, {
      viewerRoleless: true,
      peers: [{ member: superior, position: 1, permissions: 0n }],
    });
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [mine()],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      (
        await watchBaseRekey(
          community(),
          { ...fold, ownerHex: rotator },
          viewer,
          JOINED_MS,
          { pool },
        )
      ).adopted,
    ).toBe(true);
  });
});

describe("every chunk's citation and continuity (CORD-06 §2)", () => {
  const nextEpoch = 2n;
  const newRoot = random32();
  const address = () => baseRekeyGroupKey(root, communityId, nextEpoch);

  it("waits on a rotation whose OTHER chunk cites a Grant not yet synced", async () => {
    // §2: "A non-owner rotation without a vac, or citing a Grant not yet
    // synced, waits", "with all chunks of one rotation carrying identical
    // continuity fields". The chunk carrying our blob cites the Grant we
    // folded; its sibling cites a version we have not read. The rumor store
    // reads rounds back in id order, so the good chunk is ground to sort
    // first: reading the citation off the first chunk alone would adopt.
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1, {
      viewerRoleless: true,
    });
    const good: string[] = [];
    const first = await rotationWrap({
      address: address(),
      scopeIdHex: ROOT_SCOPE_HEX,
      newEpoch: nextEpoch,
      prevEpoch: 1n,
      prevKey: root,
      blobs: [
        blobForMe(
          wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
          ROOT_SCOPE_HEX,
          nextEpoch,
        ),
        blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch),
      ],
      chunk: [1, 2],
      vac,
      rumorIds: good,
    });
    let second: NostrEvent | undefined;
    for (let salt = 0; !second; salt++) {
      const ids: string[] = [];
      const candidate = await rotationWrap({
        address: address(),
        scopeIdHex: ROOT_SCOPE_HEX,
        newEpoch: nextEpoch,
        prevEpoch: 1n,
        prevKey: root,
        blobs: [{ locator: salt.toString(16).padStart(64, "0"), wrapped: "x" }],
        chunk: [2, 2],
        vac: [vac[0], vac[1], "9", vac[3]],
        rumorIds: ids,
      });
      if (ids[0] > good[0]) second = candidate;
    }
    relay = await startMockRelay({ kind: "paged", events: [first, second] });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
  });

  it("adopts when every chunk cites a Grant we have synced, even two editions of it", async () => {
    // A Grant re-issued before the rotation was extended: each citation is
    // satisfied on its own (CORD-04 §5), which is all the spec asks. The
    // library parks such a set for good (`vac` inconsistency).
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1, {
      viewerRoleless: true,
    });
    const eid = vac[1];
    const head = { version: 2n, hash: hexToBytes("ef".repeat(32)) };
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
          ],
          chunk: [1, 2],
          vac, // version 1: synced past it
        }),
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [blobFor(OWNER, ROOT_SCOPE_HEX, nextEpoch)],
          chunk: [2, 2],
          vac: ["vac", eid, "2", "ef".repeat(32)],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      (
        await watchBaseRekey(
          community(),
          { ...fold, heads: new Map([[eid, head]]) },
          viewer,
          JOINED_MS,
          { pool },
        )
      ).adopted,
    ).toBe(true);
  });
});

describe("one chunk is enough to adopt, never to remove (CORD-06 §2)", () => {
  const nextEpoch = 2n;
  const newRoot = random32();
  const newChannelKey = random32();

  it("adopts the base from the chunk carrying our blob while another is missing", async () => {
    // §2: "If any chunk contains your locator and its blob opens, decrypt the
    // new keys and shift to the new epoch; no other chunk is needed."
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
          ],
          chunk: [1, 2],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: true, excluded: false, stranded: false });
  });

  it("still waits on a NON-OWNER's incomplete base rotation that shows no blob for the owner yet", async () => {
    // The owner's blob may sit in the missing chunk: neither verdict.
    const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 1, {
      viewerRoleless: true,
    });
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
          ],
          chunk: [1, 2],
          vac,
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
  });

  it("adopts a Channel key from one chunk of two", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, nextEpoch, newChannelKey),
              bytesToHex(channelId),
              nextEpoch,
            ),
          ],
          chunk: [2, 2],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
        pool,
      }),
    ).toEqual({ adopted: true, excluded: false, stranded: false });
  });

  it("never cuts us from a Channel on an incomplete rotation", async () => {
    // §2: "A missing chunk is never a removal".
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [{ locator: "ee".repeat(32), wrapped: "x" }],
          chunk: [1, 2],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
        pool,
      }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
  });

  it("never cuts us from a Channel on a rotation carrying no blob at all", async () => {
    // §2: "A rotation carrying no blob removes nobody."
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [],
        }),
      ],
    });
    pool = new RelayPool();
    expect(
      await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
        pool,
      }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
    expect((await readAdoption(me, idHex))?.cuts ?? []).toEqual([]);
  });

  it("takes the LOWEST key when a rotation carries two blobs at our locator", async () => {
    // A rotation re-sent or extended: §2 unions every chunk's blobs, and the
    // lowest key is the one every client lands on.
    const [low, high] = [random32(), random32()].sort((a, b) =>
      bytesToHex(a) < bytesToHex(b) ? -1 : 1,
    );
    const blob = (key: Uint8Array) =>
      blobForMe(
        wrappedPlain(channelId, nextEpoch, key),
        bytesToHex(channelId),
        nextEpoch,
      );
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [blob(high), blob(low)],
        }),
      ],
    });
    pool = new RelayPool();
    await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
      pool,
    });
    const row = await readAdoption(me, idHex);
    expect(row?.channels[0].key).toBe(bytesToHex(low));
  });
});

// ── Differential: the same stored rounds, read by the library ───────────────

describe("differential against @applesauce/concord 0.4.0 (readRekey, readChannelRekey, rollForward)", () => {
  const nextEpoch = 2n;
  const newRoot = random32();
  const newChannelKey = random32();
  const ownerSalt = random32();

  const signer = {
    getPublicKey: async () => me,
    nip44: {
      encrypt: async () => "",
      decrypt: viewer.signer.nip44.decrypt,
    },
  } as unknown as Parameters<typeof readRekey>[4];

  /** The stored rounds, in the library's decoded shape. */
  async function decoded(
    scopeIdHex: string,
    newEpoch: bigint,
  ): Promise<DecodedEvent[]> {
    const rounds = await queryRekeyRounds(idHex, [{ scopeIdHex, newEpoch }]);
    return rounds.map(
      (o) =>
        ({
          rumor: {
            id: o.rumorId,
            pubkey: o.author,
            kind: o.kind,
            content: o.content,
            tags: o.tags,
            created_at: o.createdAt,
          },
          author: o.author,
          wrapId: o.rumorId,
          sealKind: KIND_SEAL_ENCRYPTED,
          ms: o.ms,
        }) as DecodedEvent,
    );
  }

  const material = (): JoinMaterial => ({
    community_id: idHex,
    owner: rotator,
    owner_salt: bytesToHex(ownerSalt),
    community_root: bytesToHex(root),
    root_epoch: 1,
    channels: [
      {
        id: bytesToHex(channelId),
        key: bytesToHex(channelKey),
        epoch: 1,
        name: "#p",
      },
    ],
    relays: [],
    name: "Test",
  });

  it("base: both adopt the same root, epoch, Rotator and read cutoff", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: baseRekeyGroupKey(root, communityId, nextEpoch),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
              ROOT_SCOPE_HEX,
              nextEpoch,
            ),
          ],
        }),
      ],
    });
    pool = new RelayPool();
    await watchBaseRekey(community(), folded(), viewer, JOINED_MS, { pool });
    const { community: ours } = applyAdoption(
      community(),
      await readAdoption(me, idHex),
    );

    const theirs = await readRekey(
      deriveConcordKeys(material(), []),
      await decoded(ROOT_SCOPE_HEX, nextEpoch),
      (who) => who === rotator,
      me,
      signer,
      [],
      () => true,
    );
    if (theirs.kind !== "adopt") throw new Error(`library: ${theirs.kind}`);
    const next = theirs.next.material;
    expect(bytesToHex(ours.root)).toBe(next.community_root);
    expect(Number(ours.rootEpoch)).toBe(next.root_epoch);
    expect(ours.refounder).toBe(next.refounder);
    expect(ours.controlPk).toBe(next.control_pk);
    // `rollForward` retires the root it steps off at the rotation's publish
    // time, as `applyAdoption` does.
    const prior = ours.heldRoots.find((r) => r.epoch === 1n);
    expect(next.held_roots?.[0]).toMatchObject({
      epoch: 1,
      key: bytesToHex(prior!.key),
      retired_at: prior!.retiredAt,
    });
  });

  it("channel: both adopt the same key and retain the same prior", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, nextEpoch, newChannelKey),
              bytesToHex(channelId),
              nextEpoch,
            ),
          ],
        }),
      ],
    });
    pool = new RelayPool();
    await watchChannelRekeys(community(), folded(), viewer, JOINED_MS, {
      pool,
    });
    const row = await readAdoption(me, idHex);

    const theirs = await readChannelRekey(
      material().channels[0],
      await decoded(bytesToHex(channelId), nextEpoch),
      (who) => who === rotator,
      me,
      signer,
      () => true,
    );
    if (theirs.kind !== "adopt") throw new Error(`library: ${theirs.kind}`);
    expect(row?.channels[0]).toEqual({
      idHex: theirs.next.id,
      epoch: theirs.next.epoch.toString(),
      key: theirs.next.key,
      priors: theirs.next.held!.map((h) => ({
        epoch: h.epoch.toString(),
        key: h.key,
        retiredAt: h.retired_at,
      })),
    });
  });

  it("channel: both read a complete rotation with no blob for us as a removal", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [{ locator: "ee".repeat(32), wrapped: "x" }],
        }),
      ],
    });
    pool = new RelayPool();
    const ours = await watchChannelRekeys(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    const theirs = await readChannelRekey(
      material().channels[0],
      await decoded(bytesToHex(channelId), nextEpoch),
      (who) => who === rotator,
      me,
      signer,
      () => true,
    );
    expect(ours.excluded).toBe(true);
    expect(theirs.kind).toBe("removed");
  });

  it("DIVERGES where the spec does: the library waits for every chunk of a Channel rotation, grimoire adopts from one", async () => {
    // CORD-06 §2: "If any chunk contains your locator and its blob opens …
    // no other chunk is needed."
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: channelRekeyGroupKey(root, channelId, nextEpoch),
          scopeIdHex: bytesToHex(channelId),
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: channelKey,
          blobs: [
            blobForMe(
              wrappedPlain(channelId, nextEpoch, newChannelKey),
              bytesToHex(channelId),
              nextEpoch,
            ),
          ],
          chunk: [1, 2],
        }),
      ],
    });
    pool = new RelayPool();
    const ours = await watchChannelRekeys(
      community(),
      folded(),
      viewer,
      JOINED_MS,
      { pool },
    );
    const theirs = await readChannelRekey(
      material().channels[0],
      await decoded(bytesToHex(channelId), nextEpoch),
      (who) => who === rotator,
      me,
      signer,
      () => true,
    );
    expect(ours.adopted).toBe(true);
    expect(theirs.kind).toBe("none");
  });
});

describe("a sibling rotation that arrives after its epoch was adopted (CORD-06 §3)", () => {
  // §3: "Two rotations racing to the same epoch converge deterministically:
  // among authorized candidates at the same continuity point, the
  // lexicographically lowest new base key wins … The same-epoch heal is
  // down-only — a held epoch re-converges solely to a strictly lower sibling,
  // so a flaky fetch that returns only the higher sibling can never re-fork a
  // settled epoch."
  const epoch = 2n;
  const low = new Uint8Array(32).fill(0x01);
  const high = new Uint8Array(32).fill(0xf0);
  const lowControlPk = new Uint8Array(32).fill(0x0c);
  const address = () => baseRekeyGroupKey(root, communityId, epoch);
  /** A second Rotator: a BAN holder under the owner, citing its Grant. */
  const adminSk = generateSecretKey();
  const admin = getPublicKey(adminSk);
  const staffed = () => {
    const { fold, vac } = foldWithGrant(admin, Permissions.BAN, 5, {
      viewerRoleless: true,
    });
    return { fold: { ...fold, ownerHex: rotator }, vac };
  };
  /** The owner's blob in the admin's rotation: the omission rule needs it. */
  const ownerBlob = () => ({
    locator: myLocator(admin, rotator, ROOT_SCOPE_HEX, epoch),
    wrapped: "x",
  });

  /** The owner's rotation to `key`. */
  const fromOwner = (key: Uint8Array, createdAt: number) =>
    rotationWrap({
      address: address(),
      scopeIdHex: ROOT_SCOPE_HEX,
      newEpoch: epoch,
      prevEpoch: 1n,
      prevKey: root,
      blobs: [
        blobForMe(
          wrappedPlain(new Uint8Array(32), epoch, key),
          ROOT_SCOPE_HEX,
          epoch,
        ),
      ],
      createdAt,
    });
  /** The admin's rotation to `key`, with whatever the case leaves out. */
  const fromAdmin = (
    key: Uint8Array,
    createdAt: number,
    over: {
      vac?: string[];
      forMe?: boolean;
      forOwner?: boolean;
      prevKey?: Uint8Array;
      controlPk?: Uint8Array;
    } = {},
  ) =>
    rotationWrap({
      address: address(),
      scopeIdHex: ROOT_SCOPE_HEX,
      newEpoch: epoch,
      prevEpoch: 1n,
      prevKey: over.prevKey ?? root,
      blobs: [
        ...(over.forMe === false
          ? []
          : [
              blobForMe(
                wrappedPlain(new Uint8Array(32), epoch, key, over.controlPk),
                ROOT_SCOPE_HEX,
                epoch,
                adminSk,
              ),
            ]),
        ...(over.forOwner === false ? [] : [ownerBlob()]),
      ],
      createdAt,
      vac: "vac" in over ? over.vac : staffed().vac,
      rotatorSk: adminSk,
    });

  /** The community as the next list read produces it. */
  const reloaded = async () =>
    applyAdoption(community(), await readAdoption(me, idHex)).community;

  /** Serve `first`, adopt it, and hand back the relay's mutable event list. */
  async function adoptFirst(
    first: NostrEvent,
    fold: FoldedControl,
  ): Promise<NostrEvent[]> {
    const events = [first];
    relay = await startMockRelay({ kind: "paged", events });
    pool = new RelayPool();
    expect(
      await watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: true, excluded: false, stranded: false });
    return events;
  }

  it("converges DOWN onto a lower sibling that arrives after the higher one was adopted", async () => {
    const { fold } = staffed();
    const events = await adoptFirst(await fromOwner(high, NOW - 60), fold);
    const before = await reloaded();
    expect(bytesToHex(before.root)).toBe(bytesToHex(high));
    const cutoffBefore = before.heldRoots.find(
      (r) => r.epoch === 1n,
    )!.retiredAt;
    expect(cutoffBefore).toBe(NOW - 60);

    // The lower sibling reaches the relay late, stamped BELOW the cursor the
    // first adoption left there: a Refounder that resumes re-publishes the
    // same events (§3 "Failure and races").
    events.push(await fromAdmin(low, NOW - 90, { controlPk: lowControlPk }));
    expect(
      await watchBaseRekey(before, fold, viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: true, excluded: false, stranded: false });

    const after = await reloaded();
    expect(after.rootEpoch).toBe(epoch);
    expect(bytesToHex(after.root)).toBe(bytesToHex(low));
    // "adopts all the sibling's rotation carries, as if it had adopted it
    // first: its control pair … and its Rotator as the epoch's snapshot
    // authority."
    expect(after.refounder).toBe(admin);
    expect(after.controlPk).toBe(bytesToHex(lowControlPk));
    expect(after.heldRoots[0]).toMatchObject({
      epoch,
      refounder: admin,
      controlPk: bytesToHex(lowControlPk),
    });
    // "A client MAY keep the losing fork's key to read what was sent into it."
    expect(
      after.heldRoots
        .filter((r) => r.epoch === epoch)
        .map((r) => bytesToHex(r.key)),
    ).toEqual([bytesToHex(low), bytesToHex(high)]);
    // The root both stepped off keeps the read cutoff the first adoption put
    // on it: the late sibling's earlier time hides nothing already read.
    expect(after.heldRoots.find((r) => r.epoch === 1n)!.retiredAt).toBe(
      NOW - 60,
    );

    // Settled: the next poll, before or after the reload, changes nothing.
    for (const state of [before, after]) {
      expect(
        await watchBaseRekey(state, fold, viewer, JOINED_MS, { pool }),
      ).toEqual({ adopted: false, excluded: false, stranded: false });
    }
  });

  it("stays on the lower sibling when the HIGHER one arrives late (down-only)", async () => {
    const { fold } = staffed();
    const events = await adoptFirst(await fromAdmin(low, NOW - 60), fold);
    const before = await reloaded();
    const rowBefore = await readAdoption(me, idHex);

    events.push(await fromOwner(high, NOW - 30));
    expect(
      await watchBaseRekey(before, fold, viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
    expect((await readAdoption(me, idHex))?.roots).toEqual(rowBefore?.roots);
    const after = await reloaded();
    expect(bytesToHex(after.root)).toBe(bytesToHex(low));
    expect(after.refounder).toBe(admin);
    expect(after.heldRoots.filter((r) => r.epoch === epoch)).toHaveLength(1);
  });

  it("converges when the LIST already carries the higher sibling", async () => {
    // Another device published the adoption; no row is left here.
    const { fold } = staffed();
    const events: NostrEvent[] = [
      await fromOwner(high, NOW - 60),
      await fromAdmin(low, NOW - 50),
    ];
    relay = await startMockRelay({ kind: "paged", events });
    pool = new RelayPool();
    const listed = community({
      root: high,
      rootEpoch: epoch,
      refounder: rotator,
      heldRoots: [
        { epoch, key: high, refounder: rotator },
        { epoch: 1n, key: root, retiredAt: NOW - 60 },
      ],
    });
    expect(
      await watchBaseRekey(listed, fold, viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: true, excluded: false, stranded: false });
    const { community: after, spent } = applyAdoption(
      listed,
      await readAdoption(me, idHex),
    );
    expect(spent).toBe(false);
    expect(bytesToHex(after.root)).toBe(bytesToHex(low));
    expect(after.refounder).toBe(admin);
    expect(
      after.heldRoots
        .filter((r) => r.epoch === epoch)
        .map((r) => bytesToHex(r.key)),
    ).toEqual([bytesToHex(low), bytesToHex(high)]);
  });

  it("never reopens the retired root's read window for a late sibling", async () => {
    const { fold } = staffed();
    const events = await adoptFirst(await fromOwner(high, NOW - 60), fold);
    const before = await reloaded();
    // The sibling's rumor claims a later time than the rotation adopted.
    events.push(await fromAdmin(low, NOW - 5));
    expect(
      (await watchBaseRekey(before, fold, viewer, JOINED_MS, { pool })).adopted,
    ).toBe(true);
    const after = await reloaded();
    expect(bytesToHex(after.root)).toBe(bytesToHex(low));
    expect(after.heldRoots.find((r) => r.epoch === 1n)!.retiredAt).toBe(
      NOW - 60,
    );
  });

  describe("a late sibling the spec does not prefer changes nothing", () => {
    /** Adopt the owner's higher root, deliver `late`, and expect no change. */
    async function unchanged(
      late: () => Promise<NostrEvent>,
      foldAfter?: FoldedControl,
    ) {
      const { fold } = staffed();
      const events = await adoptFirst(await fromOwner(high, NOW - 60), fold);
      const before = await reloaded();
      const rowBefore = await readAdoption(me, idHex);
      events.push(await late());
      expect(
        await watchBaseRekey(before, foldAfter ?? fold, viewer, JOINED_MS, {
          pool,
        }),
      ).toEqual({ adopted: false, excluded: false, stranded: false });
      const rowAfter = await readAdoption(me, idHex);
      expect(rowAfter?.roots).toEqual(rowBefore?.roots);
      expect(rowAfter?.excludedAtEpoch).toBeUndefined();
      expect(bytesToHex((await reloaded()).root)).toBe(bytesToHex(high));
    }

    it("from a signer the Roster gives no BAN (holding the prior root is not authority)", async () => {
      // §3 Authority: "a removed member still holding the prior root … can
      // construct a perfectly shaped rotation".
      const strangerSk = generateSecretKey();
      await unchanged(() =>
        rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: epoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [
            blobForMe(
              wrappedPlain(new Uint8Array(32), epoch, low),
              ROOT_SCOPE_HEX,
              epoch,
              strangerSk,
            ),
          ],
          createdAt: NOW - 30,
          rotatorSk: strangerSk,
        }),
      );
    });

    it("from a Rotator BANNED since the epoch was adopted", async () => {
      const { fold } = staffed();
      await unchanged(() => fromAdmin(low, NOW - 30), {
        ...fold,
        banned: new Set([admin]),
      });
    });

    it("from a Rotator DEMOTED since: its citation no longer stands (CORD-04 §5)", async () => {
      await unchanged(() => fromAdmin(low, NOW - 30), folded());
    });

    it("citing no Grant at all", async () => {
      await unchanged(() => fromAdmin(low, NOW - 30, { vac: undefined }));
    });

    it("leaving out the owner (the omission rule, §2)", async () => {
      await unchanged(() => fromAdmin(low, NOW - 30, { forOwner: false }));
    });

    it("that does not extend the root both siblings stepped off (§2 continuity)", async () => {
      await unchanged(() => fromAdmin(low, NOW - 30, { prevKey: random32() }));
    });

    it("carrying no blob for us: neither a convergence nor a removal", async () => {
      await unchanged(() => fromAdmin(low, NOW - 30, { forMe: false }));
    });

    it("a replay of the rotation already adopted", async () => {
      await unchanged(() => fromOwner(high, NOW - 10));
    });
  });

  it("settles the held epoch before looking at the next one", async () => {
    // A rotation minted off the losing sibling extends a root the Community
    // did not converge on.
    const { fold } = staffed();
    const events = await adoptFirst(await fromOwner(high, NOW - 60), fold);
    const before = await reloaded();
    const next = random32();
    events.push(
      await fromAdmin(low, NOW - 50),
      await rotationWrap({
        address: baseRekeyGroupKey(high, communityId, 3n),
        scopeIdHex: ROOT_SCOPE_HEX,
        newEpoch: 3n,
        prevEpoch: 2n,
        prevKey: high,
        blobs: [
          blobForMe(
            wrappedPlain(new Uint8Array(32), 3n, next),
            ROOT_SCOPE_HEX,
            3n,
          ),
        ],
        createdAt: NOW - 20,
      }),
    );
    expect(
      (await watchBaseRekey(before, fold, viewer, JOINED_MS, { pool })).adopted,
    ).toBe(true);
    const after = await reloaded();
    expect(after.rootEpoch).toBe(epoch);
    expect(bytesToHex(after.root)).toBe(bytesToHex(low));
    // A poll that still holds the pre-heal community (the reload has not
    // landed) must not step to epoch 3 off the root the heal superseded.
    expect(
      await watchBaseRekey(before, fold, viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
    expect((await reloaded()).rootEpoch).toBe(epoch);
  });

  it("re-reads the held epoch's address in full once per session, then resumes from the cursor", async () => {
    const { fold } = staffed();
    await adoptFirst(await fromOwner(high, NOW - 60), fold);
    const before = await reloaded();
    const heldAddress = address().pk;
    const asks = () =>
      relay!
        .reqFilters()
        .filter((f) => (f.authors as string[]).includes(heldAddress));
    const firstAsks = asks().length;
    await watchBaseRekey(before, fold, viewer, JOINED_MS, { pool });
    await watchBaseRekey(before, fold, viewer, JOINED_MS, { pool });
    const later = asks().slice(firstAsks);
    expect(later[0].since).toBeUndefined();
    expect(later[later.length - 1].since).toBe(NOW - 60);
  });

  it("looks at nothing when no root is held at the epoch below (joined at this one)", async () => {
    const events: NostrEvent[] = [await fromAdmin(low, NOW - 30)];
    relay = await startMockRelay({ kind: "paged", events });
    pool = new RelayPool();
    const { fold } = staffed();
    const joinedHere = community({
      root: high,
      rootEpoch: epoch,
      heldRoots: [{ epoch, key: high }],
    });
    expect(
      await watchBaseRekey(joinedHere, fold, viewer, JOINED_MS, { pool }),
    ).toEqual({ adopted: false, excluded: false, stranded: false });
    expect(await readAdoption(me, idHex)).toBeUndefined();
  });
});

describe("a rotation that left this device out (CORD-06 §2, §3)", () => {
  // What the reader is told (`RekeyWatchResult.leftOut`): a base rotation
  // newer than the root held that this client can't or won't adopt. Positive
  // evidence only: honored, complete, and not adoptable.
  const nextEpoch = 2n;
  const newRoot = random32();
  const address = () => baseRekeyGroupKey(root, communityId, nextEpoch);
  const NOTHING = { adopted: false, excluded: false, stranded: false };
  const mine = (fromSk?: Uint8Array) =>
    blobForMe(
      wrappedPlain(new Uint8Array(32), nextEpoch, newRoot),
      ROOT_SCOPE_HEX,
      nextEpoch,
      fromSk,
    );
  const other = { locator: "ff".repeat(32), wrapped: "x" };
  /** One rotation to epoch 2 on a fresh relay, then one base watch. */
  async function watch(
    over: Partial<Parameters<typeof rotationWrap>[0]>,
    fold: FoldedControl = folded(),
  ) {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [other],
          ...over,
        }),
      ],
    });
    pool = new RelayPool();
    return watchBaseRekey(community(), fold, viewer, JOINED_MS, { pool });
  }

  describe("says so", () => {
    it("when a rotation is refused under the omission rule, even one carrying OUR blob", async () => {
      // §2: "A non-owner base rotation with no blob for the owner, or for a
      // Grant holder its Rotator can't act on with BAN, is neither adopted
      // nor read as a removal by anyone." Clients that don't apply the rule
      // move on; this one stays, and now says why.
      const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 5, {
        viewerRoleless: true,
      });
      expect(await watch({ blobs: [mine()], vac }, fold)).toEqual({
        ...NOTHING,
        leftOut: nextEpoch,
      });
      expect(await readAdoption(me, idHex)).toBeUndefined();
    });

    it("when a complete rotation published after we joined carries no blob for us", async () => {
      // §2: "Only once you hold all n chunks and none contains your locator
      // have you been removed".
      expect(await watch({})).toEqual({
        adopted: false,
        excluded: true,
        stranded: false,
        leftOut: nextEpoch,
      });
    });

    it("on every later poll too, once the exclusion is recorded", async () => {
      expect((await watch({})).excluded).toBe(true);
      expect(
        await watchBaseRekey(community(), folded(), viewer, JOINED_MS, {
          pool,
        }),
      ).toEqual({ ...NOTHING, leftOut: nextEpoch });
    });

    it("when the blob at our locator won't open", async () => {
      // §2: "a blob at your locator that won't open is never a removal". Not
      // a key either: the epoch moved and this device can't follow.
      expect(
        await watch({
          blobs: [
            {
              locator: myLocator(rotator, me, ROOT_SCOPE_HEX, nextEpoch),
              wrapped: "not-a-ciphertext",
            },
          ],
        }),
      ).toEqual({ ...NOTHING, leftOut: nextEpoch });
    });
  });

  describe("says nothing", () => {
    it("while nothing has loaded: no rotation on the relay", async () => {
      relay = await startMockRelay({ kind: "paged", events: [] });
      pool = new RelayPool();
      expect(
        await watchBaseRekey(community(), folded(), viewer, JOINED_MS, {
          pool,
        }),
      ).toEqual(NOTHING);
    });

    it("while no relay has answered at all", async () => {
      expect(
        await watchBaseRekey(
          community({ relays: [] }),
          folded(),
          viewer,
          JOINED_MS,
        ),
      ).toEqual(NOTHING);
    });

    it("while the Control fold still owes an edition: the Roster it judged by may change", async () => {
      // The exclusion itself is recorded as before; only the telling waits.
      expect(
        await watch({}, folded({ incomplete: ["ab".repeat(32)] })),
      ).toEqual({
        adopted: false,
        excluded: true,
        stranded: false,
      });
      const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 5, {
        viewerRoleless: true,
      });
      await db.concordRumors.clear();
      await db.concordAdoptions.clear();
      await _resetRekeyCursorsForTests();
      pool?.close();
      await relay?.close();
      expect(
        await watch(
          { blobs: [mine()], vac },
          { ...fold, incomplete: ["ab".repeat(32)] },
        ),
      ).toEqual(NOTHING);
    });

    it("on an INCOMPLETE rotation with no blob for us (a missing chunk is never a removal, §2)", async () => {
      expect(await watch({ chunk: [1, 2] })).toEqual(NOTHING);
    });

    it("on an incomplete rotation that would be refused under the omission rule", async () => {
      // The owner's blob may sit in the chunk not held yet.
      const { fold, vac } = foldWithGrant(rotator, Permissions.BAN, 5, {
        viewerRoleless: true,
      });
      expect(
        await watch({ blobs: [mine()], vac, chunk: [1, 2] }, fold),
      ).toEqual(NOTHING);
    });

    it("on an incomplete rotation whose blob for us won't open", async () => {
      expect(
        await watch({
          chunk: [1, 2],
          blobs: [
            {
              locator: myLocator(rotator, me, ROOT_SCOPE_HEX, nextEpoch),
              wrapped: "not-a-ciphertext",
            },
          ],
        }),
      ).toEqual(NOTHING);
    });

    it("on a rotation from a signer the Roster gives no BAN (§3 Authority)", async () => {
      const strangerSk = generateSecretKey();
      expect(await watch({ rotatorSk: strangerSk })).toEqual(NOTHING);
    });

    it("on a rotation from a banned Rotator", async () => {
      expect(await watch({}, folded({ banned: new Set([rotator]) }))).toEqual(
        NOTHING,
      );
    });

    it("on a non-owner rotation citing no Grant: it waits (§2, CORD-04 §5)", async () => {
      const { fold } = foldWithGrant(rotator, Permissions.BAN, 5, {
        viewerRoleless: true,
      });
      expect(await watch({}, fold)).toEqual(NOTHING);
    });

    it("on a rotation that does not extend the root we hold (§2 continuity)", async () => {
      expect(await watch({ prevKey: random32() })).toEqual(NOTHING);
    });

    it("on a rotation carrying no blob at all (it removes nobody, §2)", async () => {
      expect(await watch({ blobs: [] })).toEqual(NOTHING);
    });

    it("on a rotation that predates our join: that is the stale-invite strand", async () => {
      expect(await watch({ createdAt: NOW - 7200 })).toEqual({
        adopted: false,
        excluded: false,
        stranded: true,
      });
    });

    it("when the rotation is adopted", async () => {
      expect(await watch({ blobs: [mine()] })).toEqual({
        adopted: true,
        excluded: false,
        stranded: false,
      });
    });

    it("when a sibling is adopted beside one that is refused", async () => {
      // The owner's rotation hands us a key; the admin's leaves the owner out.
      const adminSk = generateSecretKey();
      const { fold, vac } = foldWithGrant(
        getPublicKey(adminSk),
        Permissions.BAN,
        5,
        { viewerRoleless: true },
      );
      const events = [
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [mine()],
        }),
        await rotationWrap({
          address: address(),
          scopeIdHex: ROOT_SCOPE_HEX,
          newEpoch: nextEpoch,
          prevEpoch: 1n,
          prevKey: root,
          blobs: [mine(adminSk)],
          vac,
          rotatorSk: adminSk,
        }),
      ];
      relay = await startMockRelay({ kind: "paged", events });
      pool = new RelayPool();
      const result = await watchBaseRekey(
        community(),
        { ...fold, ownerHex: rotator },
        viewer,
        JOINED_MS,
        { pool },
      );
      expect(result).toEqual({
        adopted: true,
        excluded: false,
        stranded: false,
      });
      expect(result.leftOut).toBeUndefined();
    });
  });
});
