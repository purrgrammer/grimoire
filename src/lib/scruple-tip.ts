import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

import type { NostrEvent } from "@/types/nostr";

/**
 * Scruple Tips (kind 9322) — offline ("Mode 1") validation.
 *
 * Draft NIP, nostr-protocol/nips#2579: the kind numbers live in
 * `constants/kinds.ts` and may still change.
 *
 * A tip carries a P2PK-locked eCash token (`scashA…`) inside the event. This
 * module decodes it strictly and checks everything that can be checked
 * without the network: the token's own checksum, that it is locked to the
 * recipient's advertised key (their kind 10022), the federation, and the
 * optional salt that binds the notes to this sender, recipient and target.
 *
 * What it cannot check, and what nothing built on it may imply: that the
 * federation ever issued these notes, or that they are still unspent. A tip
 * that passes every check here can be fabricated. That needs "Mode 2" (asking
 * the federation), which grimoire does not do.
 *
 * Everything here is pure and synchronous, reads only bounded input, works
 * in BigInt for amounts, and never throws: untrusted relay data comes in, a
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
/** A P2PK lock: tag, two 83-byte SQIsign keys, a u64 locktime. */
export const P2PK_LOCK_LENGTH = 175;
export const SQISIGN_PK_LENGTH = 83;
const MAX_LEAF_INDEX = 1 << 28; // exclusive
const MAX_U32 = 0xffffffffn;
const MAX_AMOUNT = 1n << 62n; // exclusive

export const GRAINS_PER_XSL = 100_000_000n;

const SCASH_PREFIX = "scashA";
const LOCK_TAG_P2PK = 0x01;
const FLAG_HAS_LOCK = 0x01;

// Domain-separation strings, prepended as raw ASCII bytes (`"…" || x`).
const DOMAIN = {
  token: "scruple-ecash-token-v1",
  noteId: "scruple-ecash-noteid-v1",
  p2pk: "scruple-ecash-p2pk-v1",
  cm: "scruple-ecash-cm-v1",
  tipContext: "scruple-nostr-tip-v1",
  secret: "scruple-ecash-context-v1",
} as const;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX166 = /^[0-9a-f]{166}$/;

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

function u32le(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0, true);
  return out;
}

function u64le(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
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

export interface P2pkLock {
  receiverPk: Uint8Array;
  /** 0 = irrevocable. Otherwise a Unix time after which the sender can refund. */
  locktime: bigint;
  refundPk: Uint8Array;
}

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
    const expected = hashWithDomain(DOMAIN.token, payload).subarray(0, 4);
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

/** Parse a 175-byte P2PK lock descriptor; `null` for anything else. */
export function parseP2pkLock(bytes: Uint8Array | null): P2pkLock | null {
  if (!bytes || bytes.length !== P2PK_LOCK_LENGTH) return null;
  if (bytes[0] !== LOCK_TAG_P2PK) return null;
  const receiverPk = bytes.slice(1, 1 + SQISIGN_PK_LENGTH);
  const locktime = new DataView(
    bytes.buffer,
    bytes.byteOffset + 1 + SQISIGN_PK_LENGTH,
    8,
  ).getBigUint64(0, true);
  const refundPk = bytes.slice(1 + SQISIGN_PK_LENGTH + 8);
  return { receiverPk, locktime, refundPk };
}

// ---------------------------------------------------------------------------
// Hashes (Appendix D / E)

export function lockHash(lock: P2pkLock): Uint8Array {
  return hashWithDomain(
    DOMAIN.p2pk,
    lock.receiverPk,
    u64le(lock.locktime),
    lock.refundPk,
  );
}

export function noteId(secret: Uint8Array): Uint8Array {
  return hashWithDomain(DOMAIN.noteId, secret);
}

/** The note commitment `cm` — the key a tally dedupes by. */
export function noteCommitment(
  fedId: Uint8Array,
  note: Pick<CompactNote, "treeId" | "amount" | "secret">,
  lock: P2pkLock,
): Uint8Array {
  return hashWithDomain(
    DOMAIN.cm,
    fedId,
    u32le(note.treeId),
    u64le(note.amount),
    lockHash(lock),
    noteId(note.secret),
  );
}

/** Binds a tip's notes to (sender, recipient, e, a). Pubkeys are 64-hex. */
export function tipContextHash(
  senderPubkey: string,
  recipientPubkey: string,
  eValue: string,
  aValue: string,
): Uint8Array {
  const e = utf8.encode(eValue);
  const a = utf8.encode(aValue);
  return hashWithDomain(
    DOMAIN.tipContext,
    hexToBytes(senderPubkey),
    hexToBytes(recipientPubkey),
    u32le(e.length),
    e,
    u32le(a.length),
    a,
  );
}

/** The secret note `index` must carry for a given context and salt. */
export function contextSecret(
  contextHash: Uint8Array,
  index: number,
  salt: Uint8Array,
): Uint8Array {
  return hashWithDomain(DOMAIN.secret, contextHash, u32le(index), salt);
}

// ---------------------------------------------------------------------------
// Recipient configuration (kind 10022)

export interface ScrupleTipConfig {
  /** Author of the 10022; only applies to tips whose `p` is this pubkey. */
  owner: string;
  /** Active `pubkey` plus every `pubkey_prev`, lowercase 166-hex. */
  receiverKeys: Set<string>;
  /** Federation ids from `mint` tags, lowercase 64-hex. */
  federations: Set<string>;
}

/**
 * Read a kind-10022 event, or `undefined` if it is unusable. Appendix A
 * requires exactly one `pubkey` and at least one `mint`; a config missing
 * either is treated as no config at all. Malformed `pubkey_prev` and `mint`
 * tags are skipped.
 */
export function parseScrupleTipConfig(
  event: NostrEvent | undefined | null,
  configKind: number,
): ScrupleTipConfig | undefined {
  if (!event || event.kind !== configKind || !Array.isArray(event.tags))
    return undefined;
  const active = tagsNamed(event, "pubkey");
  if (active.length !== 1 || !isHex(active[0][1], HEX166)) return undefined;
  const receiverKeys = new Set<string>([active[0][1]]);
  const federations = new Set<string>();
  for (const tag of event.tags) {
    if (!Array.isArray(tag)) continue;
    if (tag[0] === "pubkey_prev" && isHex(tag[1], HEX166)) {
      receiverKeys.add(tag[1]);
    } else if (tag[0] === "mint" && isHex(tag[1], HEX64)) {
      federations.add(tag[1]);
    }
  }
  if (federations.size === 0) return undefined;
  return { owner: event.pubkey, receiverKeys, federations };
}

// ---------------------------------------------------------------------------
// The tip

export interface ScrupleTipNote {
  amount: bigint;
  /** Lowercase hex of the note commitment. */
  cm: string;
  /** locktime > 0: the sender can take it back after `locktime`. */
  refundable: boolean;
  locktime: bigint;
}

interface TipBase {
  sender: string;
  /** `p` tag; absent only when an invalid tip has no usable one. */
  recipient?: string;
  /** First `e` tag value (64-hex), if any. */
  targetEventId?: string;
  /** First `a` tag value, if any. */
  targetAddress?: string;
  /** Relay hint of whichever target tag is used. */
  targetRelay?: string;
}

export interface CheckedScrupleTip extends TipBase {
  /**
   * - `valid`: every offline check passed against the recipient's kind 10022.
   * - `recipient-unchecked`: token, federation tag and salt fine, but no kind
   *   10022 was supplied to match the lock key and federation against. Never
   *   displayed as is: {@link resolveTipView} turns it into "checking" or
   *   invalid, because without a 10022 anyone can claim any amount.
   * - `refundable`: as either of the above, but some note has a locktime, so
   *   the sender can still take it back — pending, not final.
   *
   * None of these means paid: Mode 1 cannot see fabricated or spent tokens.
   */
  status: "valid" | "recipient-unchecked" | "refundable";
  recipient: string;
  /** Whether the kind 10022 was available and matched. */
  recipientChecked: boolean;
  fedId: string;
  notes: ScrupleTipNote[];
  /** Sum of every decoded note, in grains. */
  totalGrains: bigint;
  /** Sum of notes with locktime > 0. */
  refundableGrains: bigint;
  /** A salt was present and every note's secret matched it. */
  attributed: boolean;
}

export interface InvalidScrupleTip extends TipBase {
  status: "invalid";
  /** One short line, shown to the reader. */
  reason: string;
}

export type ScrupleTip = CheckedScrupleTip | InvalidScrupleTip;

/** Every tag with this name, whatever its value — what "exactly one" counts. */
function tagsNamed(event: NostrEvent, name: string): unknown[][] {
  if (!Array.isArray(event?.tags)) return [];
  return event.tags.filter((t) => Array.isArray(t) && t[0] === name);
}

/** Tags with this name and a string value (for `e` / `a` lookups). */
function tagValues(event: NostrEvent, name: string): string[][] {
  return tagsNamed(event, name).filter(
    (t): t is string[] => typeof t[1] === "string",
  );
}

function isHex(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

/**
 * The tip's recipient: the value of its only `p` tag, if there is exactly one
 * tag named `p` at all and its value is 64-hex. The single rule both the
 * decoder and the 10022 lookup use — they must never disagree on who the
 * recipient is.
 */
export function tipRecipient(event: NostrEvent): string | undefined {
  try {
    const p = tagsNamed(event, "p");
    return p.length === 1 && isHex(p[0][1], HEX64) ? p[0][1] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Validate a kind-9322 event offline (Appendix E, Mode 1).
 *
 * `config` is the recipient's kind 10022, parsed — or `undefined` while it has
 * not loaded, which yields `recipient-unchecked` rather than a verdict. A
 * config whose owner is not the tip's recipient is ignored.
 *
 * The event's signature is not checked here: the EventStore already rejects
 * forged events on `add()`.
 *
 * Never throws.
 */
export function parseScrupleTip(
  event: NostrEvent,
  config?: ScrupleTipConfig,
): ScrupleTip {
  const sender = typeof event?.pubkey === "string" ? event.pubkey : "";
  try {
    return parseUnsafe(event, sender, config);
  } catch {
    return { status: "invalid", sender, reason: "malformed tip event" };
  }
}

function parseUnsafe(
  event: NostrEvent,
  sender: string,
  config: ScrupleTipConfig | undefined,
): ScrupleTip {
  const eTag = tagValues(event, "e")[0];
  const aTag = tagValues(event, "a")[0];
  const base: TipBase = {
    sender,
    targetEventId: eTag && HEX64.test(eTag[1]) ? eTag[1] : undefined,
    targetAddress: aTag ? aTag[1] : undefined,
    targetRelay: (eTag ?? aTag)?.[2],
  };
  const invalid = (reason: string): InvalidScrupleTip => ({
    ...base,
    status: "invalid",
    reason,
  });

  if (!HEX64.test(sender)) return invalid("malformed sender pubkey");

  const recipient = tipRecipient(event);
  if (!recipient) return invalid("needs exactly one recipient (p tag)");
  base.recipient = recipient;

  const uTags = tagsNamed(event, "u");
  if (uTags.length !== 1 || !isHex(uTags[0][1], HEX64))
    return invalid("needs exactly one federation (u tag)");
  const fedId = uTags[0][1];

  const scashTags = tagsNamed(event, "scash");
  if (scashTags.length !== 1) return invalid("needs exactly one scash token");

  const saltTags = tagsNamed(event, "salt");
  if (saltTags.length > 1) return invalid("more than one salt tag");
  let salt: Uint8Array | undefined;
  if (saltTags.length === 1) {
    if (!isHex(saltTags[0][1], HEX64)) return invalid("malformed salt tag");
    salt = hexToBytes(saltTags[0][1]);
  }

  const decoded = decodeScash(scashTags[0][1]);
  if (!decoded.ok) return invalid(`token rejected: ${decoded.reason}`);
  const token = decoded.value;

  if (bytesToHex(token.fedId) !== fedId)
    return invalid("token federation does not match the u tag");

  const contextHash = salt
    ? tipContextHash(sender, recipient, eTag?.[1] ?? "", aTag?.[1] ?? "")
    : undefined;

  const applicable = config && config.owner === recipient ? config : undefined;
  if (applicable && !applicable.federations.has(fedId))
    return invalid("federation not accepted by the recipient");

  const notes: ScrupleTipNote[] = [];
  let totalGrains = 0n;
  let refundableGrains = 0n;
  for (let i = 0; i < token.notes.length; i++) {
    const note = token.notes[i];
    if (note.flags !== FLAG_HAS_LOCK) return invalid("note is not locked");
    const lock = parseP2pkLock(note.lockDesc);
    if (!lock) return invalid("note lock is not a P2PK lock");
    if (
      applicable &&
      !applicable.receiverKeys.has(bytesToHex(lock.receiverPk))
    ) {
      return invalid("locked to a key the recipient does not list");
    }
    if (salt && contextHash) {
      if (!bytesEqual(contextSecret(contextHash, i, salt), note.secret))
        return invalid("salt does not match this sender, recipient or target");
    }
    const refundable = lock.locktime > 0n;
    notes.push({
      amount: note.amount,
      cm: bytesToHex(noteCommitment(token.fedId, note, lock)),
      refundable,
      locktime: lock.locktime,
    });
    totalGrains += note.amount;
    if (refundable) refundableGrains += note.amount;
  }

  const recipientChecked = applicable !== undefined;
  return {
    ...base,
    recipient,
    status:
      refundableGrains > 0n
        ? "refundable"
        : recipientChecked
          ? "valid"
          : "recipient-unchecked",
    recipientChecked,
    fedId,
    notes,
    totalGrains,
    refundableGrains,
    attributed: salt !== undefined,
  };
}

// ---------------------------------------------------------------------------
// What a reader is shown

/** Shown while the recipient's kind 10022 is still being looked up. */
export interface CheckingScrupleTip extends TipBase {
  status: "checking-recipient";
  recipient: string;
}

/** A tip whose lock key and federation matched the recipient's 10022. */
export type MatchedScrupleTip = CheckedScrupleTip & { recipientChecked: true };

/** Everything a renderer can receive: never an unchecked amount. */
export type ScrupleTipView =
  MatchedScrupleTip | CheckingScrupleTip | InvalidScrupleTip;

export const NO_TIP_CONFIG_REASON = "recipient does not list Scruple tips";

/**
 * Map a parse result to what may be displayed. A tip not matched against the
 * recipient's 10022 never shows its amount: without that match anyone can
 * attach any amount to anyone. While the lookup runs it is
 * `checking-recipient`; once it settles with no usable 10022 it is invalid —
 * Appendix E step 3 says to ignore tips on federations the recipient does
 * not list, and with no 10022 none is listed.
 */
export function resolveTipView(
  tip: ScrupleTip,
  configSettled: boolean,
): ScrupleTipView {
  if (tip.status === "invalid") return tip;
  if (tip.recipientChecked) return tip as MatchedScrupleTip;
  const base = {
    sender: tip.sender,
    recipient: tip.recipient,
    targetEventId: tip.targetEventId,
    targetAddress: tip.targetAddress,
    targetRelay: tip.targetRelay,
  };
  return configSettled
    ? { ...base, status: "invalid", reason: NO_TIP_CONFIG_REASON }
    : { ...base, status: "checking-recipient" };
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

function safeNumberFormat(locale?: string): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(locale);
  } catch {
    return new Intl.NumberFormat();
  }
}

/** `a1b2c3d4…7f90` — a federation id, as plain text. */
export function shortFederationId(fedId: string): string {
  return `${fedId.slice(0, 8)}…${fedId.slice(-4)}`;
}
