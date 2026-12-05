/**
 * The read-key reader end to end (CORD-03 §5): deliveries served by a local
 * mock relay, opened, judged and kept beside the walk's adoptions, then
 * layered onto the Community so the Channel opens. Throwaway keys, local
 * relay only. The verdict rules themselves are `access-plane-read.test.ts`'s.
 */

import { RelayPool } from "applesauce-relay";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip44,
} from "nostr-tools";
import type { NostrEvent } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { channelsView } from "@/lib/concord/channels";
import type { FoldedControl } from "@/lib/concord/control";
import {
  accessGroupKey,
  bytesToHex,
  channelGroupKey,
  hexToBytes,
  random32,
  recipientLocator,
  type GroupKey,
} from "@/lib/concord/derive";
import { KIND_REKEY, KIND_SEAL_ENCRYPTED } from "@/lib/concord/kinds";
import { buildRumor, sealRumor, wrapSeal } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";
import {
  applyAdoption,
  pruneAdoptions,
  readAdoption,
  writeAdoption,
} from "@/services/concord-adoptions";
import {
  _resetReadKeyMemoForTests,
  owedReadChannels,
  watchReadDeliveries,
} from "@/services/concord-read-keys";
import db from "@/services/db";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";

let relay: MockRelay | undefined;
let pool: RelayPool | undefined;

const root = random32();
const communityId = random32();
const idHex = bytesToHex(communityId);
const channelId = random32();
const channelHex = bytesToHex(channelId);

const ownerSk = generateSecretKey();
const owner = getPublicKey(ownerSk);
const meSk = generateSecretKey();
const me = getPublicKey(meSk);
const holderSk = generateSecretKey();
const holder = getPublicKey(holderSk);
const strangerSk = generateSecretKey();

const EPOCH = 2;
const readKey = random32();
const NOW = Math.floor(Date.now() / 1000);

const VIEW = 1n << 13n;
const HISTORY = 1n << 18n;
/** The reader may read with history; the holder may read; nobody else. */
const permissions = (m: string) =>
  m === me ? VIEW | HISTORY : m === holder ? VIEW : 0n;

const viewer = {
  pubkey: me,
  signer: {
    nip44: {
      decrypt: async (pk: string, ct: string) =>
        nip44.decrypt(ct, nip44.getConversationKey(meSk, pk)),
    },
  },
};

function community(over: Partial<Community> = {}): Community {
  return {
    id: communityId,
    idHex,
    owner,
    ownerSalt: random32(),
    root,
    rootEpoch: 0n,
    heldRoots: [{ epoch: 0n, key: root }],
    privateChannels: [],
    relays: relay ? [relay.url] : [],
    name: "Test",
    ...over,
  };
}

/** A Roles v2 fold defining the Channel private, sealed at `sealedEpoch`. */
function folded(sealedEpoch: number | null = EPOCH): FoldedControl {
  return {
    roster: { roles: [], grants: [] },
    ownerHex: owner,
    channels: new Map([
      [
        channelHex,
        {
          channelIdHex: channelHex,
          name: "",
          isPrivate: true,
          deleted: false,
          metadata: {
            name: "",
            private: true,
            ...(sealedEpoch !== null
              ? { sealedEpoch: String(sealedEpoch) }
              : {}),
          },
        },
      ],
    ]),
    banned: new Set(),
    bannedAt: new Map(),
    pins: new Map(),
    inviteLinks: new Map(),
    heads: new Map(),
    incomplete: [],
    rolesV2: true,
  } as unknown as FoldedControl;
}

async function deliveryWrap(opts: {
  key?: Uint8Array;
  fromSk?: Uint8Array;
  epoch?: number;
  plane?: GroupKey;
  createdAt?: number;
}): Promise<NostrEvent> {
  const fromSk = opts.fromSk ?? holderSk;
  const epoch = opts.epoch ?? EPOCH;
  const plane = opts.plane ?? accessGroupKey(root, channelId, 0);
  const createdAt = opts.createdAt ?? NOW - 60;
  const plain = new Uint8Array(72);
  plain.set(channelId, 0);
  new DataView(plain.buffer).setBigUint64(32, BigInt(epoch));
  plain.set(opts.key ?? readKey, 40);
  const blob = {
    locator: bytesToHex(
      recipientLocator(
        hexToBytes(getPublicKey(fromSk)),
        hexToBytes(me),
        channelId,
        epoch,
      ),
    ),
    wrapped: nip44.encrypt(
      btoa(String.fromCharCode(...plain)),
      nip44.getConversationKey(fromSk, me),
    ),
  };
  const rumor = buildRumor({
    kind: KIND_REKEY,
    content: JSON.stringify([blob]),
    tags: [
      ["scope", channelHex],
      ["newepoch", String(epoch)],
      ["delivery", "access"],
    ],
    pubkey: getPublicKey(fromSk),
    createdAtSecs: createdAt,
    ms: null,
  });
  const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, plane, {
    signEvent: async (t) =>
      finalizeEvent({ ...t, created_at: createdAt }, fromSk),
  });
  const wrapped = wrapSeal(seal, plane);
  return finalizeEvent(
    {
      kind: wrapped.kind,
      content: wrapped.content,
      tags: wrapped.tags,
      created_at: createdAt,
    },
    plane.sk!,
  );
}

const watch = (c = community(), f = folded()) =>
  watchReadDeliveries(c, f, viewer, new Map(), {
    pool,
    overrides: { permissions },
  });

beforeEach(async () => {
  _resetReadKeyMemoForTests();
  await db.concordAdoptions.clear();
  await db.concordCommunities.clear();
  // Keys are kept only for a Community in the list.
  await db.concordCommunities.put({
    pubkey: me,
    idHex,
  } as unknown as Parameters<typeof db.concordCommunities.put>[0]);
});

afterEach(async () => {
  pool?.close();
  pool = undefined;
  await relay?.close();
  relay = undefined;
});

describe("watchReadDeliveries", () => {
  it("adopts the key of a Private Channel this reader was never handed, and the Channel opens", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [await deliveryWrap({})],
    });
    pool = new RelayPool();
    // Epoch 1's history is still owed: this reader holds READ_MESSAGE_HISTORY.
    expect(await watch()).toEqual({ adopted: true, owed: true });

    const row = await readAdoption(me, idHex);
    expect(row?.channels).toEqual([
      {
        idHex: channelHex,
        epoch: String(EPOCH),
        key: bytesToHex(readKey),
        priors: [],
      },
    ]);
    // Layered on the list entry, the Channel is readable at its address.
    const c = applyAdoption(community(), row).community;
    const view = channelsView(c, folded());
    expect(view.map((ch) => ch.idHex)).toEqual([channelHex]);
    expect(view[0].current?.group.pk).toBe(
      channelGroupKey(readKey, channelId, BigInt(EPOCH)).pk,
    );

    // Held now: a reader without READ_MESSAGE_HISTORY looks for nothing
    // more ("history starts where access did"), so asks no relay.
    const reqs = relay.reqCount();
    expect(
      await watchReadDeliveries(c, folded(), viewer, new Map(), {
        pool,
        overrides: {
          permissions: (m) => (m === me ? VIEW : permissions(m)),
        },
      }),
    ).toEqual({ adopted: false, owed: false });
    expect(relay.reqCount()).toBe(reqs);
  });

  it("keeps nothing from a stranger, another plane, a far epoch or a stale one", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        // Someone the fold doesn't let hold the Channel.
        await deliveryWrap({ fromSk: strangerSk, key: random32() }),
        // The right key on another root epoch's plane.
        await deliveryWrap({ plane: accessGroupKey(root, channelId, 1) }),
        // Two past the sealed edition: beyond "the one after".
        await deliveryWrap({ epoch: EPOCH + 2, key: random32() }),
        // Below the sealed edition's epoch.
        await deliveryWrap({ epoch: EPOCH - 1, key: random32() }),
      ],
    });
    pool = new RelayPool();
    expect(await watch()).toEqual({ adopted: false, owed: true });
    expect(await readAdoption(me, idHex)).toBeUndefined();
  });

  it("asks the signer nothing for a delivery from someone who could never serve", async () => {
    const wraps: NostrEvent[] = [];
    for (let i = 0; i < 10; i++) {
      wraps.push(await deliveryWrap({ fromSk: generateSecretKey() }));
    }
    relay = await startMockRelay({ kind: "paged", events: wraps });
    pool = new RelayPool();
    const decrypt = vi.fn(viewer.signer.nip44.decrypt);
    const result = await watchReadDeliveries(
      community(),
      folded(),
      { pubkey: me, signer: { nip44: { decrypt } } },
      new Map(),
      { pool, overrides: { permissions } },
    );
    expect(result.adopted).toBe(false);
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("steps a held key forward, retaining the one it stepped off as a prior", async () => {
    const oldKey = random32();
    relay = await startMockRelay({
      kind: "paged",
      events: [await deliveryWrap({ createdAt: NOW - 30 })],
    });
    pool = new RelayPool();
    const passStart = Math.floor(Date.now() / 1000);
    const held = community({
      privateChannels: [
        { id: channelId, key: oldKey, epoch: BigInt(EPOCH - 1), name: "x" },
      ],
    });
    expect(await watch(held)).toEqual({ adopted: true, owed: false });
    const row = await readAdoption(me, idHex);
    expect(row?.channels[0]).toMatchObject({
      idHex: channelHex,
      epoch: String(EPOCH),
      key: bytesToHex(readKey),
      priors: [{ epoch: String(EPOCH - 1), key: bytesToHex(oldKey) }],
    });
    // Retired no earlier than this reader learned of the step: the local
    // clock, never the deliverer's word.
    expect(row!.channels[0].priors![0].retiredAt).toBeGreaterThanOrEqual(
      passStart,
    );
    const c = applyAdoption(held, row).community;
    expect(c.privateChannels[0].epoch).toBe(BigInt(EPOCH));
    expect(c.privateChannels[0].priors?.map((p) => p.epoch)).toEqual([
      BigInt(EPOCH - 1),
    ]);
  });

  it("lets no deliverer date the held key's retirement: a backdated delivery hides no history (review)", async () => {
    const oldKey = random32();
    relay = await startMockRelay({
      kind: "paged",
      // The deliverer writes its own `created_at`: here, the epoch's dawn.
      events: [await deliveryWrap({ createdAt: 1 })],
    });
    pool = new RelayPool();
    const passStart = Math.floor(Date.now() / 1000);
    const held = community({
      privateChannels: [
        { id: channelId, key: oldKey, epoch: BigInt(EPOCH - 1), name: "x" },
      ],
    });
    expect((await watch(held)).adopted).toBe(true);
    const row = await readAdoption(me, idHex);
    const prior = row!.channels[0].priors![0];
    expect(prior.retiredAt).toBeGreaterThanOrEqual(passStart);
    // So a message sealed under the held key ten seconds ago still reads.
    const c = applyAdoption(held, row).community;
    const stream = channelsView(c, folded())
      .find((ch) => ch.idHex === channelHex)!
      .streams.find((st) => st.epoch === BigInt(EPOCH - 1))!;
    expect(stream.retiredAt).toBeGreaterThan(NOW - 10);
  });

  it("asks the signer once per wrap, even when the blob doesn't open (review)", async () => {
    // A deliverer the fold lets hold the Channel, with garbage at our locator.
    const wrap = await deliveryWrap({});
    const decrypt = vi.fn(async () => {
      throw new Error("rejected");
    });
    relay = await startMockRelay({ kind: "paged", events: [wrap] });
    pool = new RelayPool();
    const v = { pubkey: me, signer: { nip44: { decrypt } } };
    const run = () =>
      watchReadDeliveries(community(), folded(), v, new Map(), {
        pool,
        overrides: { permissions },
      });
    await run();
    await run();
    expect(decrypt).toHaveBeenCalledTimes(1);
  });

  it("lets no forged carrier claiming a genuine wrap's id poison the memo for it", async () => {
    const genuine = await deliveryWrap({});
    // An access plane's wrap signature is not checked (any member derives
    // the plane key), so a carrier can claim any id. This one claims the
    // genuine wrap's id around another delivery that reaches the signer and
    // is refused there; that refusal must not stand for the genuine wrap.
    const other = await deliveryWrap({ createdAt: NOW - 120 });
    const forged = { ...other, id: genuine.id };
    let calls = 0;
    const decrypt = vi.fn(async (pk: string, ct: string) => {
      if (calls++ === 0) throw new Error("rejected");
      return viewer.signer.nip44.decrypt(pk, ct);
    });
    const v = { pubkey: me, signer: { nip44: { decrypt } } };
    const run = () =>
      watchReadDeliveries(community(), folded(), v, new Map(), {
        pool,
        overrides: { permissions },
      });
    relay = await startMockRelay({ kind: "paged", events: [forged] });
    pool = new RelayPool();
    expect((await run()).adopted).toBe(false);
    expect(decrypt).toHaveBeenCalledTimes(1);
    pool.close();
    await relay.close();

    relay = await startMockRelay({ kind: "paged", events: [genuine] });
    pool = new RelayPool();
    expect((await run()).adopted).toBe(true);
    expect(decrypt).toHaveBeenCalledTimes(2);
    expect((await readAdoption(me, idHex))?.channels?.[0]?.key).toBe(
      bytesToHex(readKey),
    );
  });

  it("spends at most 8 signer round-trips per Channel per pass (review)", async () => {
    const wraps: NostrEvent[] = [];
    for (let i = 0; i < 12; i++) {
      wraps.push(await deliveryWrap({ createdAt: NOW - 100 - i }));
    }
    const decrypt = vi.fn(async () => "not a blob");
    relay = await startMockRelay({ kind: "paged", events: wraps });
    pool = new RelayPool();
    const v = { pubkey: me, signer: { nip44: { decrypt } } };
    const run = () =>
      watchReadDeliveries(community(), folded(), v, new Map(), {
        pool,
        overrides: { permissions },
      });
    await run();
    expect(decrypt).toHaveBeenCalledTimes(8);
    // The rest wait for the next pass, and nothing is asked twice.
    await run();
    expect(decrypt).toHaveBeenCalledTimes(12);
  });

  it("is owed nothing without a sealed epoch, without Roles v2, or once cut at that epoch", async () => {
    const c = community();
    expect(
      owedReadChannels(c, folded(null), me, new Map(), [], {
        permissions,
      }),
    ).toEqual([]);
    expect(
      owedReadChannels(
        c,
        { ...folded(), rolesV2: undefined } as unknown as FoldedControl,
        me,
        new Map(),
      ),
    ).toEqual([]);
    expect(
      owedReadChannels(
        c,
        folded(),
        me,
        new Map(),
        [{ idHex: channelHex, epoch: String(EPOCH) }],
        { permissions },
      ),
    ).toEqual([]);
    // A reader without READ_MESSAGE_HISTORY asks for nothing.
    expect(
      owedReadChannels(c, folded(), me, new Map(), [], {
        permissions: () => VIEW,
      }),
    ).toEqual([]);
  });

  it("writes nothing for a Community no longer in the list, and a leave drops what it held", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [await deliveryWrap({})],
    });
    pool = new RelayPool();
    await db.concordCommunities.clear();
    expect((await watch()).adopted).toBe(false);
    expect(await readAdoption(me, idHex)).toBeUndefined();

    // Held, then the Community leaves the list.
    await writeAdoption(me, idHex, {
      channels: [{ idHex: channelHex, epoch: "2", key: bytesToHex(readKey) }],
    });
    await pruneAdoptions(me, new Set([idHex]));
    expect(await readAdoption(me, idHex)).toBeDefined();
    await pruneAdoptions(me, new Set());
    expect(await readAdoption(me, idHex)).toBeUndefined();
  });
});
