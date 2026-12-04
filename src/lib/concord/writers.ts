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
  active?: { epoch: number; writer: string; root: number; locked: boolean };
}

// ── Certificates ─────────────────────────────────────────────────────────────

const ASCII = new TextEncoder();

function epochBytes(epoch: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(epoch));
  return out;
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
  const parts = [
    ASCII.encode("concord/writer-cert"),
    hexToBytes(communityIdHex),
    hexToBytes(channelIdHex),
    epochBytes(epoch),
    hexToBytes(writer),
  ];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return sha256(all);
}

/** The id of the unsigned kind 3320 event a certificate signs. */
export function writerCertificateId(
  communityIdHex: string,
  channelIdHex: string,
  epoch: number,
  writer: string,
  certifier: string,
): string {
  return getEventHash({
    pubkey: certifier,
    created_at: 0,
    kind: KIND_WRITER_CERT,
    tags: [
      [
        "digest",
        bytesToHex(
          writerCertificateDigest(communityIdHex, channelIdHex, epoch, writer),
        ),
      ],
    ],
    content: "",
  });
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

/** The CORD-04 bit a post of `kind` needs from the Roster. */
export function postBitFor(kind: number): "SEND_MESSAGES" | "SEND_IN_THREADS" {
  return kind === KIND_COMMENT ? "SEND_IN_THREADS" : "SEND_MESSAGES";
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

  if (!kindMoves(kind)) {
    // Reactions and voice stay at the read address outside a Locked window;
    // a deletion "is judged by its signer wherever it lands". Locked windows
    // and their scoped certificates are not read yet: at a writer address
    // these never stand.
    if (writerEpoch !== undefined && kind !== KIND_DELETE) return "drop";
    return "roster";
  }

  const movingWindow = windows.find(
    (w) => w.from <= ms && ms < effectiveEnd(w, j),
  );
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
    if (
      ms < end &&
      ms < stop &&
      !departed &&
      (!addressed.certifier ||
        verifyWriterCertificate(
          readWriterCertificate(tags),
          j.communityIdHex,
          j.channelIdHex,
          addressed.epoch,
          author,
          addressed.certifier,
        ))
    ) {
      return "stands";
    }
    if (ms >= stop || departed) return "held";
  }
  // "… and one by a member the restricted Channel lets post dated less than
  // ten minutes past the entry that moved its address, since their client may
  // not have read the move." The Roster vouches only while the Channel is
  // restricted.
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
