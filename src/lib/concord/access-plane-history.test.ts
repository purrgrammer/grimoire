/**
 * CORD-03 §5 Read Message History and CORD-06 §1: read-only history
 * deliveries on the access plane, read side, against the spec text at
 * `7e4eb23`. Minted by hand from the spec.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { getConversationKey, v2 as nip44 } from "nostr-tools/nip44";
import { describe, expect, it } from "vitest";

import {
  blobFor,
  decodeHistoryBlob,
  deliveryScopeId,
  judgeHistoryDelivery,
  parseHistoryDelivery,
  parseReadDelivery,
  type ReadAdoptionAuthority,
} from "./access-plane";
import { channelGroupKey, recipientLocator } from "./derive";

const CHANNEL = "02".repeat(32);
const key = (fill: number) => {
  const sk = new Uint8Array(32).fill(fill);
  return { sk, pk: bytesToHex(schnorr.getPublicKey(sk)) };
};
const OWNER = key(0x0a);
const HOLDER = key(0x0b);
const ME = key(0x0c);
const STRANGER = key(0x0d);
const OLD = channelGroupKey(
  new Uint8Array(32).fill(0x41),
  hexToBytes(CHANNEL),
  1n,
);
const EPOCH = 1;
const HISTORY_SCOPE = deliveryScopeId(CHANNEL, "history");

const VIEW = 1n << 13n;
const HISTORY = 1n << 18n;

function authority(
  over: Partial<ReadAdoptionAuthority> = {},
): ReadAdoptionAuthority {
  return {
    self: ME.pk,
    owner: OWNER.pk,
    permissions: (m) =>
      m === ME.pk ? VIEW | HISTORY : m === HOLDER.pk ? VIEW : 0n,
    manages: () => false,
    isBanned: () => false,
    isMember: () => true,
    privateChannel: true,
    heldEpoch: 3,
    reachedEpoch: 3,
    advertisedEpoch: 3,
    ...over,
  };
}

function plaintext(
  opts: {
    scope?: Uint8Array;
    epoch?: number;
    address?: string;
    convKey?: Uint8Array;
    width?: number;
  } = {},
) {
  const plain = new Uint8Array(opts.width ?? 104);
  plain.set(opts.scope ?? HISTORY_SCOPE, 0);
  new DataView(plain.buffer).setBigUint64(32, BigInt(opts.epoch ?? EPOCH));
  if (plain.length >= 72) {
    plain.set(hexToBytes(opts.address ?? OLD.pk), 40);
  }
  if (plain.length >= 104) plain.set(opts.convKey ?? OLD.convKey, 72);
  return btoa(String.fromCharCode(...plain));
}

function blob(
  deliverer: { sk: Uint8Array },
  plain = plaintext(),
  epoch = EPOCH,
) {
  return {
    locator: bytesToHex(
      recipientLocator(
        schnorr.getPublicKey(deliverer.sk),
        hexToBytes(ME.pk),
        HISTORY_SCOPE,
        epoch,
      ),
    ),
    wrapped: nip44.encrypt(plain, getConversationKey(deliverer.sk, ME.pk)),
  };
}

function opened(
  deliverer: { sk: Uint8Array; pk: string },
  blobs: unknown[],
  tags?: string[][],
) {
  return {
    author: deliverer.pk,
    kind: 3303,
    sealKind: 20013,
    ms: 1,
    createdAt: 1,
    content: JSON.stringify(blobs),
    tags: tags ?? [
      ["scope", bytesToHex(HISTORY_SCOPE)],
      ["newepoch", String(EPOCH)],
      ["delivery", "history"],
    ],
  };
}

function receive(ev: ReturnType<typeof opened>) {
  const d = parseHistoryDelivery(ev, CHANNEL);
  if (!d) return undefined;
  const b = blobFor(d, ME.pk);
  if (!b) return undefined;
  const plane = decodeHistoryBlob(
    nip44.decrypt(b.wrapped, getConversationKey(ME.sk, d.deliverer)),
    d,
  );
  return plane ? { d, plane } : undefined;
}

const good = () => opened(HOLDER, [blob(HOLDER)]);

describe("parseHistoryDelivery", () => {
  it("reads form `history` at the Channel's history scope", () => {
    expect(parseHistoryDelivery(good(), CHANNEL)).toMatchObject({
      deliverer: HOLDER.pk,
      kind: "history",
      epoch: EPOCH,
    });
    // Never a read key.
    expect(parseReadDelivery(good(), CHANNEL)).toBeUndefined();
  });

  it("refuses the wrong form or scope, a writer tag, a rotation's tags, epoch 0", () => {
    const tags = (scope: string, form: string, epoch = String(EPOCH)) => [
      ["scope", scope],
      ["newepoch", epoch],
      ["delivery", form],
    ];
    const h = bytesToHex(HISTORY_SCOPE);
    const b = [blob(HOLDER)];
    for (const t of [
      tags(h, "access"),
      tags(CHANNEL, "history"),
      tags(h, "history", "0"),
      [...tags(h, "history"), ["writer", HOLDER.pk]],
      [...tags(h, "history"), ["prevepoch", "0"]],
      [...tags(h, "history"), ["chunk", "1", "1"]],
      [...tags(h, "history"), ["delivery", "history"]],
    ]) {
      expect(parseHistoryDelivery(opened(HOLDER, b, t), CHANNEL)).toBe(
        undefined,
      );
    }
  });
});

describe("decodeHistoryBlob", () => {
  it("opens 104 bytes: history_scope ‖ epoch ‖ address ‖ conversation key, and no secret", () => {
    const r = receive(good());
    expect(r?.plane.address).toBe(OLD.pk);
    expect(bytesToHex(r!.plane.convKey)).toBe(bytesToHex(OLD.convKey));
    expect(Object.keys(r!.plane).sort()).toEqual(["address", "convKey"]);
  });

  it("refuses a 72-byte key spliced in as history, another scope, another epoch", () => {
    for (const plain of [
      plaintext({ width: 72 }),
      plaintext({ scope: hexToBytes(CHANNEL) }),
      plaintext({ scope: deliveryScopeId(CHANNEL, "writer") }),
      plaintext({ epoch: EPOCH + 1 }),
    ]) {
      expect(receive(opened(HOLDER, [blob(HOLDER, plain)]))).toBeUndefined();
    }
  });

  it("refuses an address that is no curve point", () => {
    // x ≥ p never lifts.
    const plain = plaintext({ address: "ff".repeat(32) });
    expect(receive(opened(HOLDER, [blob(HOLDER, plain)]))).toBeUndefined();
  });
});

describe("judgeHistoryDelivery (CORD-03 §5)", () => {
  const judge = (over: Partial<ReadAdoptionAuthority> = {}, ev = good()) => {
    const r = receive(ev);
    return r ? judgeHistoryDelivery(r.d, r.plane, authority(over)) : undefined;
  };

  it("keeps an earlier epoch from a deliverer holding the Channel", () => {
    expect(judge()).toMatchObject({
      channelIdHex: CHANNEL,
      epoch: EPOCH,
      address: OLD.pk,
      deliverer: HOLDER.pk,
    });
    expect(judge()).not.toHaveProperty("secret");
    expect(judge()).not.toHaveProperty("key");
  });

  it("only for a reader holding READ_MESSAGE_HISTORY: without it, history starts where access did", () => {
    expect(
      judge({ permissions: (m) => (m === ME.pk ? VIEW : VIEW) }),
    ).toBeUndefined();
  });

  it("only from a deliverer the fold entitles to the Channel", () => {
    expect(judge({}, opened(STRANGER, [blob(STRANGER)]))).toBeUndefined();
    expect(judge({ isBanned: (m) => m === HOLDER.pk })).toBeUndefined();
    expect(judge({}, opened(OWNER, [blob(OWNER)]))).toBeDefined();
  });

  it("only below an epoch this reader holds, at most 1024 below", () => {
    expect(judge({ heldEpoch: 0 })).toBeUndefined();
    expect(judge({ heldEpoch: EPOCH })).toBeUndefined();
    expect(judge({ heldEpoch: EPOCH + 1024 })).toBeDefined();
    expect(judge({ heldEpoch: EPOCH + 1025 })).toBeUndefined();
  });

  it("not for a public or deleted Channel", () => {
    expect(judge({ privateChannel: false })).toBeUndefined();
  });
});
