import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { finalizeEvent, getPublicKey } from "nostr-tools/pure";

import type { NostrEvent } from "@/types/nostr";

/**
 * Test-only Scruple Tip encoder (kind 9322 / `scashA…`).
 *
 * Deliberately shares no code with `src/lib/scruple-tip.ts`: it follows the
 * reference encoder in scruple-mint (`crates/scruple-cash-core/src`,
 * `codec.rs` `write_varint`, `token.rs` `to_payload_bytes` / `encode_string`,
 * `locks.rs` `to_bytes`, commit 60de6ea) rather than the draft NIP text the
 * decoder was written from, and frames with Node's own base64url. A decoder
 * and an encoder written from the same reading would agree while both being
 * wrong; this is the cheapest independence available, since neither
 * scruple-mint nor scroop publishes a real token or hash vector.
 */

const te = new TextEncoder();

function h(domain: string, ...parts: Uint8Array[]): Uint8Array {
  // `blake3_domain`: one hasher, domain bytes then data — plain BLAKE3.
  const hasher = blake3.create({});
  hasher.update(te.encode(domain));
  for (const p of parts) hasher.update(p);
  return hasher.digest();
}

function le(value: bigint, width: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < width; i++)
    out.push(Number((value >> BigInt(8 * i)) & 0xffn));
  return out;
}

/** `Encoder::write_varint`: minimal unsigned LEB128. */
export function varint(v: bigint | number): number[] {
  let n = BigInt(v);
  const out: number[] = [];
  for (;;) {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n !== 0n) byte |= 0x80;
    out.push(byte);
    if (n === 0n) return out;
  }
}

export const PK_LEN = 83;

export function fill(byte: number, length: number): Uint8Array {
  return new Uint8Array(length).fill(byte);
}

/** `LockDescriptor::P2pk(..).to_bytes()`. */
export function p2pkLock(
  receiverPk: Uint8Array,
  locktime = 0n,
  refundPk: Uint8Array = fill(0, PK_LEN),
): Uint8Array {
  return Uint8Array.from([
    0x01,
    ...receiverPk,
    ...le(locktime, 8),
    ...refundPk,
  ]);
}

export interface TestNote {
  treeId?: number;
  leafIndex?: number;
  amount: bigint;
  secret: Uint8Array;
  /** Lock descriptor bytes; `null` encodes flags = 0 with no lock. */
  lock: Uint8Array | null;
  /** Override the flags byte (for reserved-bit cases). */
  flags?: number;
  /** Override the encoded lock length. */
  lockLen?: number;
}

export interface TestToken {
  version?: number;
  suiteId?: number;
  fedId: Uint8Array;
  gatewayUrl?: string;
  memo?: string;
  notes: TestNote[];
}

/** `TokenV1::to_payload_bytes`, without its validation (tests need bad ones). */
export function payload(t: TestToken): Uint8Array {
  const url = te.encode(t.gatewayUrl ?? "https://g1.scruple.money");
  const memo = te.encode(t.memo ?? "");
  const out: number[] = [
    t.version ?? 1,
    t.suiteId ?? 1,
    ...t.fedId,
    ...varint(url.length),
    ...url,
    ...varint(memo.length),
    ...memo,
    ...varint(t.notes.length),
  ];
  for (const n of t.notes) {
    out.push(...varint(n.treeId ?? 0), ...varint(n.leafIndex ?? 0));
    out.push(...varint(n.amount));
    out.push(n.flags ?? (n.lock ? 1 : 0), ...n.secret);
    if (n.lock) out.push(...varint(n.lockLen ?? n.lock.length), ...n.lock);
  }
  return Uint8Array.from(out);
}

/** `TokenV1::encode_string` framing over arbitrary payload bytes. */
export function frame(payloadBytes: Uint8Array): string {
  const checksum = h("scruple-ecash-token-v1", payloadBytes).slice(0, 4);
  const framed = Buffer.concat([
    Buffer.from(payloadBytes),
    Buffer.from(checksum),
  ]);
  return "scashA" + framed.toString("base64url");
}

export function encodeToken(t: TestToken): string {
  return frame(payload(t));
}

/** Appendix D: the secret note `i` must carry under a given salt. */
export function attributedSecret(opts: {
  sender: string;
  recipient: string;
  e?: string;
  a?: string;
  index: number;
  salt: Uint8Array;
}): Uint8Array {
  const e = te.encode(opts.e ?? "");
  const a = te.encode(opts.a ?? "");
  const ctx = h(
    "scruple-nostr-tip-v1",
    hexToBytes(opts.sender),
    hexToBytes(opts.recipient),
    Uint8Array.from(le(BigInt(e.length), 4)),
    e,
    Uint8Array.from(le(BigInt(a.length), 4)),
    a,
  );
  return h(
    "scruple-ecash-context-v1",
    ctx,
    Uint8Array.from(le(BigInt(opts.index), 4)),
    opts.salt,
  );
}

/** Appendix E: `cm` for a P2PK note. */
export function commitment(
  fedId: Uint8Array,
  treeId: number,
  amount: bigint,
  receiverPk: Uint8Array,
  locktime: bigint,
  refundPk: Uint8Array,
  secret: Uint8Array,
): string {
  const lockHash = h(
    "scruple-ecash-p2pk-v1",
    receiverPk,
    Uint8Array.from(le(locktime, 8)),
    refundPk,
  );
  const noteId = h("scruple-ecash-noteid-v1", secret);
  return bytesToHex(
    h(
      "scruple-ecash-cm-v1",
      fedId,
      Uint8Array.from(le(BigInt(treeId), 4)),
      Uint8Array.from(le(amount, 8)),
      lockHash,
      noteId,
    ),
  );
}

// ---------------------------------------------------------------------------
// Whole events. Throwaway keys only — these never leave the test process or
// the local mock relay.

export const SENDER_SK = hexToBytes("11".repeat(32));
export const RECIPIENT_SK = hexToBytes("22".repeat(32));
export const SENDER = getPublicKey(SENDER_SK);
export const RECIPIENT = getPublicKey(RECIPIENT_SK);
export const FED_ID = fill(0xa1, 32);
export const FED_HEX = bytesToHex(FED_ID);
export const RECEIVER_PK = fill(0x10, PK_LEN);
export const RECEIVER_PK_HEX = bytesToHex(RECEIVER_PK);
export const PREV_RECEIVER_PK = fill(0x0f, PK_LEN);
export const SALT = fill(0x5a, 32);

export interface TipOptions {
  sk?: Uint8Array;
  recipient?: string;
  fedId?: Uint8Array;
  uTag?: string;
  amounts?: bigint[];
  receiverPk?: Uint8Array;
  locktime?: bigint;
  /** `null` omits the salt tag and uses fixed secrets. */
  salt?: Uint8Array | null;
  /** Salt tag value to publish, if it should differ from the one used. */
  saltTag?: string;
  e?: string;
  /** Relay hint on the `e` tag. */
  eRelay?: string;
  a?: string;
  k?: string;
  content?: string;
  amountTag?: string;
  /** Replace the scash tag value. */
  scash?: string;
  tags?: string[][];
  createdAt?: number;
}

export function buildTip(o: TipOptions = {}): NostrEvent {
  const sk = o.sk ?? SENDER_SK;
  const sender = getPublicKey(sk);
  const recipient = o.recipient ?? RECIPIENT;
  const fedId = o.fedId ?? FED_ID;
  const salt = o.salt === undefined ? SALT : o.salt;
  const amounts = o.amounts ?? [5000n];
  const notes: TestNote[] = amounts.map((amount, index) => ({
    treeId: 1,
    leafIndex: 99 + index,
    amount,
    secret: salt
      ? attributedSecret({ sender, recipient, e: o.e, a: o.a, index, salt })
      : fill(0x33 + index, 32),
    lock: p2pkLock(
      o.receiverPk ?? RECEIVER_PK,
      o.locktime ?? 0n,
      o.locktime ? fill(0x20, PK_LEN) : fill(0, PK_LEN),
    ),
  }));
  const tags: string[][] = [
    ["scash", o.scash ?? encodeToken({ fedId, notes })],
  ];
  if (salt) tags.push(["salt", o.saltTag ?? bytesToHex(salt)]);
  tags.push(["p", recipient]);
  tags.push(["u", o.uTag ?? bytesToHex(fedId), "https://mint.example.com/"]);
  if (o.amountTag) tags.push(["amount", o.amountTag]);
  if (o.e) tags.push(["e", o.e, o.eRelay ?? "ws://localhost:1/"]);
  if (o.a) tags.push(["a", o.a]);
  if (o.k) tags.push(["k", o.k]);
  if (o.tags) tags.push(...o.tags);
  return finalizeEvent(
    {
      kind: 9322,
      created_at: o.createdAt ?? 1_800_000_000,
      content: o.content ?? "",
      tags,
    },
    sk,
  ) as NostrEvent;
}

export function buildTipConfig(
  o: {
    sk?: Uint8Array;
    pubkey?: string;
    prev?: string[];
    mints?: string[];
    createdAt?: number;
  } = {},
): NostrEvent {
  const tags: string[][] = [["pubkey", o.pubkey ?? RECEIVER_PK_HEX]];
  for (const p of o.prev ?? []) tags.push(["pubkey_prev", p]);
  for (const m of o.mints ?? [FED_HEX])
    tags.push(["mint", m, "https://mint.example.com"]);
  return finalizeEvent(
    {
      kind: 10022,
      created_at: o.createdAt ?? 1_800_000_000,
      content: "",
      tags,
    },
    o.sk ?? RECIPIENT_SK,
  ) as NostrEvent;
}
