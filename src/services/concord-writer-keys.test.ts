/**
 * The access-plane reader end to end (CORD-03 §1, §5): deliveries served by
 * a local mock relay, opened, judged and kept. Throwaway keys, local relay
 * only. The verdict rules themselves are `access-plane.test.ts`'s.
 */

import { RelayPool } from "applesauce-relay";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip44,
} from "nostr-tools";
import type { NostrEvent } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { schnorr } from "@noble/curves/secp256k1.js";

import { deliveryScopeId } from "@/lib/concord/access-plane";
import { communityKeyStamp } from "@/lib/concord/channels";
import type { FoldedControl } from "@/lib/concord/control";
import {
  accessGroupKey,
  bytesToHex,
  hexToBytes,
  random32,
  recipientLocator,
  writerGroupKey,
  type GroupKey,
} from "@/lib/concord/derive";
import { KIND_REKEY, KIND_SEAL_ENCRYPTED } from "@/lib/concord/kinds";
import { buildRumor, sealRumor, wrapSeal } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";
import { writerCertificateId, type WritersView } from "@/lib/concord/writers";
import { wireKey } from "@/hooks/useConcordWire";
import {
  clearWriterKeys,
  _resetWriterKeyMemoForTests,
  owedWriterChannels,
  pruneWriterKeys,
  readWriterKeys,
  subscribeWriterKeys,
  watchWriterDeliveries,
} from "@/services/concord-writer-keys";
import db from "@/services/db";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";

let relay: MockRelay | undefined;
let pool: RelayPool | undefined;

const root = random32();
const communityId = random32();
const idHex = bytesToHex(communityId);
const channelId = random32();
const channelHex = bytesToHex(channelId);

/** The reader: the Community's owner, so the Roster always lets it post. */
const meSk = generateSecretKey();
const me = getPublicKey(meSk);
const minterSk = generateSecretKey();
const minter = getPublicKey(minterSk);
const strangerSk = generateSecretKey();
const certifierSk = generateSecretKey();
const certifier = bytesToHex(schnorr.getPublicKey(certifierSk));

const EPOCH = 1;
const writerSecret = random32();
const writer = writerGroupKey(writerSecret, channelId, EPOCH).pk;
const NOW = Math.floor(Date.now() / 1000);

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
    owner: me,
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

function ledger(): WritersView {
  return {
    windows: [
      {
        epoch: EPOCH,
        writer,
        from: (NOW - 120) * 1000,
        root: 0,
        certifier,
        stops: new Map(),
      },
    ],
    openWindows: [{ from: 0, to: (NOW - 120) * 1000 }],
    active: { epoch: EPOCH, writer, root: 0, locked: false, by: minter },
  };
}

function folded(writers = new Map([[channelHex, ledger()]])): FoldedControl {
  return {
    roster: { roles: [], grants: [] },
    ownerHex: me,
    channels: new Map(),
    banned: new Set(),
    bannedAt: new Map(),
    pins: new Map(),
    inviteLinks: new Map(),
    heads: new Map(),
    incomplete: [],
    writers,
  } as unknown as FoldedControl;
}

function blobFor(
  fromSk: Uint8Array,
  kind: "writer" | "certifier",
  secret: Uint8Array,
) {
  const plain = new Uint8Array(72);
  plain.set(deliveryScopeId(channelHex, kind), 0);
  new DataView(plain.buffer).setBigUint64(32, BigInt(EPOCH));
  plain.set(secret, 40);
  return {
    locator: bytesToHex(
      recipientLocator(
        hexToBytes(getPublicKey(fromSk)),
        hexToBytes(me),
        deliveryScopeId(channelHex, kind),
        EPOCH,
      ),
    ),
    wrapped: nip44.encrypt(
      btoa(String.fromCharCode(...plain)),
      nip44.getConversationKey(fromSk, me),
    ),
  };
}

async function deliveryWrap(opts: {
  kind: "writer" | "certifier";
  secret: Uint8Array;
  fromSk?: Uint8Array;
  claims?: string;
  tags?: string[][];
  plane?: GroupKey;
}): Promise<NostrEvent> {
  const fromSk = opts.fromSk ?? minterSk;
  const plane = opts.plane ?? accessGroupKey(root, channelId, 0);
  const createdAt = NOW - 60;
  const rumor = buildRumor({
    kind: KIND_REKEY,
    content: JSON.stringify([blobFor(fromSk, opts.kind, opts.secret)]),
    tags: [
      ["scope", bytesToHex(deliveryScopeId(channelHex, opts.kind))],
      ["newepoch", String(EPOCH)],
      ["delivery", "access"],
      ["writer", opts.claims ?? (opts.kind === "writer" ? writer : certifier)],
      ...(opts.tags ?? []),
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

const myCert = () =>
  bytesToHex(
    schnorr.sign(
      hexToBytes(writerCertificateId(idHex, channelHex, EPOCH, me, certifier)),
      certifierSk,
    ),
  );

beforeEach(async () => {
  _resetWriterKeyMemoForTests();
  await db.concordWriterKeys.clear();
  await db.concordCommunities.clear();
  // The reader holds the Community: keys are kept only for one in the list.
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

describe("watchWriterDeliveries", () => {
  it("adopts the live writer and certifier secrets from the access plane, and rings", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await deliveryWrap({
          kind: "writer",
          secret: writerSecret,
          tags: [["cert", me, myCert()]],
        }),
        await deliveryWrap({ kind: "certifier", secret: certifierSk }),
      ],
    });
    pool = new RelayPool();
    let rang = 0;
    const off = subscribeWriterKeys(() => rang++);

    const result = await watchWriterDeliveries(
      community(),
      folded(),
      viewer,
      new Map(),
      { pool },
    );
    off();
    expect(result).toEqual({ adopted: true, owed: false });
    expect(rang).toBeGreaterThan(0);
    const held = await readWriterKeys(me, idHex);
    const w = held.find((k) => k.kind === "writer");
    const c = held.find((k) => k.kind === "certifier");
    expect(w).toMatchObject({ epoch: EPOCH, pubkey: writer });
    expect(bytesToHex(w!.secret)).toBe(bytesToHex(writerSecret));
    expect(w!.certificate).toMatch(/^[0-9a-f]{128}$/);
    expect(c).toMatchObject({ epoch: EPOCH, pubkey: certifier });
    expect(bytesToHex(c!.secret)).toBe(bytesToHex(certifierSk));

    // Held in full: the next pass asks no relay.
    const reqs = relay.reqCount();
    expect(
      await watchWriterDeliveries(community(), folded(), viewer, new Map(), {
        pool,
      }),
    ).toEqual({ adopted: false, owed: false });
    expect(relay.reqCount()).toBe(reqs);
  });

  it("keeps nothing from a forged secret, a stranger, or another plane", async () => {
    const forged = random32();
    relay = await startMockRelay({
      kind: "paged",
      events: [
        // Claims the forged secret's own address: it still isn't the ledger's.
        await deliveryWrap({
          kind: "writer",
          secret: forged,
          claims: writerGroupKey(forged, channelId, EPOCH).pk,
        }),
        // The right secret, from someone neither minter nor manager.
        await deliveryWrap({
          kind: "writer",
          secret: writerSecret,
          fromSk: strangerSk,
        }),
        // The right secret on another root epoch's plane.
        await deliveryWrap({
          kind: "writer",
          secret: writerSecret,
          plane: accessGroupKey(root, channelId, 1),
        }),
      ],
    });
    pool = new RelayPool();
    const result = await watchWriterDeliveries(
      community(),
      folded(),
      viewer,
      new Map(),
      { pool },
    );
    expect(result).toEqual({ adopted: false, owed: true });
    expect(await readWriterKeys(me, idHex)).toEqual([]);
  });

  it("asks for nothing where no ledger moves posts away", async () => {
    relay = await startMockRelay({ kind: "paged", events: [] });
    pool = new RelayPool();
    expect(
      await watchWriterDeliveries(
        community(),
        folded(new Map()),
        viewer,
        new Map(),
        {
          pool,
        },
      ),
    ).toEqual({ adopted: false, owed: false });
    expect(relay.reqCount()).toBe(0);
  });
});

describe("review fixes", () => {
  it("asks the signer to decrypt nothing from a deliverer who could never serve", async () => {
    const wraps: NostrEvent[] = [];
    for (let i = 0; i < 20; i++) {
      wraps.push(
        await deliveryWrap({
          kind: "writer",
          secret: writerSecret,
          fromSk: generateSecretKey(),
        }),
      );
    }
    relay = await startMockRelay({ kind: "paged", events: wraps });
    pool = new RelayPool();
    let decrypts = 0;
    const counting = {
      pubkey: me,
      signer: {
        nip44: {
          decrypt: async (pk: string, ct: string) => {
            decrypts++;
            return viewer.signer.nip44.decrypt(pk, ct);
          },
        },
      },
    };
    await watchWriterDeliveries(community(), folded(), counting, new Map(), {
      pool,
    });
    expect(decrypts).toBe(0);
  });

  it("decrypts a wrap once a session, not on every poll", async () => {
    // From the minter, but carrying no certificate: refused for a poster,
    // and the same refusal every time.
    const other = getPublicKey(generateSecretKey());
    relay = await startMockRelay({
      kind: "paged",
      events: [await deliveryWrap({ kind: "writer", secret: writerSecret })],
    });
    pool = new RelayPool();
    let decrypts = 0;
    const counting = {
      pubkey: me,
      signer: {
        nip44: {
          decrypt: async (pk: string, ct: string) => {
            decrypts++;
            return viewer.signer.nip44.decrypt(pk, ct);
          },
        },
      },
    };
    // A non-owner fold where the reader is a manager with no certifier yet:
    // the bare writer key is kept, the certifier stays owed.
    void other;
    const f = folded();
    for (let i = 0; i < 3; i++) {
      await watchWriterDeliveries(community(), f, counting, new Map(), {
        pool,
      });
    }
    expect(decrypts).toBe(1);
  });

  it("asks the signer once per wrap across polls, even when the decrypt is refused or fails", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [await deliveryWrap({ kind: "writer", secret: writerSecret })],
    });
    pool = new RelayPool();
    let decrypts = 0;
    // A NIP-07 prompt turned down, a NIP-46 bunker timing out: the signer
    // throws. Re-asking every two-minute poll is a prompt loop.
    const refusing = {
      pubkey: me,
      signer: {
        nip44: {
          decrypt: async (): Promise<string> => {
            decrypts++;
            throw new Error("user rejected");
          },
        },
      },
    };
    const f = folded();
    for (let i = 0; i < 3; i++) {
      await watchWriterDeliveries(community(), f, refusing, new Map(), {
        pool,
      });
    }
    expect(decrypts).toBe(1);
    expect(await readWriterKeys(me, idHex)).toEqual([]);
  });

  it("still opens a genuinely new delivery after one was refused", async () => {
    const first = await deliveryWrap({ kind: "writer", secret: writerSecret });
    relay = await startMockRelay({ kind: "paged", events: [first] });
    pool = new RelayPool();
    let decrypts = 0;
    let refuse = true;
    const signer = {
      pubkey: me,
      signer: {
        nip44: {
          decrypt: async (pk: string, ct: string) => {
            decrypts++;
            if (refuse) throw new Error("user rejected");
            return viewer.signer.nip44.decrypt(pk, ct);
          },
        },
      },
    };
    const f = folded();
    await watchWriterDeliveries(community(), f, signer, new Map(), { pool });
    expect(decrypts).toBe(1);
    pool.close();
    await relay.close();

    // The deliverer serves again: a fresh wrap, a fresh rumor.
    refuse = false;
    relay = await startMockRelay({
      kind: "paged",
      events: [
        first,
        await deliveryWrap({
          kind: "writer",
          secret: writerSecret,
          tags: [["nonce", "2"]],
        }),
      ],
    });
    pool = new RelayPool();
    await watchWriterDeliveries(community(), f, signer, new Map(), { pool });
    expect(decrypts).toBe(2);
    expect((await readWriterKeys(me, idHex)).map((k) => k.kind)).toEqual([
      "writer",
    ]);
  });

  it("lets no forged carrier claiming a genuine wrap's id poison the memo for it", async () => {
    const genuine = await deliveryWrap({
      kind: "writer",
      secret: writerSecret,
    });
    // An access plane's wrap signature is not checked (any member derives
    // the plane key), so a carrier can claim any id. This one claims the
    // genuine wrap's id and carries a junk delivery from a deliverer who
    // can serve: it reaches the signer, and must not stand for the genuine.
    const junk = await deliveryWrap({
      kind: "writer",
      secret: random32(),
      tags: [["nonce", "junk"]],
    });
    const forged = { ...junk, id: genuine.id };
    let decrypts = 0;
    const counting = {
      pubkey: me,
      signer: {
        nip44: {
          decrypt: async (pk: string, ct: string) => {
            decrypts++;
            return viewer.signer.nip44.decrypt(pk, ct);
          },
        },
      },
    };
    const f = folded();
    relay = await startMockRelay({ kind: "paged", events: [forged] });
    pool = new RelayPool();
    await watchWriterDeliveries(community(), f, counting, new Map(), { pool });
    expect(decrypts).toBe(1);
    expect(await readWriterKeys(me, idHex)).toEqual([]);
    pool.close();
    await relay.close();

    relay = await startMockRelay({ kind: "paged", events: [genuine] });
    pool = new RelayPool();
    await watchWriterDeliveries(community(), f, counting, new Map(), { pool });
    expect(decrypts).toBe(2);
    const held = await readWriterKeys(me, idHex);
    expect(held.map((k) => bytesToHex(k.secret))).toEqual([
      bytesToHex(writerSecret),
    ]);
  });

  it("keeps no key for a Community no longer in the list (a pass that outlived logout)", async () => {
    await db.concordCommunities.clear();
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await deliveryWrap({
          kind: "writer",
          secret: writerSecret,
          tags: [["cert", me, myCert()]],
        }),
      ],
    });
    pool = new RelayPool();
    const result = await watchWriterDeliveries(
      community(),
      folded(),
      viewer,
      new Map(),
      { pool },
    );
    expect(result.adopted).toBe(false);
    expect(await db.concordWriterKeys.count()).toBe(0);
  });

  it("owes nothing to a writer the live window stops", () => {
    const l = ledger();
    const reader = getPublicKey(generateSecretKey());
    l.windows[0].stops.set(reader, 1);
    // Owner-free fold: the reader is a plain poster whom the window stops.
    const f = folded(new Map([[channelHex, l]]));
    expect(
      owedWriterChannels(community(), f, reader, [], new Map(), {
        permissions: () => (1n << 13n) | (1n << 14n),
      }),
    ).toEqual([]);
    expect(
      owedWriterChannels(community(), folded(), reader, [], new Map(), {
        permissions: () => (1n << 13n) | (1n << 14n),
      }).length,
    ).toBe(1);
  });
});

describe("owedWriterChannels", () => {
  it("owes a manager the certifier too, and nothing at a retired root", () => {
    const owed = owedWriterChannels(community(), folded(), me, [
      {
        channelIdHex: channelHex,
        kind: "writer",
        epoch: EPOCH,
        pubkey: writer,
        secret: writerSecret,
        certificate: "aa".repeat(64),
      },
    ]);
    expect(owed.map((o) => o.channelIdHex)).toEqual([channelHex]);
    expect(
      owedWriterChannels(community({ rootEpoch: 1n }), folded(), me, []),
    ).toEqual([]);
  });

  it("owes nothing to a reader whose permissions it can't resolve", () => {
    const other = getPublicKey(generateSecretKey());
    expect(owedWriterChannels(community(), folded(), other, [])).toEqual([]);
  });
});

describe("custody", () => {
  it("drops one Community's keys when it leaves the list, and all on logout", async () => {
    relay = await startMockRelay({
      kind: "paged",
      events: [
        await deliveryWrap({
          kind: "writer",
          secret: writerSecret,
          tags: [["cert", me, myCert()]],
        }),
      ],
    });
    pool = new RelayPool();
    await watchWriterDeliveries(community(), folded(), viewer, new Map(), {
      pool,
    });
    expect(await readWriterKeys(me, idHex)).toHaveLength(1);
    await pruneWriterKeys(me, new Set([idHex]));
    expect(await readWriterKeys(me, idHex)).toHaveLength(1);
    await pruneWriterKeys(me, new Set());
    expect(await readWriterKeys(me, idHex)).toHaveLength(0);

    _resetWriterKeyMemoForTests();
    await watchWriterDeliveries(community(), folded(), viewer, new Map(), {
      pool,
    });
    expect(await readWriterKeys(me, idHex)).toHaveLength(1);
    await clearWriterKeys(me);
    expect(await db.concordWriterKeys.count()).toBe(0);
  });
});

describe("an adoption re-points the open window", () => {
  it("changes the key stamp the hooks re-run on when only a Channel epoch moves", () => {
    const before = community({
      privateChannels: [
        { id: channelId, key: random32(), epoch: 1n, name: "#p" },
      ],
    });
    const after = community({
      privateChannels: [
        {
          id: channelId,
          key: random32(),
          epoch: 2n,
          name: "#p",
          priors: [{ key: random32(), epoch: 1n }],
        },
      ],
    });
    expect(before.rootEpoch).toBe(after.rootEpoch);
    expect(communityKeyStamp(after)).not.toBe(communityKeyStamp(before));
    expect(wireKey([after])).not.toBe(wireKey([before]));
    // A conversion key adds a Channel the list never held.
    expect(wireKey([community()])).not.toBe(wireKey([before]));
    // A fresh read of the same keys is the same stamp.
    expect(communityKeyStamp({ ...before })).toBe(communityKeyStamp(before));
  });
});
