/**
 * CORD-03 §5 and CORD-06 §1: read-key deliveries on the access plane, read
 * side, against the spec text at `7e4eb23`. Deliveries are minted by hand
 * from the spec, never by grimoire's or the library's writer.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { getConversationKey, v2 as nip44 } from "nostr-tools/nip44";
import { describe, expect, it } from "vitest";

import {
  blobFor,
  decodeDeliveredSecret,
  deliveryScopeId,
  judgeBundleGrant,
  judgeReadDelivery,
  parseReadDelivery,
  parseWriterDelivery,
  READ_DELIVERY_MAX_JUMP,
  readDelivererCanServe,
  type ReadAdoptionAuthority,
  type ReadKeyDelivery,
} from "./access-plane";
import { recipientLocator } from "./derive";

const CHANNEL = "02".repeat(32);
const key = (fill: number) => {
  const sk = new Uint8Array(32).fill(fill);
  return { sk, pk: bytesToHex(schnorr.getPublicKey(sk)) };
};
const OWNER = key(0x0a);
const HOLDER = key(0x0b);
const ME = key(0x0c);
const STRANGER = key(0x0d);
const READ_KEY = new Uint8Array(32).fill(0x31);
const EPOCH = 3;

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
    heldEpoch: 0,
    reachedEpoch: EPOCH,
    advertisedEpoch: EPOCH,
    ...over,
  };
}

function blob(
  deliverer: { sk: Uint8Array },
  recipient: string,
  secret: Uint8Array,
  opts: {
    epoch?: number;
    scope?: Uint8Array;
    width?: number;
  } = {},
) {
  const epoch = opts.epoch ?? EPOCH;
  const plain = new Uint8Array(opts.width ?? 72);
  plain.set(opts.scope ?? hexToBytes(CHANNEL), 0);
  new DataView(plain.buffer).setBigUint64(32, BigInt(epoch));
  plain.set(secret, 40);
  const wrapped = nip44.encrypt(
    btoa(String.fromCharCode(...plain)),
    getConversationKey(deliverer.sk, recipient),
  );
  const locator = bytesToHex(
    recipientLocator(
      schnorr.getPublicKey(deliverer.sk),
      hexToBytes(recipient),
      hexToBytes(CHANNEL),
      opts.epoch ?? EPOCH,
    ),
  );
  return { locator, wrapped };
}

function opened(
  deliverer: { sk: Uint8Array; pk: string },
  blobs: unknown[],
  opts: { tags?: string[][]; epoch?: number; sealKind?: number } = {},
) {
  return {
    author: deliverer.pk,
    kind: 3303,
    sealKind: opts.sealKind ?? 20013,
    ms: 2_000_000,
    createdAt: 2_000,
    content: JSON.stringify(blobs),
    tags: opts.tags ?? [
      ["scope", CHANNEL],
      ["newepoch", String(opts.epoch ?? EPOCH)],
      ["delivery", "access"],
    ],
  };
}

/** Parse, locate, open, decode: what the service does before judging. */
function receive(
  ev: ReturnType<typeof opened>,
  me = ME,
): { delivery: ReadKeyDelivery; key: Uint8Array } | undefined {
  const delivery = parseReadDelivery(ev, CHANNEL);
  if (!delivery) return undefined;
  const b = blobFor(delivery, me.pk);
  if (!b) return undefined;
  const plain = nip44.decrypt(
    b.wrapped,
    getConversationKey(me.sk, delivery.deliverer),
  );
  const k = decodeDeliveredSecret(plain, delivery);
  return k ? { delivery, key: k } : undefined;
}

const good = () => opened(HOLDER, [blob(HOLDER, ME.pk, READ_KEY)]);

// ── Parsing ─────────────────────────────────────────────────────────────────

describe("parseReadDelivery", () => {
  it("reads a Channel-scope access delivery, scope = the Channel id (CORD-06 §1)", () => {
    expect(bytesToHex(deliveryScopeId(CHANNEL, "read"))).toBe(CHANNEL);
    const d = parseReadDelivery(good(), CHANNEL);
    expect(d).toMatchObject({
      deliverer: HOLDER.pk,
      channelIdHex: CHANNEL,
      kind: "read",
      epoch: EPOCH,
      createdAt: 2_000,
    });
    expect(d!.blobs).toHaveLength(1);
    // And the writer parser never takes it.
    expect(parseWriterDelivery(good(), CHANNEL)).toBeUndefined();
  });

  it("refuses a delivery shaped like a rotation: it carries exactly the delivery tags", () => {
    for (const extra of [
      ["prevepoch", "2"],
      ["prevcommit", "00".repeat(32)],
      ["chunk", "1", "1"],
      ["sever", "1"],
    ]) {
      const ev = good();
      ev.tags.push(extra);
      expect(parseReadDelivery(ev, CHANNEL)).toBeUndefined();
    }
  });

  it("refuses a plaintext seal, another form, another scope, a writer tag, epoch 0, a repeated tag", () => {
    const b = [blob(HOLDER, ME.pk, READ_KEY)];
    const tags = (over: Record<string, string>) => [
      ["scope", over.scope ?? CHANNEL],
      ["newepoch", over.newepoch ?? String(EPOCH)],
      ["delivery", over.delivery ?? "access"],
    ];
    expect(
      parseReadDelivery(opened(HOLDER, b, { sealKind: 20014 }), CHANNEL),
    ).toBeUndefined();
    expect(
      parseReadDelivery(
        opened(HOLDER, b, { tags: tags({ delivery: "history" }) }),
        CHANNEL,
      ),
    ).toBeUndefined();
    expect(
      parseReadDelivery(
        opened(HOLDER, b, {
          tags: tags({
            scope: bytesToHex(deliveryScopeId(CHANNEL, "writer")),
          }),
        }),
        CHANNEL,
      ),
    ).toBeUndefined();
    expect(
      parseReadDelivery(
        opened(HOLDER, b, { tags: tags({ scope: "03".repeat(32) }) }),
        CHANNEL,
      ),
    ).toBeUndefined();
    expect(
      parseReadDelivery(
        opened(HOLDER, b, {
          tags: [...tags({}), ["writer", HOLDER.pk]],
        }),
        CHANNEL,
      ),
    ).toBeUndefined();
    expect(
      parseReadDelivery(
        opened(HOLDER, b, { tags: tags({ newepoch: "0" }) }),
        CHANNEL,
      ),
    ).toBeUndefined();
    expect(
      parseReadDelivery(
        opened(HOLDER, b, { tags: tags({ newepoch: "03" }) }),
        CHANNEL,
      ),
    ).toBeUndefined();
    expect(
      parseReadDelivery(
        opened(HOLDER, b, { tags: [...tags({}), ["scope", CHANNEL]] }),
        CHANNEL,
      ),
    ).toBeUndefined();
  });

  it("refuses more than 120 blobs (CORD-06 §1: a reader accepts up to 120)", () => {
    const many = Array.from({ length: 121 }, () => ({
      locator: "00".repeat(32),
      wrapped: "x",
    }));
    expect(parseReadDelivery(opened(HOLDER, many), CHANNEL)).toBeUndefined();
    expect(
      parseReadDelivery(opened(HOLDER, many.slice(1)), CHANNEL),
    ).toBeDefined();
  });
});

// ── Decoding ────────────────────────────────────────────────────────────────

describe("decoding a read-key blob", () => {
  it("opens exactly 72 bytes, channel_id ‖ epoch_be ‖ key", () => {
    const r = receive(good());
    expect(r && bytesToHex(r.key)).toBe(bytesToHex(READ_KEY));
  });

  it("refuses a writer-scope or history-scope blob spliced in as a read key", () => {
    for (const scope of [
      deliveryScopeId(CHANNEL, "writer"),
      deliveryScopeId(CHANNEL, "history"),
    ]) {
      const ev = opened(HOLDER, [blob(HOLDER, ME.pk, READ_KEY, { scope })]);
      expect(receive(ev)).toBeUndefined();
    }
  });

  it("refuses a blob whose inner epoch isn't the tag's, and the 104-byte width", () => {
    // Located at the tag's epoch, sealed for another.
    const wrong = blob(HOLDER, ME.pk, READ_KEY, { epoch: EPOCH + 1 });
    const located = blob(HOLDER, ME.pk, READ_KEY);
    expect(
      receive(
        opened(HOLDER, [{ locator: located.locator, wrapped: wrong.wrapped }]),
      ),
    ).toBeUndefined();
    expect(
      receive(opened(HOLDER, [blob(HOLDER, ME.pk, READ_KEY, { width: 104 })])),
    ).toBeUndefined();
  });

  it("finds nothing at another member's locator", () => {
    expect(receive(good(), STRANGER)).toBeUndefined();
  });
});

// ── The verdict ─────────────────────────────────────────────────────────────

describe("judgeReadDelivery (CORD-03 §5)", () => {
  const judge = (over: Partial<ReadAdoptionAuthority> = {}, ev = good()) => {
    const r = receive(ev);
    return r
      ? judgeReadDelivery(r.delivery, r.key, authority(over))
      : undefined;
  };

  it("adopts a key from a deliverer holding the Channel, for an entitled reader", () => {
    const a = judge();
    expect(a).toMatchObject({
      channelIdHex: CHANNEL,
      epoch: EPOCH,
      deliverer: HOLDER.pk,
      deliveredAt: 2_000,
    });
    expect(bytesToHex(a!.key)).toBe(bytesToHex(READ_KEY));
  });

  it("takes it from the owner, or a MANAGE_CHANNELS holder, without VIEW_CHANNEL", () => {
    const fromOwner = opened(OWNER, [blob(OWNER, ME.pk, READ_KEY)]);
    expect(judge({}, fromOwner)).toBeDefined();
    const fromStranger = opened(STRANGER, [blob(STRANGER, ME.pk, READ_KEY)]);
    expect(judge({}, fromStranger)).toBeUndefined();
    expect(
      judge({ manages: (m) => m === STRANGER.pk }, fromStranger),
    ).toBeDefined();
  });

  it("refuses a deliverer the fold doesn't let hold the Channel", () => {
    // Banned, away, or no VIEW_CHANNEL there.
    expect(judge({ isBanned: (m) => m === HOLDER.pk })).toBeUndefined();
    expect(judge({ isMember: (m) => m !== HOLDER.pk })).toBeUndefined();
    expect(
      judge({ permissions: (m) => (m === ME.pk ? VIEW | HISTORY : 0n) }),
    ).toBeUndefined();
    // Unresolvable is never a grant.
    expect(
      judge({
        permissions: (m) => (m === ME.pk ? VIEW | HISTORY : undefined),
      }),
    ).toBeUndefined();
    // A banned MANAGE_CHANNELS holder neither.
    expect(
      readDelivererCanServe(
        { deliverer: STRANGER.pk },
        authority({
          manages: () => true,
          isBanned: (m) => m === STRANGER.pk,
        }),
      ),
    ).toBe(false);
  });

  it("refuses a reader its own fold doesn't entitle", () => {
    // No VIEW_CHANNEL.
    expect(
      judge({ permissions: (m) => (m === ME.pk ? HISTORY : VIEW) }),
    ).toBeUndefined();
    // No READ_MESSAGE_HISTORY: "such a member is never handed it".
    expect(
      judge({ permissions: (m) => (m === ME.pk ? VIEW : VIEW) }),
    ).toBeUndefined();
    expect(judge({ isBanned: (m) => m === ME.pk })).toBeUndefined();
    expect(judge({ isMember: (m) => m !== ME.pk })).toBeUndefined();
    // Unresolvable permissions are no grant.
    expect(
      judge({ permissions: (m) => (m === ME.pk ? undefined : VIEW) }),
    ).toBeUndefined();
  });

  it("refuses a public, deleted or unknown Channel", () => {
    expect(judge({ privateChannel: false })).toBeUndefined();
  });

  it("takes only an epoch the walk reached or the one after", () => {
    expect(
      judge({ reachedEpoch: EPOCH - 1, advertisedEpoch: undefined }),
    ).toBeDefined();
    expect(
      judge({ reachedEpoch: EPOCH - 2, advertisedEpoch: undefined }),
    ).toBeUndefined();
  });

  it("never moves backwards or sideways: an epoch at or below the held one", () => {
    expect(judge({ heldEpoch: EPOCH })).toBeUndefined();
    expect(
      judge({ heldEpoch: EPOCH + 1, reachedEpoch: EPOCH + 1 }),
    ).toBeUndefined();
    expect(judge({ heldEpoch: EPOCH - 1 })).toBeDefined();
  });

  it("jumps no more than 1024 epochs past the held one", () => {
    const far = 1 + READ_DELIVERY_MAX_JUMP;
    const at = (epoch: number) =>
      opened(HOLDER, [blob(HOLDER, ME.pk, READ_KEY, { epoch })], { epoch });
    const over = { reachedEpoch: far + 5, advertisedEpoch: undefined };
    expect(judge({ ...over, heldEpoch: 1 }, at(far))).toBeDefined();
    expect(judge({ ...over, heldEpoch: 1 }, at(far + 1))).toBeUndefined();
    // Holding none counts from 0.
    expect(judge({ ...over, heldEpoch: 0 }, at(far))).toBeUndefined();
  });

  it("refuses a stale key below the sealed edition's epoch", () => {
    expect(
      judge({ advertisedEpoch: EPOCH + 1, reachedEpoch: EPOCH + 1 }),
    ).toBeUndefined();
  });

  it("refuses the key of an epoch whose rotation cut this reader", () => {
    expect(judge({ cutEpoch: EPOCH })).toBeUndefined();
    expect(judge({ cutEpoch: EPOCH + 1 })).toBeUndefined();
    expect(judge({ cutEpoch: EPOCH - 1 })).toBeDefined();
  });
});

describe("invite bundle grants (CORD-03 §5 Path 1, CORD-05 §1)", () => {
  const ROOT = "77".repeat(32);
  const grant = { id: CHANNEL, key: bytesToHex(READ_KEY) };
  const priv = { isPrivate: true, deleted: false };
  const judge = (
    over: Partial<Parameters<typeof judgeBundleGrant>[1]> = {},
    g = grant,
  ) =>
    judgeBundleGrant(g, {
      root: ROOT,
      sender: HOLDER.pk,
      rolesV2: true,
      channel: priv,
      authority: authority(),
      ...over,
    });

  it("reads a grant whose key is the community_root as public, never a private key", () => {
    // "A Public Channel's grant carries the `community_root` itself as `key`,
    // which is how a reader tells it from a Private one."
    expect(judge({}, { id: CHANNEL, key: ROOT.toUpperCase() })).toBe("public");
  });

  it("keeps a key from a sender holding the Channel, to a reader entitled to it", () => {
    expect(judge()).toBe("private");
    expect(judge({ sender: OWNER.pk })).toBe("private");
    // MANAGE_CHANNELS stands in for holding it (CORD-04 §8).
    expect(
      judge({
        sender: STRANGER.pk,
        authority: authority({ manages: (m) => m === STRANGER.pk }),
      }),
    ).toBe("private");
  });

  it("refuses a key from a sender the fold does not say holds the Channel", () => {
    // "from a deliverer it says holds the key's Channel and hasn't banned"
    expect(judge({ sender: STRANGER.pk })).toBe("refused");
    expect(
      judge({ authority: authority({ isBanned: (m) => m === HOLDER.pk }) }),
    ).toBe("refused");
  });

  it("refuses a key this reader's fold does not entitle it to", () => {
    // "adopted only by a member the reader's own fold says is entitled";
    // without READ_MESSAGE_HISTORY "such a member is never handed it, by a
    // delivery or an invite bundle".
    expect(
      judge({
        authority: authority({
          permissions: (m) => (m === ME.pk ? VIEW : VIEW | HISTORY),
        }),
      }),
    ).toBe("refused");
    expect(
      judge({ authority: authority({ permissions: () => undefined }) }),
    ).toBe("refused");
  });

  it("refuses a Channel the fold calls public, deleted or does not define", () => {
    expect(judge({ channel: { isPrivate: false, deleted: false } })).toBe(
      "refused",
    );
    expect(judge({ channel: { isPrivate: true, deleted: true } })).toBe(
      "refused",
    );
    expect(judge({ channel: undefined })).toBe("refused");
  });

  it("judges only the reader on a link, which has no deliverer", () => {
    expect(judge({ sender: undefined })).toBe("private");
    expect(
      judge({
        sender: undefined,
        authority: authority({ permissions: () => 0n }),
      }),
    ).toBe("refused");
  });

  it("on a legacy Roster, refuses only a banned sender and a public or deleted Channel", () => {
    const legacy = {
      rolesV2: false,
      authority: authority({ permissions: () => undefined }),
    };
    expect(judge({ ...legacy, sender: STRANGER.pk })).toBe("private");
    expect(judge({ ...legacy, channel: undefined })).toBe("private");
    expect(
      judge({
        ...legacy,
        authority: authority({ isBanned: (m) => m === HOLDER.pk }),
      }),
    ).toBe("refused");
    expect(
      judge({ ...legacy, channel: { isPrivate: false, deleted: false } }),
    ).toBe("refused");
  });
});
