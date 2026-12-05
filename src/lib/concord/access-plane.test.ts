/**
 * CORD-03 §1/§5 and CORD-06 §1: the access plane's writer and certifier
 * deliveries, read side, against the spec text at `7e4eb23`. Deliveries are
 * minted by hand from the spec, never by grimoire's or the library's writer.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { getConversationKey, v2 as nip44 } from "nostr-tools/nip44";
import { describe, expect, it } from "vitest";

import {
  blobFor,
  decodeDeliveredSecret,
  deliveryScopeId,
  judgeWriterDelivery,
  parseWriterDelivery,
  type WriterAdoptionAuthority,
  type WriterDelivery,
} from "./access-plane";
import { accessGroupKey, recipientLocator, writerGroupKey } from "./derive";
import {
  ADD_REACTIONS_BIT,
  scopedCertificateId,
  writerCertificateId,
  type WritersView,
} from "./writers";

const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i);
const ID = Uint8Array.from({ length: 32 }, (_, i) => 0xff - i);

describe("access plane derivations", () => {
  it("derives the spec's channel-access address (CORD-02 A.6)", () => {
    expect(accessGroupKey(SECRET, ID, 0).pk).toBe(
      "901126284c4d1dfd5e753aa866e28b498825c3382611d1f5d5e929de0bcae15e",
    );
  });

  it("derives the writer and certifier scopes (CORD-02 A.7)", () => {
    const ch = "02".repeat(32);
    const by = (label: string) =>
      bytesToHex(
        sha256(
          new Uint8Array([
            ...new TextEncoder().encode(label),
            ...hexToBytes(ch),
          ]),
        ),
      );
    expect(bytesToHex(deliveryScopeId(ch, "writer"))).toBe(
      by("concord/writer-scope"),
    );
    expect(bytesToHex(deliveryScopeId(ch, "certifier"))).toBe(
      by("concord/certifier-scope"),
    );
    expect(by("concord/writer-scope")).not.toBe(by("concord/certifier-scope"));
  });
});

// ── Fixtures ────────────────────────────────────────────────────────────────

const COMMUNITY = "01".repeat(32);
const CHANNEL = "02".repeat(32);
const key = (fill: number) => {
  const sk = new Uint8Array(32).fill(fill);
  return { sk, pk: bytesToHex(schnorr.getPublicKey(sk)) };
};
const OWNER = key(0x0a);
const MINTER = key(0x0b);
const ME = key(0x0c);
const STRANGER = key(0x0d);
const CERTIFIER = key(0x0e);
const WRITER_SECRET = new Uint8Array(32).fill(0x21);
const EPOCH = 2;
const WRITER = writerGroupKey(WRITER_SECRET, hexToBytes(CHANNEL), EPOCH).pk;

const VIEW = 1n << 13n;
const SEND = 1n << 14n;
const MANAGE_MESSAGES = 1n << 5n;

function ledger(over: Partial<NonNullable<WritersView["active"]>> = {}) {
  const active = {
    epoch: EPOCH,
    writer: WRITER,
    root: 0,
    locked: false,
    by: MINTER.pk,
    ...over,
  };
  return {
    windows: [
      {
        epoch: active.epoch,
        writer: active.writer,
        from: 1_000,
        root: active.root,
        certifier: CERTIFIER.pk,
        stops: new Map<string, number>(),
        ...(active.locked ? { locked: true } : {}),
      },
    ],
    openWindows: [{ from: 0, to: 1_000 }],
    active,
  } satisfies WritersView;
}

function authority(
  over: Partial<WriterAdoptionAuthority> = {},
): WriterAdoptionAuthority {
  return {
    communityIdHex: COMMUNITY,
    self: ME.pk,
    owner: OWNER.pk,
    rootEpoch: 0,
    ledger: ledger(),
    manages: () => false,
    permissions: () => VIEW | SEND,
    isBanned: () => false,
    isMember: () => true,
    ...over,
  };
}

const sign = (id: string, sk: Uint8Array) =>
  bytesToHex(schnorr.sign(hexToBytes(id), sk));
const certFor = (member: string, certifier = CERTIFIER) =>
  sign(
    writerCertificateId(COMMUNITY, CHANNEL, EPOCH, member, certifier.pk),
    certifier.sk,
  );

function blob(
  deliverer: { sk: Uint8Array },
  recipient: string,
  kind: "writer" | "certifier",
  secret: Uint8Array,
  opts: { epoch?: number; scopeKind?: "writer" | "certifier" } = {},
) {
  const epoch = opts.epoch ?? EPOCH;
  const plain = new Uint8Array(72);
  plain.set(deliveryScopeId(CHANNEL, opts.scopeKind ?? kind), 0);
  new DataView(plain.buffer).setBigUint64(32, BigInt(epoch));
  plain.set(secret, 40);
  const b64 = btoa(String.fromCharCode(...plain));
  const wrapped = nip44.encrypt(
    b64,
    getConversationKey(deliverer.sk, recipient),
  );
  const locator = bytesToHex(
    recipientLocator(
      schnorr.getPublicKey(deliverer.sk),
      hexToBytes(recipient),
      deliveryScopeId(CHANNEL, kind),
      epoch,
    ),
  );
  return { locator, wrapped };
}

function opened(
  deliverer: { sk: Uint8Array; pk: string },
  kind: "writer" | "certifier",
  blobs: unknown[],
  extraTags: string[][] = [],
  claims = kind === "writer" ? WRITER : CERTIFIER.pk,
) {
  return {
    author: deliverer.pk,
    kind: 3303,
    sealKind: 20013,
    ms: 2_000,
    content: JSON.stringify(blobs),
    tags: [
      ["scope", bytesToHex(deliveryScopeId(CHANNEL, kind))],
      ["newepoch", String(EPOCH)],
      ["delivery", "access"],
      ["writer", claims],
      ...extraTags,
    ],
  };
}

/** Parse, locate, open, decode: what the service does before judging. */
function receive(
  ev: ReturnType<typeof opened>,
  me = ME,
): { delivery: WriterDelivery; secret: Uint8Array } | undefined {
  const delivery = parseWriterDelivery(ev, CHANNEL);
  if (!delivery) return undefined;
  const b = blobFor(delivery, me.pk);
  if (!b) return undefined;
  const plain = nip44.decrypt(
    b.wrapped,
    getConversationKey(me.sk, delivery.deliverer),
  );
  const secret = decodeDeliveredSecret(plain, delivery);
  return secret ? { delivery, secret } : undefined;
}

function writerDelivery(
  opts: {
    deliverer?: typeof MINTER;
    secret?: Uint8Array;
    tags?: string[][];
    claims?: string;
  } = {},
) {
  const deliverer = opts.deliverer ?? MINTER;
  return opened(
    deliverer,
    "writer",
    [blob(deliverer, ME.pk, "writer", opts.secret ?? WRITER_SECRET)],
    opts.tags ?? [["cert", ME.pk, certFor(ME.pk)]],
    opts.claims,
  );
}

// ── Parsing ─────────────────────────────────────────────────────────────────

describe("parseWriterDelivery (CORD-06 §1)", () => {
  it("reads a writer delivery's tags, blobs and certificates", () => {
    const d = parseWriterDelivery(
      writerDelivery({
        tags: [
          ["cert", ME.pk, certFor(ME.pk)],
          ["mint", "1", "2"],
        ],
      }),
      CHANNEL,
    );
    expect(d).toMatchObject({
      kind: "writer",
      epoch: EPOCH,
      claims: WRITER,
      deliverer: MINTER.pk,
      mint: { part: 1, parts: 2 },
    });
    expect(d?.certificates.get(ME.pk)).toMatch(/^[0-9a-f]{128}$/);
    expect(d?.blobs).toHaveLength(1);
  });

  it("refuses a rotation-shaped 3303: a delivery is never a rotation", () => {
    for (const tag of [
      ["prevepoch", "1"],
      ["prevcommit", "00".repeat(32)],
      ["chunk", "1", "1"],
      ["sever", "1"],
    ]) {
      expect(
        parseWriterDelivery(writerDelivery({ tags: [tag] }), CHANNEL),
      ).toBeUndefined();
    }
  });

  it("refuses a plaintext seal, another Channel's scope, a read or history form", () => {
    const ev = writerDelivery();
    expect(
      parseWriterDelivery({ ...ev, sealKind: 13 }, CHANNEL),
    ).toBeUndefined();
    expect(parseWriterDelivery(ev, "03".repeat(32))).toBeUndefined();
    const read = {
      ...ev,
      tags: ev.tags.map((t) => (t[0] === "scope" ? ["scope", CHANNEL] : t)),
    };
    expect(parseWriterDelivery(read, CHANNEL)).toBeUndefined();
    const history = {
      ...ev,
      tags: ev.tags.map((t) =>
        t[0] === "delivery" ? ["delivery", "history"] : t,
      ),
    };
    expect(parseWriterDelivery(history, CHANNEL)).toBeUndefined();
  });

  it("refuses a repeated singleton, a missing writer tag, epoch 0, too many blobs", () => {
    const ev = writerDelivery();
    expect(
      parseWriterDelivery(
        { ...ev, tags: [...ev.tags, ["newepoch", "3"]] },
        CHANNEL,
      ),
    ).toBeUndefined();
    expect(
      parseWriterDelivery(
        { ...ev, tags: ev.tags.filter((t) => t[0] !== "writer") },
        CHANNEL,
      ),
    ).toBeUndefined();
    expect(
      parseWriterDelivery(
        {
          ...ev,
          tags: ev.tags.map((t) => (t[0] === "newepoch" ? [t[0], "0"] : t)),
        },
        CHANNEL,
      ),
    ).toBeUndefined();
    const many = Array.from({ length: 121 }, () => ({
      locator: "00".repeat(32),
      wrapped: "x",
    }));
    expect(
      parseWriterDelivery({ ...ev, content: JSON.stringify(many) }, CHANNEL),
    ).toBeUndefined();
  });

  it("never throws on garbage", () => {
    const ev = writerDelivery();
    for (const content of ["", "{", "null", '[null, 1, "x", {}]', "{}"]) {
      expect(() =>
        parseWriterDelivery({ ...ev, content }, CHANNEL),
      ).not.toThrow();
    }
    expect(() =>
      parseWriterDelivery(
        { ...ev, tags: [null, [1, 2], ["cert"]] as unknown as string[][] },
        CHANNEL,
      ),
    ).not.toThrow();
  });

  it("gives an ambiguous certificate to nobody", () => {
    const d = parseWriterDelivery(
      writerDelivery({
        tags: [
          ["cert", ME.pk, certFor(ME.pk)],
          ["cert", ME.pk, certFor(ME.pk)],
        ],
      }),
      CHANNEL,
    );
    expect(d?.certificates.has(ME.pk)).toBe(false);
  });
});

describe("decodeDeliveredSecret: the 72-byte blob (CORD-06 §1)", () => {
  const d = { channelIdHex: CHANNEL, kind: "writer" as const, epoch: EPOCH };
  const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  const good = new Uint8Array(72);
  good.set(deliveryScopeId(CHANNEL, "writer"), 0);
  new DataView(good.buffer).setBigUint64(32, BigInt(EPOCH));
  good.set(WRITER_SECRET, 40);

  it("reads scope ‖ epoch ‖ secret", () => {
    expect(decodeDeliveredSecret(encode(good), d)).toEqual(WRITER_SECRET);
  });

  it("refuses a certifier blob spliced in as a writer one, a wrong epoch or width", () => {
    expect(
      decodeDeliveredSecret(encode(good), { ...d, kind: "certifier" }),
    ).toBeUndefined();
    expect(
      decodeDeliveredSecret(encode(good), { ...d, epoch: EPOCH + 1 }),
    ).toBeUndefined();
    expect(decodeDeliveredSecret(encode(good.slice(0, 71)), d)).toBeUndefined();
    expect(
      decodeDeliveredSecret(encode(new Uint8Array([...good, 0, 0, 0])), d),
    ).toBeUndefined();
    expect(decodeDeliveredSecret("not base64!".repeat(9), d)).toBeUndefined();
  });
});

// ── Adoption ────────────────────────────────────────────────────────────────

describe("judgeWriterDelivery: who adopts what (CORD-03 §1)", () => {
  it("adopts the live epoch's writer secret with its certificate", () => {
    const got = receive(writerDelivery());
    expect(got).toBeDefined();
    const adopted = judgeWriterDelivery(
      got!.delivery,
      got!.secret,
      authority(),
    );
    expect(adopted).toMatchObject({
      kind: "writer",
      epoch: EPOCH,
      pubkey: WRITER,
    });
    expect(adopted?.certificate).toBe(got!.delivery.certificates.get(ME.pk));
    expect(adopted?.secret).toEqual(WRITER_SECRET);
  });

  it("refuses a secret that doesn't derive to the ledger's address", () => {
    const other = new Uint8Array(32).fill(0x22);
    const got = receive(writerDelivery({ secret: other }));
    expect(judgeWriterDelivery(got!.delivery, got!.secret, authority())).toBe(
      undefined,
    );
    // Even when the delivery's own claim matches the forged secret.
    const claimed = writerGroupKey(other, hexToBytes(CHANNEL), EPOCH).pk;
    const forged = receive(writerDelivery({ secret: other, claims: claimed }));
    expect(
      judgeWriterDelivery(forged!.delivery, forged!.secret, authority()),
    ).toBeUndefined();
  });

  it("refuses an epoch the ledger isn't live at, or minted under another root", () => {
    const got = receive(writerDelivery())!;
    expect(
      judgeWriterDelivery(
        got.delivery,
        got.secret,
        authority({ ledger: { ...ledger(), active: undefined } }),
      ),
    ).toBeUndefined();
    expect(
      judgeWriterDelivery(
        got.delivery,
        got.secret,
        authority({ rootEpoch: 1 }),
      ),
    ).toBeUndefined();
  });

  it("takes a delivery only from the minter or a manager, unbanned", () => {
    const fromStranger = receive(writerDelivery({ deliverer: STRANGER }))!;
    expect(
      judgeWriterDelivery(
        fromStranger.delivery,
        fromStranger.secret,
        authority(),
      ),
    ).toBeUndefined();
    expect(
      judgeWriterDelivery(
        fromStranger.delivery,
        fromStranger.secret,
        authority({ manages: (m) => m === STRANGER.pk }),
      ),
    ).toBeDefined();
    const got = receive(writerDelivery())!;
    expect(
      judgeWriterDelivery(
        got.delivery,
        got.secret,
        authority({ isBanned: (m) => m === MINTER.pk }),
      ),
    ).toBeUndefined();
  });

  it("refuses a reader the Roster doesn't let post, can't resolve, stopped or away", () => {
    const got = receive(writerDelivery())!;
    const judge = (over: Partial<WriterAdoptionAuthority>) =>
      judgeWriterDelivery(got.delivery, got.secret, authority(over));
    expect(judge({ permissions: () => VIEW })).toBeUndefined();
    expect(judge({ permissions: () => undefined })).toBeUndefined();
    expect(judge({ isMember: () => false })).toBeUndefined();
    expect(judge({ isBanned: (m) => m === ME.pk })).toBeUndefined();
    const stopped = ledger();
    stopped.windows[0].stops.set(ME.pk, 1_500);
    expect(judge({ ledger: stopped })).toBeUndefined();
  });

  it("at a certifier epoch, refuses a non-manager without a certificate the certifier signed", () => {
    const none = receive(writerDelivery({ tags: [] }))!;
    expect(
      judgeWriterDelivery(none.delivery, none.secret, authority()),
    ).toBeUndefined();
    const forged = receive(
      writerDelivery({ tags: [["cert", ME.pk, certFor(ME.pk, STRANGER)]] }),
    )!;
    expect(
      judgeWriterDelivery(forged.delivery, forged.secret, authority()),
    ).toBeUndefined();
    const someoneElses = receive(
      writerDelivery({ tags: [["cert", ME.pk, certFor(STRANGER.pk)]] }),
    )!;
    expect(
      judgeWriterDelivery(
        someoneElses.delivery,
        someoneElses.secret,
        authority(),
      ),
    ).toBeUndefined();
    // A manager takes the key bare: it can certify itself.
    const bare = judgeWriterDelivery(
      none.delivery,
      none.secret,
      authority({ manages: (m) => m === ME.pk, permissions: () => VIEW }),
    );
    expect(bare).toBeDefined();
    expect(bare?.certificate).toBeUndefined();
  });

  it("an epoch naming no certifier is judged on its window alone", () => {
    const l = ledger();
    delete (l.windows[0] as { certifier?: string }).certifier;
    const none = receive(writerDelivery({ tags: [] }))!;
    expect(
      judgeWriterDelivery(none.delivery, none.secret, authority({ ledger: l })),
    ).toMatchObject({ kind: "writer", pubkey: WRITER });
  });

  it("Locked: a reaction-only member adopts on a scoped certificate, never a whole one's rights", () => {
    const locked = ledger({ locked: true });
    const rights = ADD_REACTIONS_BIT;
    const rsig = sign(
      scopedCertificateId(
        COMMUNITY,
        CHANNEL,
        EPOCH,
        ME.pk,
        CERTIFIER.pk,
        rights,
      ),
      CERTIFIER.sk,
    );
    const got = receive(
      writerDelivery({ tags: [["rcert", ME.pk, rsig, rights.toString()]] }),
    )!;
    const reactor = (l: WritersView) =>
      authority({ ledger: l, permissions: () => VIEW | ADD_REACTIONS_BIT });
    const adopted = judgeWriterDelivery(
      got.delivery,
      got.secret,
      reactor(locked),
    );
    expect(adopted?.scoped).toEqual({ signature: rsig, rights });
    expect(adopted?.certificate).toBeUndefined();
    // Outside a Locked window nobody without SEND_MESSAGES is a writer.
    expect(
      judgeWriterDelivery(got.delivery, got.secret, reactor(ledger())),
    ).toBeUndefined();
    // No rcert, no key.
    const bare = receive(writerDelivery({ tags: [] }))!;
    expect(
      judgeWriterDelivery(bare.delivery, bare.secret, reactor(locked)),
    ).toBeUndefined();
    // MANAGE_MESSAGES alone is a scoped recipient too (rights possibly none).
    const noneSig = sign(
      scopedCertificateId(COMMUNITY, CHANNEL, EPOCH, ME.pk, CERTIFIER.pk, 0n),
      CERTIFIER.sk,
    );
    const mod = receive(
      writerDelivery({ tags: [["rcert", ME.pk, noneSig, "0"]] }),
    )!;
    expect(
      judgeWriterDelivery(
        mod.delivery,
        mod.secret,
        authority({
          ledger: locked,
          permissions: () => VIEW | MANAGE_MESSAGES,
        }),
      )?.scoped?.rights,
    ).toBe(0n);
  });
});

describe("judgeWriterDelivery: the certifier secret", () => {
  const certifierDelivery = (secret = CERTIFIER.sk, deliverer = MINTER) =>
    opened(deliverer, "certifier", [
      blob(deliverer, ME.pk, "certifier", secret),
    ]);

  it("a manager adopts the certifier the ledger names", () => {
    const got = receive(certifierDelivery())!;
    expect(
      judgeWriterDelivery(
        got.delivery,
        got.secret,
        authority({ manages: (m) => m === ME.pk }),
      ),
    ).toMatchObject({ kind: "certifier", pubkey: CERTIFIER.pk });
  });

  it("refuses a non-manager, and a secret that isn't the ledger's certifier", () => {
    const got = receive(certifierDelivery())!;
    expect(
      judgeWriterDelivery(got.delivery, got.secret, authority()),
    ).toBeUndefined();
    const wrong = receive(certifierDelivery(STRANGER.sk))!;
    expect(
      judgeWriterDelivery(
        wrong.delivery,
        wrong.secret,
        authority({ manages: (m) => m === ME.pk }),
      ),
    ).toBeUndefined();
  });

  it("a writer blob can't be read at the certifier scope", () => {
    const deliverer = MINTER;
    const ev = opened(deliverer, "certifier", [
      blob(deliverer, ME.pk, "certifier", CERTIFIER.sk, {
        scopeKind: "writer",
      }),
    ]);
    expect(receive(ev)).toBeUndefined();
  });
});
