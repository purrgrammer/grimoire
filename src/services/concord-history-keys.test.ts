/**
 * Read-only history from the access plane end to end (CORD-03 §5 Read
 * Message History): deliveries served by a local mock relay, judged, kept as
 * address + conversation key, layered onto the Channel as streams that open
 * its past and can sign nothing. Throwaway keys, local relay only.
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

import { deliveryScopeId } from "@/lib/concord/access-plane";
import { channelsView, communityKeyStamp } from "@/lib/concord/channels";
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
import {
  KIND_MESSAGE,
  KIND_REKEY,
  KIND_SEAL_ENCRYPTED,
} from "@/lib/concord/kinds";
import {
  buildRumor,
  channelBindingTags,
  openWrap,
  sealRumor,
  wrapSeal,
} from "@/lib/concord/stream";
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
  storeReadKey,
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

/** The Channel's keys by epoch; the reader holds epoch 3 only. */
const keys = [random32(), random32(), random32(), random32()];
const plane = (e: number) =>
  channelGroupKey(keys[e], channelId, BigInt(e)) as GroupKey;
const HELD = 3;
const NOW = Math.floor(Date.now() / 1000);

const VIEW = 1n << 13n;
const HISTORY = 1n << 18n;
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
    privateChannels: [
      { id: channelId, key: keys[HELD], epoch: BigInt(HELD), name: "vault" },
    ],
    relays: relay ? [relay.url] : [],
    name: "Test",
    ...over,
  };
}

function folded(): FoldedControl {
  return {
    roster: { roles: [], grants: [] },
    ownerHex: owner,
    channels: new Map([
      [
        channelHex,
        {
          channelIdHex: channelHex,
          name: "vault",
          isPrivate: true,
          deleted: false,
          metadata: { name: "vault", private: true, sealedEpoch: String(HELD) },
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

async function historyWrap(opts: {
  epoch: number;
  fromSk?: Uint8Array;
  address?: string;
}): Promise<NostrEvent> {
  const fromSk = opts.fromSk ?? holderSk;
  const scope = deliveryScopeId(channelHex, "history");
  const access = accessGroupKey(root, channelId, 0);
  const createdAt = NOW - 60 - opts.epoch;
  const plain = new Uint8Array(104);
  plain.set(scope, 0);
  new DataView(plain.buffer).setBigUint64(32, BigInt(opts.epoch));
  plain.set(hexToBytes(opts.address ?? plane(opts.epoch).pk), 40);
  plain.set(plane(opts.epoch).convKey, 72);
  const blob = {
    locator: bytesToHex(
      recipientLocator(
        hexToBytes(getPublicKey(fromSk)),
        hexToBytes(me),
        scope,
        opts.epoch,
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
      ["scope", bytesToHex(scope)],
      ["newepoch", String(opts.epoch)],
      ["delivery", "history"],
    ],
    pubkey: getPublicKey(fromSk),
    createdAtSecs: createdAt,
    ms: null,
  });
  const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, access, {
    signEvent: async (t) =>
      finalizeEvent({ ...t, created_at: createdAt }, fromSk),
  });
  const w = wrapSeal(seal, access);
  return finalizeEvent(
    { kind: w.kind, content: w.content, tags: w.tags, created_at: createdAt },
    access.sk!,
  );
}

const watch = (c = community(), perms = permissions) =>
  watchReadDeliveries(c, folded(), viewer, new Map(), {
    pool,
    overrides: { permissions: perms },
  });

beforeEach(async () => {
  _resetReadKeyMemoForTests();
  await db.concordAdoptions.clear();
  await db.concordCommunities.clear();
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

describe("read-only history (CORD-03 §5)", () => {
  it("keeps earlier epochs as address + conversation key, and the Channel reads its past with no secret", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await historyWrap({ epoch: 1 }),
        await historyWrap({ epoch: 2 }),
      ],
    });
    pool = new RelayPool();
    const before = communityKeyStamp(community());
    expect(await watch()).toEqual({ adopted: true, owed: true });

    const row = await readAdoption(me, idHex);
    expect(row?.history?.map((h) => [h.epoch, h.address]).sort()).toEqual([
      ["1", plane(1).pk],
      ["2", plane(2).pk],
    ]);
    // Nothing that could sign: no `key`, no `secret`, no `sk`.
    for (const h of row!.history!) {
      expect(Object.keys(h).sort()).toEqual([
        "address",
        "convKey",
        "deliverer",
        "epoch",
        "idHex",
        "retiredAt",
      ]);
      expect(h.retiredAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
    }

    const c = applyAdoption(community(), row).community;
    // The open window re-points (communityKeyStamp moves).
    expect(communityKeyStamp(c)).not.toBe(before);
    const ch = channelsView(c, folded())[0];
    // Writes still go to the held key, never a history plane.
    expect(ch.current.epoch).toBe(BigInt(HELD));
    expect(ch.current.group.sk).toBeDefined();
    const past = ch.streams.filter((s) => s.readOnly);
    expect(past.map((s) => s.epoch).sort()).toEqual([1n, 2n]);
    for (const s of past) expect(s.group.sk).toBeUndefined();

    // A message sealed at epoch 1 opens at its history stream.
    const authorSk = generateSecretKey();
    const rumor = buildRumor({
      kind: KIND_MESSAGE,
      content: "from before you arrived",
      tags: channelBindingTags(channelHex, 1n),
      pubkey: getPublicKey(authorSk),
      ms: (NOW - 3600) * 1000,
    });
    const wrap = wrapSeal(
      await sealRumor(rumor, KIND_SEAL_ENCRYPTED, plane(1), {
        signEvent: async (t) => finalizeEvent(t, authorSk),
      }),
      plane(1),
    );
    const stream = past.find((s) => s.epoch === 1n)!;
    expect(openWrap(wrap, stream.group).content).toBe(
      "from before you arrived",
    );

    // Each epoch has one plane: it is still looked for (another holder may
    // answer), but a deliverer already kept costs the signer nothing.
    _resetReadKeyMemoForTests();
    const decrypt = vi.fn(viewer.signer.nip44.decrypt);
    expect(
      await watchReadDeliveries(
        c,
        folded(),
        { pubkey: me, signer: { nip44: { decrypt } } },
        new Map(),
        { pool, overrides: { permissions } },
      ),
    ).toEqual({ adopted: false, owed: true });
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("takes none from a deliverer the fold doesn't entitle, and asks the signer nothing for it", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [await historyWrap({ epoch: 2, fromSk: strangerSk })],
    });
    pool = new RelayPool();
    const decrypt = vi.fn(viewer.signer.nip44.decrypt);
    const r = await watchReadDeliveries(
      community(),
      folded(),
      { pubkey: me, signer: { nip44: { decrypt } } },
      new Map(),
      { pool, overrides: { permissions } },
    );
    expect(r).toEqual({ adopted: false, owed: true });
    expect(decrypt).not.toHaveBeenCalled();
    expect((await readAdoption(me, idHex))?.history).toBeUndefined();
  });

  it("looks for nothing without READ_MESSAGE_HISTORY", async () => {
    expect(
      owedReadChannels(community(), folded(), me, new Map(), [], {
        permissions: (m) => (m === me ? VIEW : VIEW),
      }),
    ).toEqual([]);
  });

  it("never asks for an epoch it reads by a key, and keeps no history there", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [await historyWrap({ epoch: 2 })],
    });
    pool = new RelayPool();
    const withPrior = community({
      privateChannels: [
        {
          id: channelId,
          key: keys[HELD],
          epoch: BigInt(HELD),
          name: "vault",
          priors: [{ key: keys[2], epoch: 2n, retiredAt: NOW - 500 }],
        },
      ],
    });
    const owed = owedReadChannels(withPrior, folded(), me, new Map(), [], {
      permissions,
    });
    expect(owed[0].missingHistory).toEqual([1]);
    expect((await watch(withPrior)).adopted).toBe(false);
    expect((await readAdoption(me, idHex))?.history).toBeUndefined();
  });

  it("retires an earlier epoch no later than a later epoch it holds", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [await historyWrap({ epoch: 1 })],
    });
    pool = new RelayPool();
    const withPrior = community({
      privateChannels: [
        {
          id: channelId,
          key: keys[HELD],
          epoch: BigInt(HELD),
          name: "vault",
          priors: [{ key: keys[2], epoch: 2n, retiredAt: NOW - 500 }],
        },
      ],
    });
    expect((await watch(withPrior)).adopted).toBe(true);
    const h = (await readAdoption(me, idHex))!.history![0];
    expect(h.epoch).toBe("1");
    expect(h.retiredAt).toBe(NOW - 500);
  });

  it("survives the walk's and a read key's writes, and leaves with the Community", async () => {
    await writeAdoption(me, idHex, {
      history: [
        {
          idHex: channelHex,
          epoch: "1",
          address: plane(1).pk,
          convKey: bytesToHex(plane(1).convKey),
        },
      ],
    });
    // The rekey walk writes channels and cuts only.
    await writeAdoption(me, idHex, { channels: [], cuts: [] });
    expect((await readAdoption(me, idHex))?.history).toHaveLength(1);
    // A delivered read key rewrites the row.
    await storeReadKey(me, community(), {
      channelIdHex: channelHex,
      epoch: HELD + 1,
      key: random32(),
      deliverer: holder,
      deliveredAt: NOW,
    });
    expect((await readAdoption(me, idHex))?.history).toHaveLength(1);
    await pruneAdoptions(me, new Set());
    expect(await readAdoption(me, idHex)).toBeUndefined();
  });

  it("routes no history address another plane uses: a writer address, another Channel's (review)", () => {
    const other = random32();
    const otherKey = random32();
    const otherPlane = channelGroupKey(otherKey, other, 1n);
    const writerPk = getPublicKey(generateSecretKey());
    const c = community({
      privateChannels: [
        {
          id: channelId,
          key: keys[HELD],
          epoch: BigInt(HELD),
          name: "vault",
          history: [
            // Collides with another Channel's plane.
            { epoch: 1n, address: otherPlane.pk, convKey: random32() },
            // Collides with this Channel's own writer address.
            { epoch: 2n, address: writerPk, convKey: random32() },
          ],
        },
        { id: other, key: otherKey, epoch: 1n, name: "other" },
      ],
    });
    const f = folded();
    (f as { writers?: unknown }).writers = new Map([
      [
        channelHex,
        {
          windows: [
            {
              epoch: 1,
              writer: writerPk,
              from: 0,
              root: 0,
              stops: new Map(),
            },
          ],
          openWindows: [],
          active: {
            epoch: 1,
            writer: writerPk,
            root: 0,
            locked: false,
            by: owner,
          },
        },
      ],
    ]);
    const view = channelsView(c, f);
    const vault = view.find((ch) => ch.idHex === channelHex)!;
    expect(vault.streams.filter((s) => s.readOnly)).toEqual([]);
    // The other Channel keeps its own plane.
    const o = view.find((ch) => ch.idHex === bytesToHex(other))!;
    expect(o.current.group.pk).toBe(otherPlane.pk);
  });

  it("keeps one candidate per deliverer for an epoch, so a first junk entry hides nothing (review)", async () => {
    const junk = getPublicKey(generateSecretKey());
    relay = await startMockRelay({
      kind: "paged",
      events: [
        // An entitled member's junk, dated to arrive first.
        await historyWrap({ epoch: 1, address: junk }),
        await historyWrap({ epoch: 1, fromSk: ownerSk }),
        await historyWrap({ epoch: 2 }),
      ],
    });
    pool = new RelayPool();
    expect((await watch()).adopted).toBe(true);
    const row = await readAdoption(me, idHex);
    const at1 = row!.history!.filter((h) => h.epoch === "1");
    expect(at1.map((h) => h.address).sort()).toEqual(
      [junk, plane(1).pk].sort(),
    );
    const c = applyAdoption(community(), row).community;
    const pks = channelsView(c, folded())[0]
      .streams.filter((s) => s.readOnly)
      .map((s) => s.group.pk);
    expect(pks).toContain(plane(1).pk);
  });

  it("keeps looking for an epoch with one candidate: a later honest delivery joins it (review)", async () => {
    const junk = getPublicKey(generateSecretKey());
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await historyWrap({ epoch: 1, address: junk }),
        await historyWrap({ epoch: 2 }),
      ],
    });
    pool = new RelayPool();
    expect((await watch()).adopted).toBe(true);
    pool.close();
    await relay.close();
    // The owner comes online later.
    relay = await startMockRelay({
      kind: "paged",
      events: [await historyWrap({ epoch: 1, fromSk: ownerSk })],
    });
    pool = new RelayPool();
    const c = applyAdoption(
      community({ relays: [relay.url] }),
      await readAdoption(me, idHex),
    ).community;
    expect((await watch(c)).adopted).toBe(true);
    const at1 = (await readAdoption(me, idHex))!.history!.filter(
      (h) => h.epoch === "1",
    );
    expect(at1.map((h) => h.address).sort()).toEqual(
      [junk, plane(1).pk].sort(),
    );
  });

  it("says unsettled while the fold can't resolve this reader's permissions (app capture)", async () => {
    relay = await startMockRelay({ kind: "paged", events: [] });
    pool = new RelayPool();
    const r = await watch(
      community(),
      (() => undefined) as unknown as typeof permissions,
    );
    expect(r).toEqual({ adopted: false, owed: false, unsettled: true });
  });

  it("is dropped with a Channel a rotation cut this reader from", () => {
    const row = {
      pubkey: me,
      idHex,
      roots: [],
      channels: [],
      cuts: [{ idHex: channelHex, epoch: String(HELD + 1) }],
      history: [
        {
          idHex: channelHex,
          epoch: "1",
          address: plane(1).pk,
          convKey: bytesToHex(plane(1).convKey),
        },
      ],
      updatedAt: 0,
    };
    const c = applyAdoption(community(), row).community;
    expect(c.privateChannels).toEqual([]);
    expect(channelsView(c, folded())).toEqual([]);
  });
});
