/**
 * CORD-03 §1 restricted Channels, the READ side: writer certificates and
 * whether a post stands by the Writers ledger.
 *
 * The ledger itself is folded by `@applesauce/concord` (`foldControl` →
 * `controlVerification.writerLedgers`); `roles-v2.ts` projects it onto
 * {@link WritersView}, a plain shape that persists with the fold. This module
 * judges posts against that projection.
 *
 * Ported from `@applesauce/concord` (MIT, hzrd149), whose `/helpers` entry
 * does not export these: `writerCertificateId`, `verifyWriterCertificate` and
 * `readWriterCertificate` from `src/helpers/writers.ts`, and `effectiveEnd`,
 * `judgeChannelChat`, `foldWriterDepartures` and `departureCuts` from
 * `src/helpers/channel-chat.ts`, at commit `c2eb843` (0.3.0). Adapted to grimoire's opened-rumor shape and its fold.
 * Where the library departs from the spec text at `7e4eb23`, the spec is
 * followed and the difference is listed in `docs/concord-compliance.md`
 * ("Library vs spec"):
 *
 *   - a post at the read address outside every writer window is judged by the
 *     Roster "exactly as in an open Channel (CORD-04 §8)": collapsed when its
 *     author lacks SEND_MESSAGES, where the library hides it;
 *   - a writer-address post dated in an open stretch stands that way only
 *     "when dated at or past its window's start"; before it, only its
 *     certificate can make it stand.
 *
 * Locked Channels (scoped `rcert` certificates, what moves in a Locked
 * window, quiet spans, the ledger's `seal`) are written from the spec text
 * alone: the library at `c2eb843` reads none of them.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { getEventHash } from "nostr-tools/pure";

import {
  KIND_COMMENT,
  KIND_DELETE,
  KIND_JOIN_LEAVE,
  KIND_KICK,
  KIND_MESSAGE,
  KIND_REACTION,
  KIND_SNAPSHOT,
  KIND_VOICE_PRESENCE,
} from "@/lib/concord/kinds";
import type { OpenedEvent } from "@/lib/concord/stream";

const HEX32 = /^[0-9a-f]{64}$/;
const LOWER_SIGNATURE = /^[0-9a-f]{128}$/;
const CANONICAL_DECIMAL = /^(0|[1-9][0-9]*)$/;
const TEN_MINUTES = 600_000;
/** Kind 3320: the never-published certificate preimage (CORD-03 §1). */
const KIND_WRITER_CERT = 3320;
/** CORD-07 §7 voice directives stay at the read address with presence. */
const KIND_VOICE_DIRECTIVE = 23314;

// ── The projection ───────────────────────────────────────────────────────────

/** One writer epoch's window. `to` is exclusive; absent while it is live. */
export interface WriterWindowView {
  epoch: number;
  /** The writer address (x-only hex, lowercase). */
  writer: string;
  from: number;
  to?: number;
  /** The root epoch it was minted under; absent once retired. */
  root?: number;
  /** The certifier's x-only key; absent when the epoch names none. */
  certifier?: string;
  /** Member → the ms from which their certificate here vouches for nothing. */
  stops: Map<string, number>;
  /** A Locked window (`"locked": true` on its live entry). */
  locked?: boolean;
  /**
   * Moved to the ledger's `retired` list by the cap. Its `locked` flag is
   * gone, so it can't say whether it was unlocked.
   */
  retired?: boolean;
}

/**
 * One Channel's folded Writers ledger, as the reader judges by it. Plain data,
 * so it persists with the fold (`concordKv`) and a cached fold judges the same
 * as a fresh one.
 */
export interface WritersView {
  windows: WriterWindowView[];
  /** Stretches in which the read address takes posts; `to` exclusive. */
  openWindows: Array<{ from: number; to?: number }>;
  /** The newest moving entry, when it is a writer entry. */
  active?: {
    epoch: number;
    writer: string;
    root: number;
    locked: boolean;
    /** The minter (`by`), lowercase; absent on a fold cached before it was kept. */
    by?: string;
  };
  /**
   * The Channel's newest seal (CORD-03 §1 "Sealed history"), when one is
   * well-formed: the read address held exactly the seal chain's ids before
   * `until`, and its run's quiet span holds even once the run's entries retire.
   */
  seal?: LedgerSeal;
}

/** A ledger's top-level `seal` (CORD-03 §1). Times are unix ms. */
export interface LedgerSeal {
  /** The first (newest) seal page's wrap event id; null when none. */
  page: string | null;
  /** The read epoch that opens the first page. */
  read: number;
  until: number;
  run: number;
  count: number;
}

/**
 * A ledger's `seal`, or undefined: "a reader reads a `seal` that breaks this,
 * or lacks a field, as none" — `until` never more than ten minutes past `run`.
 */
export function readLedgerSeal(raw: unknown): LedgerSeal | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const r = raw as Record<string, unknown>;
  const int = (v: unknown): v is number =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (!("page" in r)) return undefined;
  const page =
    r.page === null
      ? null
      : typeof r.page === "string" && /^[0-9a-f]{64}$/i.test(r.page)
        ? r.page.toLowerCase()
        : undefined;
  if (page === undefined) return undefined;
  if (!int(r.read) || !int(r.until) || !int(r.run) || !int(r.count)) {
    return undefined;
  }
  if (r.until > r.run + TEN_MINUTES) return undefined;
  return { page, read: r.read, until: r.until, run: r.run, count: r.count };
}

/** A stretch of time, `to` exclusive and absent while it is open-ended. */
export interface Span {
  from: number;
  to?: number;
}

const spansMemo = new WeakMap<WritersView, Span[]>();

/**
 * The read address's quiet spans (CORD-03 §1 "Quiet spans"): each run of
 * consecutive Locked windows from ten minutes past its start until the first
 * window after it that isn't Locked, and the seal's own run likewise.
 *
 * A retired window keeps no `locked` flag, so past the cap only the seal's
 * run still reads as quiet; the seal's span ends at the first open window or
 * live unlocked writer window after it, since a retired one can't say.
 */
export function quietSpans(view: WritersView): Span[] {
  const memo = spansMemo.get(view);
  if (memo) return memo;
  const spans: Span[] = [];
  const windows = [...view.windows].sort((a, b) => a.from - b.from);
  let runStart: number | undefined;
  for (let i = 0; i < windows.length; i++) {
    const w = windows[i];
    if (!w.locked) continue;
    runStart ??= w.from;
    const next = windows[i + 1];
    // A fresh epoch inside a run (a stop's, a rekey's) continues it; an
    // `open` between two windows leaves a gap and ends it.
    if (next?.locked && w.to !== undefined && next.from === w.to) continue;
    const from = runStart + TEN_MINUTES;
    if (w.to === undefined || w.to > from) {
      spans.push({ from, ...(w.to !== undefined ? { to: w.to } : {}) });
    }
    runStart = undefined;
  }
  const seal = view.seal;
  if (seal) {
    const from = seal.run + TEN_MINUTES;
    const ends = [
      ...view.openWindows.map((o) => o.from),
      ...view.windows.filter((w) => !w.retired && !w.locked).map((w) => w.from),
    ].filter((at) => at > seal.run);
    const to = ends.length > 0 ? Math.min(...ends) : undefined;
    if (to === undefined || to > from) {
      spans.push({ from, ...(to !== undefined ? { to } : {}) });
    }
  }
  spansMemo.set(view, spans);
  return spans;
}

/**
 * Where a by-date read of the read address resumes (an inclusive `until`, in
 * unix seconds), stepping below every quiet span it would start inside: a
 * reader never "pages it by date inside a quiet span … and when a stretch it
 * reads by date runs dry it goes on from below the next quiet span". A
 * missing `until` reads from now. Undefined means no bound applies.
 */
export function readUntilBelowQuiet(
  untilSecs: number | undefined,
  spans: readonly Span[],
  nowMs: number = Date.now(),
): number | undefined {
  // The newest ms the read would reach: an inclusive `until` covers its whole
  // second.
  let top = untilSecs === undefined ? nowMs : untilSecs * 1000 + 999;
  let moved = false;
  for (let guard = 0; guard <= spans.length; guard++) {
    const inside = spans.find(
      ({ from, to }) => from <= top && top < (to ?? Infinity),
    );
    if (!inside) break;
    top = inside.from - 1;
    moved = true;
  }
  return moved ? Math.floor(top / 1000) : untilSecs;
}

/** Whether `ms` falls inside one of the read address's quiet spans. */
export function inQuietSpan(view: WritersView, ms: number): boolean {
  return quietSpans(view).some(
    ({ from, to }) => ms >= from && ms < (to ?? Infinity),
  );
}

// ── Certificates ─────────────────────────────────────────────────────────────

const ASCII = new TextEncoder();

function epochBytes(epoch: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(epoch));
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/**
 * `d = sha256("concord/writer-cert" ‖ community_id ‖ channel_id ‖ epoch as 8
 * bytes big-endian ‖ writer pubkey)` (CORD-03 §1).
 */
export function writerCertificateDigest(
  communityIdHex: string,
  channelIdHex: string,
  epoch: number,
  writer: string,
): Uint8Array {
  return sha256(
    concat([
      ASCII.encode("concord/writer-cert"),
      hexToBytes(communityIdHex),
      hexToBytes(channelIdHex),
      epochBytes(epoch),
      hexToBytes(writer),
    ]),
  );
}

/**
 * A Locked Channel's scoped certificate digest (CORD-03 §1): `d =
 * sha256("concord/writer-cert-scoped" ‖ community_id ‖ channel_id ‖ epoch as
 * 8 bytes big-endian ‖ writer pubkey ‖ rights as 8 bytes big-endian)`.
 */
export function scopedCertificateDigest(
  communityIdHex: string,
  channelIdHex: string,
  epoch: number,
  writer: string,
  rights: bigint,
): Uint8Array {
  const r = new Uint8Array(8);
  new DataView(r.buffer).setBigUint64(0, rights);
  return sha256(
    concat([
      ASCII.encode("concord/writer-cert-scoped"),
      hexToBytes(communityIdHex),
      hexToBytes(channelIdHex),
      epochBytes(epoch),
      hexToBytes(writer),
      r,
    ]),
  );
}

/** The id of the never-published kind 3320 event over digest `d`. */
function certificateEventId(certifier: string, d: Uint8Array): string {
  return getEventHash({
    pubkey: certifier,
    created_at: 0,
    kind: KIND_WRITER_CERT,
    tags: [["digest", bytesToHex(d)]],
    content: "",
  });
}

/** The id of the unsigned kind 3320 event a certificate signs. */
export function writerCertificateId(
  communityIdHex: string,
  channelIdHex: string,
  epoch: number,
  writer: string,
  certifier: string,
): string {
  return certificateEventId(
    certifier,
    writerCertificateDigest(communityIdHex, channelIdHex, epoch, writer),
  );
}

/** The id of the unsigned kind 3320 event a scoped certificate signs. */
export function scopedCertificateId(
  communityIdHex: string,
  channelIdHex: string,
  epoch: number,
  writer: string,
  certifier: string,
  rights: bigint,
): string {
  return certificateEventId(
    certifier,
    scopedCertificateDigest(
      communityIdHex,
      channelIdHex,
      epoch,
      writer,
      rights,
    ),
  );
}

/**
 * Whether `signature` is the certifier's certificate for `writer` at this
 * Community, Channel and writer epoch. Anything malformed is false, never a
 * throw: the signature and the ledger fields are relay content.
 */
export function verifyWriterCertificate(
  signature: string | undefined,
  communityIdHex: string,
  channelIdHex: string,
  epoch: number,
  writer: string,
  certifier: string,
): boolean {
  if (signature === undefined || !LOWER_SIGNATURE.test(signature)) return false;
  const ids = [communityIdHex, channelIdHex, writer, certifier];
  if (!ids.every((id) => HEX32.test(id))) return false;
  if (!Number.isSafeInteger(epoch) || epoch < 1) return false;
  try {
    return schnorr.verify(
      hexToBytes(signature),
      hexToBytes(
        writerCertificateId(
          communityIdHex,
          channelIdHex,
          epoch,
          writer,
          certifier,
        ),
      ),
      hexToBytes(certifier),
    );
  } catch {
    return false;
  }
}

/**
 * A post's certificate is its FIRST `wcert` tag, "and a malformed one counts
 * as none" (CORD-03 §1): a later well-formed one never stands in for it.
 */
export function readWriterCertificate(
  tags: readonly string[][],
): string | undefined {
  const tag = tags.find(([name]) => name === "wcert");
  return tag?.length === 2 && LOWER_SIGNATURE.test(tag[1]) ? tag[1] : undefined;
}

/** CORD-04 bits a scoped certificate can cover (CORD-03 §1 Locked). */
export const ADD_REACTIONS_BIT = 1n << 17n;
export const CONNECT_BIT = 1n << 19n;
const U64_MAX = (1n << 64n) - 1n;

/** A write's scoped certificate: its signature and the rights it names. */
export interface ScopedCertificate {
  signature: string;
  rights: bigint;
}

/**
 * Whether `cert` is the certifier's scoped certificate for `writer` at this
 * Community, Channel and writer epoch, over the rights it names. Anything
 * malformed is false, never a throw.
 */
export function verifyScopedCertificate(
  cert: ScopedCertificate | undefined,
  communityIdHex: string,
  channelIdHex: string,
  epoch: number,
  writer: string,
  certifier: string,
): boolean {
  if (!cert || !LOWER_SIGNATURE.test(cert.signature)) return false;
  if (cert.rights < 0n || cert.rights > U64_MAX) return false;
  const ids = [communityIdHex, channelIdHex, writer, certifier];
  if (!ids.every((id) => HEX32.test(id))) return false;
  if (!Number.isSafeInteger(epoch) || epoch < 1) return false;
  try {
    return schnorr.verify(
      hexToBytes(cert.signature),
      hexToBytes(
        scopedCertificateId(
          communityIdHex,
          channelIdHex,
          epoch,
          writer,
          certifier,
          cert.rights,
        ),
      ),
      hexToBytes(certifier),
    );
  } catch {
    return false;
  }
}

/**
 * A write's scoped certificate is its FIRST `rcert` tag, `["rcert",
 * "<signature hex>", "<rights decimal>"]`; a malformed one counts as none, as
 * a `wcert` does. Rights past 8 bytes are malformed: the digest can't carry
 * them.
 */
export function readScopedCertificate(
  tags: readonly string[][],
): ScopedCertificate | undefined {
  const tag = tags.find(([name]) => name === "rcert");
  if (tag?.length !== 3 || !LOWER_SIGNATURE.test(tag[1])) return undefined;
  if (!CANONICAL_DECIMAL.test(tag[2]) || tag[2].length > 20) return undefined;
  const rights = BigInt(tag[2]);
  return rights <= U64_MAX ? { signature: tag[1], rights } : undefined;
}

/**
 * The writer epoch a rumor commits (`["wepoch", n]`), once and canonical, or
 * undefined. The decode path has already refused a rumor carrying it twice,
 * malformed, or at the read address (`checkChannelBinding`), so on a stored
 * rumor its presence says it came to that epoch's writer address.
 */
export function writerEpochOf(tags: readonly string[][]): number | undefined {
  let found: string | undefined;
  for (const t of tags) {
    if (t[0] !== "wepoch") continue;
    if (found !== undefined) return undefined;
    found = t[1] ?? "";
  }
  if (found === undefined || !CANONICAL_DECIMAL.test(found)) return undefined;
  const n = Number(found);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

// ── Departures (CORD-03 §1) ──────────────────────────────────────────────────

/**
 * A span a member spent away from the Community, for posting: opened by a
 * Leave or an authorized Kick, closed (`to`) by their next Join or a snapshot
 * chunk listing them. `kicks` are the authorized Kicks inside it, each of
 * which closes the writer window it fell in for good.
 */
export interface WriterDepartureSpan {
  from: number;
  to?: number;
  kicks?: number[];
}

/** What only the Roster can say about a Guestbook entry. */
export interface DepartureAuthority {
  owner: string;
  nowMs: number;
  isBanned: (member: string) => boolean;
  /** An authorized Kick of `target` (KICK or BAN, strict outrank, `vac`). */
  authorizesKick: (ev: OpenedEvent, target: string) => boolean;
  /** A snapshot chunk from the epoch's refounder. */
  authorizesSnapshot: (ev: OpenedEvent) => boolean;
}

const GUESTBOOK_HORIZON_MS = 3_600_000;

/**
 * Every member's spans away, from the stored Guestbook (CORD-03 §1
 * "Departures"). Activity and Grants never close a span; only a self-signed
 * Join or an authorized snapshot listing them does. Entries at one
 * millisecond are ordered as the Guestbook coalesce orders them: weakest
 * first, so its winner (firsthand over snapshot, then the lower rumor id)
 * acts last. The owner is always a member.
 */
export function foldWriterDepartures(
  guestbook: readonly OpenedEvent[],
  authority: DepartureAuthority,
): Map<string, WriterDepartureSpan[]> {
  type Motion = {
    verb: "join" | "leave" | "kick" | "snapshot";
    ms: number;
    id: string;
  };
  const byMember = new Map<string, Motion[]>();
  const consider = (member: unknown, verb: Motion["verb"], ev: OpenedEvent) => {
    if (typeof member !== "string" || !/^[0-9a-f]{64}$/i.test(member)) return;
    const pk = member.toLowerCase();
    if (pk === authority.owner) return;
    const motions = byMember.get(pk) ?? [];
    motions.push({ verb, ms: ev.ms, id: ev.rumorId });
    byMember.set(pk, motions);
  };
  for (const ev of guestbook) {
    if (!Number.isSafeInteger(ev.ms) || ev.ms < 0) continue;
    if (ev.ms > authority.nowMs + GUESTBOOK_HORIZON_MS) continue;
    if (ev.author !== authority.owner && authority.isBanned(ev.author))
      continue;
    if (ev.kind === KIND_JOIN_LEAVE) {
      const verb = typeof ev.content === "string" ? ev.content.trim() : "";
      if (verb === "join" || verb === "leave") consider(ev.author, verb, ev);
    } else if (ev.kind === KIND_KICK) {
      const ps = ev.tags.filter((t) => t[0] === "p");
      const target =
        ps.length === 1 && ps[0].length === 2 ? ps[0][1]?.toLowerCase() : "";
      if (target && authority.authorizesKick(ev, target)) {
        consider(target, "kick", ev);
      }
    } else if (ev.kind === KIND_SNAPSHOT && authority.authorizesSnapshot(ev)) {
      let members: unknown;
      try {
        members = JSON.parse(ev.content);
      } catch {
        continue; // a malformed snapshot carries no membership facts
      }
      if (!Array.isArray(members)) continue;
      if (!members.every((m) => typeof m === "string")) continue;
      for (const m of members) consider(m, "snapshot", ev);
    }
  }
  const out = new Map<string, WriterDepartureSpan[]>();
  for (const [member, motions] of byMember) {
    motions.sort(
      (a, b) =>
        a.ms - b.ms ||
        Number(b.verb === "snapshot") - Number(a.verb === "snapshot") ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    );
    const spans: WriterDepartureSpan[] = [];
    let away: WriterDepartureSpan | undefined;
    for (const { ms, verb } of motions) {
      if (verb === "join" || verb === "snapshot") {
        if (away && (away.from < ms || away.kicks))
          spans.push({ ...away, to: ms });
        away = undefined;
      } else if (!away) {
        away = { from: ms, ...(verb === "kick" ? { kicks: [ms] } : {}) };
      } else if (verb === "kick" && !away.kicks?.includes(ms)) {
        away = { ...away, kicks: [...(away.kicks ?? []), ms] };
      }
    }
    if (away) spans.push(away);
    if (spans.length) out.set(member, spans);
  }
  return out;
}

/**
 * Whether a member's time away voids their post at `ms` in `window` (ending
 * `end`): a Leave while it lasts; an authorized Kick inside the window from
 * the Kick on, "whatever Join follows". Never from before the window.
 */
export function departureCuts(
  window: Pick<WriterWindowView, "from">,
  ms: number,
  end: number,
  departures: readonly WriterDepartureSpan[],
): boolean {
  for (const { from, to = Infinity, kicks = [] } of departures) {
    if (from >= end || ms < Math.max(window.from, from)) continue;
    if (
      kicks.some(
        (at) => at >= Math.max(window.from, from) && at < end && at <= to,
      ) ||
      (to > window.from && ms < to)
    ) {
      return true;
    }
  }
  return false;
}

/** Whether `member` is away now (an open span), so no writer or manager. */
export function awayNow(departures: readonly WriterDepartureSpan[]): boolean {
  return departures.some((s) => s.to === undefined);
}

/** The held posts a manager reviews: messages and threaded replies only. */
export function reviewableHeld(kind: number): boolean {
  return kind === KIND_MESSAGE || kind === KIND_COMMENT;
}

// ── Judging ──────────────────────────────────────────────────────────────────

/** What moves to a writer address (CORD-03 §1 "What moves"). */
export function kindMoves(kind: number, locked = false): boolean {
  if (locked) return true;
  return (
    kind !== KIND_REACTION &&
    kind !== KIND_DELETE &&
    kind !== KIND_VOICE_PRESENCE &&
    kind !== KIND_VOICE_DIRECTIVE
  );
}

/**
 * The CORD-04 bit a write of `kind` needs from the Roster: "SEND_MESSAGES
 * for a post, ADD_REACTIONS for a reaction, CONNECT for presence" (CORD-03
 * §1 Locked). A deletion needs none here: "its signer's authority judges [it]
 * as everywhere".
 */
export function postBitFor(
  kind: number,
):
  | "SEND_MESSAGES"
  | "SEND_IN_THREADS"
  | "ADD_REACTIONS"
  | "CONNECT"
  | "VIEW_CHANNEL" {
  if (kind === KIND_COMMENT) return "SEND_IN_THREADS";
  if (kind === KIND_REACTION) return "ADD_REACTIONS";
  if (kind === KIND_VOICE_PRESENCE || kind === KIND_VOICE_DIRECTIVE) {
    return "CONNECT";
  }
  if (kind === KIND_DELETE) return "VIEW_CHANNEL";
  return "SEND_MESSAGES";
}

/**
 * Whether a write at `window`'s writer address carries a certificate that
 * covers it (CORD-03 §1): "a whole certificate covers every write; a scoped
 * one covers a reaction when its rights hold ADD_REACTIONS, voice presence and
 * directives when they hold CONNECT, and a deletion always … it never covers a
 * post, an edit, typing or a WebXDC signal". Scoped certificates exist only in
 * a Locked window. An epoch naming no certifier is judged on its window alone.
 */
function certified(
  write: JudgedWrite,
  window: WriterWindowView,
  j: WriterJudgment,
): boolean {
  if (!window.certifier) return true;
  const whole = verifyWriterCertificate(
    readWriterCertificate(write.tags),
    j.communityIdHex,
    j.channelIdHex,
    window.epoch,
    write.author,
    window.certifier,
  );
  if (whole) return true;
  // Posts, edits and signals (what moves outside a Locked window) need the
  // whole certificate; nothing else reaches a writer address unlocked.
  if (!window.locked || kindMoves(write.kind)) return false;
  const scoped = readScopedCertificate(write.tags);
  if (!scoped) return false;
  const k = write.kind;
  const covers =
    k === KIND_DELETE ||
    (k === KIND_REACTION && (scoped.rights & ADD_REACTIONS_BIT) !== 0n) ||
    ((k === KIND_VOICE_PRESENCE || k === KIND_VOICE_DIRECTIVE) &&
      (scoped.rights & CONNECT_BIT) !== 0n);
  return (
    covers &&
    verifyScopedCertificate(
      scoped,
      j.communityIdHex,
      j.channelIdHex,
      window.epoch,
      write.author,
      window.certifier,
    )
  );
}

/** The reader's facts for one Channel, at one moment. */
export interface WriterJudgment {
  communityIdHex: string;
  channelIdHex: string;
  owner: string;
  nowMs: number;
  /** The Community's current root epoch. */
  rootEpoch: number;
  /** When `root` was retired here (ms, exclusive); undefined when unknown. */
  rootCutoverMs?: (root: number) => number | undefined;
  ledger: WritersView;
  /** Whether `member` holds MANAGE_CHANNELS (by the Roster as it stands). */
  manages: (member: string) => boolean;
  /** Whether the Roster lets `member` make a write of `kind` here. */
  canSend: (member: string, kind: number) => boolean;
  /** Whether `member` is a member for posting (CORD-03 §1 "Departures"). */
  isMember: (member: string) => boolean;
  /** `member`'s spans away (see {@link foldWriterDepartures}). */
  departures?: (member: string) => readonly WriterDepartureSpan[];
  /**
   * The rumor ids the ledger's seal chain names, as far as it was walked
   * (`sealedRumorIds`). Below `seal.until` the read address holds only these;
   * absent reads as none, so an unwalked chain hides rather than admits.
   */
  sealed?: ReadonlySet<string>;
}

/**
 * - `stands`: the ledger stands behind it;
 * - `roster`: it is judged as in an open Channel (the caller's CORD-04 §8
 *   rules: a post collapses without SEND_MESSAGES, a reaction is ignored
 *   without ADD_REACTIONS);
 * - `held`: it doesn't stand (yet); the reader keeps it apart;
 * - `drop`: it never stands here.
 */
export type WriterVerdict = "stands" | "roster" | "held" | "drop";

/** A write as the judge reads it: its verified author and committed route. */
export interface JudgedWrite {
  /** The rumor id: what a seal chain names (CORD-03 §1 "Sealed history"). */
  rumorId?: string;
  author: string;
  kind: number;
  ms: number;
  tags: string[][];
  /** The writer address it was opened at, when known (see `OpenedEvent`). */
  writerAddress?: string;
}

function effectiveEnd(window: WriterWindowView, j: WriterJudgment): number {
  if (window.root !== undefined && window.root > j.rootEpoch) return -Infinity;
  if (window.root !== undefined && window.root < j.rootEpoch) {
    // A retired root never authenticates current posts; a missing cutoff
    // isn't permission.
    const cutoff = j.rootCutoverMs?.(window.root);
    if (cutoff === undefined && window.to === undefined) return -Infinity;
    return Math.min(window.to ?? Infinity, cutoff ?? Infinity);
  }
  return window.to ?? Infinity;
}

/**
 * Whether a write stands by the Writers ledger (CORD-03 §1 "What stands"),
 * judged at the address it came to: a writer address when it commits
 * `wepoch`, the read address otherwise. Banned authors, expired and
 * future-dated rumors are the caller's (`foldTimeline`) and are judged first.
 */
export function judgeWrite(
  write: JudgedWrite,
  j: WriterJudgment,
): WriterVerdict {
  const { author, kind, ms, tags } = write;
  const away = j.departures?.(author) ?? [];
  const writerEpoch = writerEpochOf(tags);
  const windows = j.ledger.windows;
  // "A wrap at the read address dated below `until` stands only as the seal
  // names it … what [a read by date] brings from below `until` is set aside,
  // as is a live arrival dated there." The sealer judged each listed wrap as
  // an arrival, so a listed one stands; anything else is set aside, a
  // manager's included, unflagged.
  const seal = j.ledger.seal;
  if (writerEpoch === undefined && seal && ms < seal.until) {
    return write.rumorId !== undefined && j.sealed?.has(write.rumorId)
      ? "stands"
      : "drop";
  }
  // "Anything that reaches it at the read address dated inside a quiet span is
  // dropped unopened, unkept and unflagged, a manager included, and never
  // stands, by the ledger or the Roster, except a post by the owner or a
  // MANAGE_CHANNELS holder."
  if (writerEpoch === undefined && inQuietSpan(j.ledger, ms)) {
    const post = kindMoves(kind);
    return post &&
      (author === j.owner || (j.isMember(author) && j.manages(author)))
      ? "stands"
      : "drop";
  }
  // "A post that came to a writer address the ledger it holds no longer
  // names stands nowhere": the epoch must still name the address it came to.
  const addressed =
    writerEpoch === undefined
      ? undefined
      : windows.find(
          (w) =>
            w.epoch === writerEpoch &&
            (write.writerAddress === undefined ||
              w.writer === write.writerAddress.toLowerCase()),
        );
  const movingWindow = windows.find(
    (w) => w.from <= ms && ms < effectiveEnd(w, j),
  );
  // "In a Locked window everything moves": judged by the window the write
  // came to, or at the read address the window its date falls in.
  const locked =
    writerEpoch !== undefined
      ? addressed?.locked === true
      : movingWindow?.locked === true;

  if (!kindMoves(kind, locked)) {
    // Reactions and voice stay at the read address outside a Locked window,
    // so at a writer address they never stand; a deletion "is judged by its
    // signer wherever it lands".
    if (writerEpoch !== undefined && kind !== KIND_DELETE) return "drop";
    return "roster";
  }

  if (writerEpoch !== undefined && !addressed) return "held";
  if (
    addressed &&
    ms >= effectiveEnd(addressed, j) &&
    addressed.root !== undefined &&
    addressed.root < j.rootEpoch
  ) {
    return "drop";
  }
  // "A post by the owner always stands, and so does one by a member, not
  // banned, who holds MANAGE_CHANNELS."
  if (author === j.owner || (j.isMember(author) && j.manages(author))) {
    return "stands";
  }
  const openAtPost = j.ledger.openWindows.some(
    ({ from, to }) => from <= ms && ms < (to ?? Infinity),
  );
  // At the read address outside writer windows, or at a writer address "while
  // the read address takes posts … when dated at or past its window's start".
  if (openAtPost && !movingWindow && (!addressed || ms >= addressed.from)) {
    return "roster";
  }
  // A Refounding retires the live writer but opens nothing; neither does a
  // truncated ledger.
  if (!addressed && !movingWindow) return "held";
  if (addressed) {
    const end = effectiveEnd(addressed, j);
    const stop = addressed.stops.get(author) ?? Infinity;
    const departed = departureCuts(addressed, ms, end, away);
    if (ms < end && ms < stop && !departed && certified(write, addressed, j)) {
      return "stands";
    }
    if (ms >= stop || departed) return "held";
  }
  // "… and one by a member the restricted Channel lets post dated less than
  // ten minutes past the entry that moved its address, since their client may
  // not have read the move." The Roster vouches only while the Channel is
  // restricted, and "reads the bit its kind needs".
  const move = movingWindow ?? addressed;
  if (
    move &&
    j.ledger.active &&
    ms >= move.from &&
    ms < move.from + TEN_MINUTES &&
    ms < (move.stops.get(author) ?? Infinity) &&
    !departureCuts(move, ms, effectiveEnd(move, j), away) &&
    j.isMember(author) &&
    j.canSend(author, kind)
  ) {
    return "stands";
  }
  return "held";
}
