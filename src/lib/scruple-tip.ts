import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { getOrComputeCachedValue } from "applesauce-core/helpers";

import type { NostrEvent } from "@/types/nostr";

/**
 * Scruple Tips (kind 9322): decode the token, show the amount.
 *
 * Draft NIP, nostr-protocol/nips#2579: the kind numbers live in
 * `constants/kinds.ts` and may still change.
 *
 * A tip carries an eCash token (`scashA…`) inside the event. This module
 * decodes it strictly (canonical base64url, BLAKE3 checksum, version, suite,
 * bounds, size caps, no trailing bytes) and sums its notes. Validation is
 * deliberately lax beyond that: no recipient config (kind 10022), no lock,
 * salt or federation checks, no tag-count rules. A tip is `valid` when its
 * token is well formed, and nothing more.
 *
 * So the amount is the sender's claim. Nothing here can tell whether the
 * federation ever issued these notes or whether they are already spent, and
 * a well-formed token is easy to fabricate. That needs "Mode 2" (asking the
 * federation), which grimoire does not do; the detail view says "not
 * verified with the mint".
 *
 * Everything here is synchronous, reads only bounded input, works in BigInt
 * for amounts, and never throws: untrusted relay data comes in, a
 * discriminated result goes out.
 */

// ---------------------------------------------------------------------------
// Limits. The spec's own bounds where it has them; tighter ones (marked) where
// a tip has no business being larger.

/** Longest `scash` tag value decoded. 16 notes of 229 bytes plus the header
 *  is ~4.2 KB of payload, ~5.6 KB of base64 — 8 KB leaves room, and caps the
 *  work a hostile event can ask for. (Ours, not the spec's.) */
export const MAX_SCASH_LENGTH = 8192;
/** The spec allows 1..=256 notes per token, and recommends 1..=4 for tips (a
 *  claim swaps at most 4 at once). 16 covers four full claims; beyond that a
 *  "tip" is not something this view decodes. (Ours, not the spec's.) */
export const MAX_NOTES = 16;
export const MAX_URL_LENGTH = 256;
export const MAX_MEMO_LENGTH = 256;
const MAX_LEAF_INDEX = 1 << 28; // exclusive
const MAX_U32 = 0xffffffffn;
const MAX_AMOUNT = 1n << 62n; // exclusive

export const GRAINS_PER_XSL = 100_000_000n;

const SCASH_PREFIX = "scashA";
const FLAG_HAS_LOCK = 0x01;
/** Checksum domain, prepended as raw ASCII bytes (`"…" || payload`). */
const TOKEN_DOMAIN = "scruple-ecash-token-v1";

const HEX64 = /^[0-9a-f]{64}$/;

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

// ---------------------------------------------------------------------------
// Byte helpers

function concat(...parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function hashWithDomain(domain: string, ...parts: Uint8Array[]): Uint8Array {
  return blake3(concat(utf8.encode(domain), ...parts));
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Internal only: every public entry point catches it. */
class ScashError extends Error {}

function fail(reason: string): never {
  throw new ScashError(reason);
}

// ---------------------------------------------------------------------------
// Base64url (RFC 4648 §5), unpadded and canonical: no padding, no stray
// characters, and unused trailing bits must be zero. Hand-rolled because
// `atob` is lenient on every one of those.

const B64_INDEX = (() => {
  const table = new Int8Array(128).fill(-1);
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  for (let i = 0; i < alphabet.length; i++) table[alphabet.charCodeAt(i)] = i;
  return table;
})();

function decodeBase64UrlStrict(input: string): Uint8Array {
  if (input.length % 4 === 1) fail("bad base64 length");
  const out = new Uint8Array(Math.floor((input.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    const value = code < 128 ? B64_INDEX[code] : -1;
    if (value < 0) fail("bad base64 character");
    buffer = ((buffer << 6) | value) & 0xfff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buffer >> bits) & 0xff;
    }
  }
  if ((buffer & ((1 << bits) - 1)) !== 0) fail("non-canonical base64");
  return out;
}

// ---------------------------------------------------------------------------
// Payload reader

class Reader {
  pos = 0;
  constructor(readonly buf: Uint8Array) {}

  byte(): number {
    if (this.pos >= this.buf.length) fail("truncated token");
    return this.buf[this.pos++];
  }

  bytes(n: number): Uint8Array {
    if (this.pos + n > this.buf.length) fail("truncated token");
    const out = this.buf.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /** Canonical minimal unsigned LEB128, at most 10 bytes, fits in a u64. */
  varint(): bigint {
    let value = 0n;
    for (let i = 0; i < 10; i++) {
      const b = this.byte();
      // The 10th byte holds bit 63 only.
      if (i === 9 && b > 0x01) fail("varint overflow");
      value |= BigInt(b & 0x7f) << BigInt(7 * i);
      if ((b & 0x80) === 0) {
        if (b === 0 && i > 0) fail("overlong varint");
        return value;
      }
    }
    return fail("varint overflow");
  }

  /** A varint used as a length or index, bounded before it becomes a Number. */
  bounded(max: bigint, what: string): number {
    const v = this.varint();
    if (v > max) fail(`${what} out of range`);
    return Number(v);
  }
}

// ---------------------------------------------------------------------------
// Token types

export interface CompactNote {
  treeId: number;
  leafIndex: number;
  /** Grains. 1 <= amount < 2^62, so always BigInt. */
  amount: bigint;
  flags: number;
  secret: Uint8Array;
  lockDesc: Uint8Array | null;
}

export interface TokenV1 {
  version: number;
  suiteId: number;
  fedId: Uint8Array;
  /** Untrusted: never fetched, never linked. */
  gatewayUrl: string;
  /** Untrusted: never rendered as a link. */
  memo: string;
  notes: CompactNote[];
}

export type DecodeResult<T> =
  { ok: true; value: T } | { ok: false; reason: string };

function attempt<T>(fn: () => T): DecodeResult<T> {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof ScashError ? error.message : "malformed token",
    };
  }
}

/**
 * Strictly decode a `scashA…` string (Appendix C). Rejects: wrong prefix,
 * non-canonical base64, bad checksum, unknown version or suite, overlong
 * varints, out-of-range fields, reserved flag bits, invalid UTF-8, trailing
 * bytes — and anything over this module's size caps.
 */
export function decodeScash(input: unknown): DecodeResult<TokenV1> {
  return attempt(() => {
    if (typeof input !== "string") fail("missing token");
    if (input.length > MAX_SCASH_LENGTH) fail("token too large");
    if (!input.startsWith(SCASH_PREFIX)) fail("not a scashA token");

    const raw = decodeBase64UrlStrict(input.slice(SCASH_PREFIX.length));
    if (raw.length < 5) fail("truncated token");
    const payload = raw.subarray(0, raw.length - 4);
    const checksum = raw.subarray(raw.length - 4);
    const expected = hashWithDomain(TOKEN_DOMAIN, payload).subarray(0, 4);
    if (!bytesEqual(checksum, expected)) fail("bad checksum");

    const r = new Reader(payload);
    const version = r.byte();
    if (version !== 0x01) fail("unsupported token version");
    const suiteId = r.byte();
    if (suiteId !== 0x01) fail("unsupported token suite");
    const fedId = r.bytes(32);
    const gatewayUrl = decodeUtf8(
      r.bytes(r.bounded(BigInt(MAX_URL_LENGTH), "gateway url length")),
    );
    const memo = decodeUtf8(
      r.bytes(r.bounded(BigInt(MAX_MEMO_LENGTH), "memo length")),
    );
    const noteCount = Number(r.varint());
    if (noteCount > MAX_NOTES) fail("too many notes for this view");
    if (noteCount < 1) fail("token has no notes");

    const notes: CompactNote[] = [];
    for (let i = 0; i < noteCount; i++) {
      const treeId = r.bounded(MAX_U32, "tree id");
      const leafIndex = r.bounded(BigInt(MAX_LEAF_INDEX - 1), "leaf index");
      const amount = r.varint();
      if (amount < 1n || amount >= MAX_AMOUNT) fail("note amount out of range");
      const flags = r.byte();
      if ((flags & ~FLAG_HAS_LOCK) !== 0) fail("reserved note flags set");
      const secret = r.bytes(32);
      let lockDesc: Uint8Array | null = null;
      if (flags & FLAG_HAS_LOCK) {
        const lockLen = r.bounded(512n, "lock length");
        if (lockLen < 1) fail("lock length out of range");
        lockDesc = r.bytes(lockLen);
      }
      notes.push({ treeId, leafIndex, amount, flags, secret, lockDesc });
    }
    if (r.pos !== payload.length) fail("trailing bytes after notes");

    return { version, suiteId, fedId, gatewayUrl, memo, notes };
  });
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return fail("invalid UTF-8 in token");
  }
}

// ---------------------------------------------------------------------------
// The tip

interface TipBase {
  sender: string;
  /** First `p` tag with a 64-hex value, if any. For display only. */
  recipient?: string;
  /** First `e` tag value (64-hex), if any. */
  targetEventId?: string;
  /** First `a` tag value, if any. */
  targetAddress?: string;
  /** Relay hint of whichever target tag is used. */
  targetRelay?: string;
}

/**
 * The token decoded and summed. Not a payment: Mode 1 cannot see fabricated
 * or spent tokens, so this only says the token is well formed.
 */
export interface ValidScrupleTip extends TipBase {
  status: "valid";
  /** The token's federation id, lowercase hex. */
  fedId: string;
  /** Sum of every decoded note, in grains. */
  totalGrains: bigint;
  /** Each note's amount, in token order. */
  noteAmounts: bigint[];
  /** The token's gateway URL. Untrusted: shown as text only, never fetched
   *  or linked. */
  gatewayUrl: string;
  /** The token's memo. Untrusted: shown as text only. */
  memo: string;
  /** The first `u` tag's gateway hint, if a string. Untrusted, text only. */
  uGateway?: string;
}

export interface InvalidScrupleTip extends TipBase {
  status: "invalid";
  /** One short line, shown to the reader. */
  reason: string;
}

export type ScrupleTip = ValidScrupleTip | InvalidScrupleTip;

/** First tag with this name and a string value. */
function firstTag(event: NostrEvent, name: string, valid?: RegExp) {
  if (!Array.isArray(event?.tags)) return undefined;
  for (const t of event.tags as unknown[]) {
    if (
      Array.isArray(t) &&
      t[0] === name &&
      typeof t[1] === "string" &&
      (!valid || valid.test(t[1]))
    )
      return t as string[];
  }
  return undefined;
}

/**
 * Decode a kind-9322 event: the first `scash` tag's token, summed. Pure and
 * uncached; renderers use {@link getScrupleTip}.
 *
 * The event's signature is not checked here: the EventStore already rejects
 * forged events on `add()`. Never throws.
 */
export function parseScrupleTip(event: NostrEvent): ScrupleTip {
  const sender = typeof event?.pubkey === "string" ? event.pubkey : "";
  try {
    const eTag = firstTag(event, "e");
    const aTag = firstTag(event, "a");
    const base: TipBase = {
      sender,
      recipient: firstTag(event, "p", HEX64)?.[1],
      targetEventId: eTag && HEX64.test(eTag[1]) ? eTag[1] : undefined,
      targetAddress: aTag?.[1],
      targetRelay: (eTag ?? aTag)?.[2],
    };
    const scash = firstTag(event, "scash");
    if (!scash) return { ...base, status: "invalid", reason: "no scash token" };
    const decoded = decodeScash(scash[1]);
    if (!decoded.ok)
      return {
        ...base,
        status: "invalid",
        reason: `token rejected: ${decoded.reason}`,
      };
    const noteAmounts = decoded.value.notes.map((note) => note.amount);
    let totalGrains = 0n;
    for (const amount of noteAmounts) totalGrains += amount;
    const uGateway = firstTag(event, "u")?.[2];
    return {
      ...base,
      status: "valid",
      fedId: bytesToHex(decoded.value.fedId),
      totalGrains,
      noteAmounts,
      gatewayUrl: decoded.value.gatewayUrl,
      memo: decoded.value.memo,
      uGateway: typeof uGateway === "string" ? uGateway : undefined,
    };
  } catch {
    return { status: "invalid", sender, reason: "malformed tip event" };
  }
}

const ScrupleTipSymbol = Symbol("scrupleTip");

/**
 * {@link parseScrupleTip}, computed once per event object with applesauce's
 * per-event cache: a tip shown in a feed row, a compact row and an embed is
 * decoded once. An object the cache cannot be written to (frozen, not an
 * object) is decoded every time instead of throwing.
 */
export function getScrupleTip(event: NostrEvent): ScrupleTip {
  if (
    typeof event !== "object" ||
    event === null ||
    !Object.isExtensible(event)
  )
    return parseScrupleTip(event);
  return getOrComputeCachedValue(event, ScrupleTipSymbol, () =>
    parseScrupleTip(event),
  );
}

// ---------------------------------------------------------------------------
// Display

/** Below this many grains (0.001 XSL), amounts are shown in grains. */
export const GRAINS_DISPLAY_THRESHOLD = 100_000n;

/**
 * Format grains for display, never through a float.
 *
 * - under 100,000 grains: `"5,000 grains"` (locale digit grouping)
 * - otherwise XSL with up to 8 decimals, trailing zeros trimmed:
 *   `"0.5 XSL"`, `"1,234.00000001 XSL"`
 */
export function formatGrains(grains: bigint, locale?: string): string {
  const fmt = safeNumberFormat(locale);
  if (grains < GRAINS_DISPLAY_THRESHOLD) {
    return `${fmt.format(grains)} ${grains === 1n ? "grain" : "grains"}`;
  }
  const whole = grains / GRAINS_PER_XSL;
  const fraction = (grains % GRAINS_PER_XSL)
    .toString()
    .padStart(8, "0")
    .replace(/0+$/, "");
  const decimal =
    fmt.formatToParts(1.5).find((p) => p.type === "decimal")?.value ?? ".";
  return `${fmt.format(whole)}${fraction ? decimal + fraction : ""} XSL`;
}

export function safeNumberFormat(locale?: string): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(locale);
  } catch {
    return new Intl.NumberFormat();
  }
}
