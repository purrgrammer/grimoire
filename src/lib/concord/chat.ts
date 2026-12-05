/**
 * Chat Plane decode and timeline fold (CORD-03).
 *
 * Ported from armada `bc19d1f` (`src/concord/lib/chat.ts`), read half only.
 *
 * Narrowed on purpose. Armada's fold additionally handles polls, poll votes,
 * calendar events, RSVPs, WebXDC and its flood/pause display heuristics; none
 * of that is ported. The kinds that carry standalone CONTENT (polls, calendar
 * events) still land in the timeline pool so grimoire's kind registry renders
 * them rather than dropping them silently. The kinds that are SIDE events
 * referencing another rumor (votes, RSVPs) are skipped: a vote has no meaning
 * as a timeline row, and rendering one would be worse than omitting it.
 *
 * Private zaps (CORD.md, kind 9735) ARE folded — verified against their own
 * payment proof and handed over per target — but never as timeline rows: the
 * reader decides how to draw them.
 *
 * On-chain zaps (kind 8333) are folded the same way with one difference the
 * fold cannot paper over. A Lightning zap's proof is local arithmetic, so the
 * fold checks it inline and a zap that fails is no zap. An on-chain zap's proof
 * is a transaction on a chain the fold cannot reach without becoming async and
 * impure — which it must not — so the fold does what it CAN do synchronously
 * (transaction-id shape, at least one recipient, self-zap rejection, one row
 * per transaction) and hands over the sender's UNVERIFIED claim, in
 * `onchainZaps` rather than in `zaps`. That separation is the point:
 * `ZapEntry.sats` means "proven", and nothing unproven may be typed as one.
 * The reader completes the proof before drawing a number.
 *
 * What is NOT narrowed, and must not be: the decode gate (encrypted seal,
 * channel binding, retired-epoch cutoff), banned-author dropping, the CORD-08
 * expiry refusal, the edit rule, and the in-batch delete pass.
 */

import {
  citationFromTags,
  type AuthorityCitation,
} from "@/lib/concord/edition";
import { citationSatisfied, type FoldedControl } from "@/lib/concord/control";
import { isHeldMessage } from "@/lib/concord/clock";
import { isExpired, timerNoticeSeconds } from "@/lib/concord/disappearing";
import {
  canActOnMember,
  isAuthorized,
  Permissions,
  permsContain,
} from "@/lib/concord/roles";
import {
  channelPermissionsOf,
  collapsesPostsIn,
  timeoutRunsAt,
  type MemberTimeout,
} from "@/lib/concord/roles-v2";
import {
  KIND_CALENDAR_DATE,
  KIND_CALENDAR_TIME,
  KIND_COMMENT,
  KIND_DELETE,
  KIND_EDIT,
  KIND_MESSAGE,
  KIND_POLL,
  KIND_REACTION,
  KIND_SEAL_ENCRYPTED,
  KIND_TIMER_NOTICE,
  KIND_ONCHAIN_ZAP,
  KIND_ZAP,
} from "@/lib/concord/kinds";
import { verifyZapRumor, type ZapEntry } from "@/lib/concord/zaps";
import {
  dedupeOnchainZaps,
  parseOnchainZapRumor,
  type OnchainZapClaim,
} from "@/lib/onchain-zap";
import type { NostrRumor } from "@/lib/concord/rumor";
import {
  checkChannelBinding,
  openWrap,
  StreamError,
  type OpenedEvent,
} from "@/lib/concord/stream";
import type { Channel, Community } from "@/lib/concord/types";
import { bytesToHex } from "@/lib/concord/derive";
import {
  awayNow,
  judgeWrite,
  postBitFor,
  reviewableHeld,
  type LedgerSeal,
  type WriterDepartureSpan,
  type WriterJudgment,
  type WriterVerdict,
  type WritersView,
} from "@/lib/concord/writers";
import { sealedRumorIds } from "@/lib/concord/sealed-history";

/** An opened chat event with its VERIFIED channel/epoch coordinate. */
export interface OpenedChat extends OpenedEvent {
  channelIdHex: string;
  epoch: bigint;
}

// ── Decode-once cache ────────────────────────────────────────────────────────

/**
 * `wrapId|channelIdHex` → opened, or null for a remembered failure.
 *
 * Keyed PER CHANNEL so one channel's "not my key" cannot poison another's
 * decode of the same wrap id.
 */
const decodeMemo = new Map<string, OpenedChat | null>();

/** Memo keys that failed as "no held stream key" — retryable after a rekey. */
const skippedNoKey = new Set<string>();

/** Forget remembered no-key failures (a caught-up rekey may now decode them). */
export function forgetChatSkips(): void {
  for (const id of skippedNoKey) decodeMemo.delete(id);
  skippedNoKey.clear();
}

/** Test seam: forget every decode, including successes. */
export function _resetChatDecodeForTests(): void {
  decodeMemo.clear();
  skippedNoKey.clear();
  deletedReactionIds.clear();
  zapVerdicts.clear();
}

function openOne(wrap: NostrRumor, channel: Channel): OpenedChat | null {
  const memoKey = `${wrap.id}|${channel.idHex}`;
  const cached = decodeMemo.get(memoKey);
  if (cached !== undefined) return cached;

  const stream = channel.streams.find((s) => s.group.pk === wrap.pubkey);
  const writer = stream
    ? undefined
    : channel.writers?.find((w) => w.pk === wrap.pubkey);
  if (writer) {
    // Only a success is remembered. The wrap's signature is the write gate
    // here and it isn't part of the wrap id, so a copy one relay mangled must
    // not shut out the genuine one; nor must a read key not caught up yet.
    const opened = openWriterWrap(wrap, channel, writer.epoch);
    if (opened) decodeMemo.set(memoKey, opened);
    return opened;
  }
  if (!stream) {
    // Remembered as RETRYABLE: a rekey we have not caught up with yet may hand
    // us the key later, and a permanent "no" would keep the history dark.
    decodeMemo.set(memoKey, null);
    skippedNoKey.add(memoKey);
    return null;
  }
  const opened = openReadWrap(wrap, channel, stream);
  decodeMemo.set(memoKey, opened);
  return opened;
}

/** The read-address half of {@link openOne}, uncached. */
function openReadWrap(
  wrap: NostrRumor,
  channel: Channel,
  stream: Channel["streams"][number],
): OpenedChat | null {
  try {
    const ev = openWrap(wrap, stream.group);
    // Chat seals MUST be encrypted (CORD-02 §5). A plaintext seal would make
    // the message a standalone signed artifact any relay could display.
    if (ev.sealKind !== KIND_SEAL_ENCRYPTED) {
      throw new Error("chat seal must be encrypted");
    }
    checkChannelBinding(ev, channel.idHex, stream.epoch);
    // A retired epoch is sealed history, not a live channel: the superseding
    // rotation's publish time is a hard cutoff, and anything sealed under the
    // old key but dated after it is refused. Key possession alone must not keep
    // an ejected member writing into epochs the community rotated away from —
    // the roster and banlist cannot drop what they cannot attribute in time.
    if (stream.retiredAt !== undefined && ev.createdAt > stream.retiredAt) {
      throw new Error("sealed under a retired epoch after its rotation");
    }
    return { ...ev, channelIdHex: channel.idHex, epoch: stream.epoch };
  } catch {
    return null;
  }
}

/**
 * Open a wrap a seal page lists (CORD-03 §1 "Sealed history"), at the plane
 * `planePk`, bypassing the decode memo. The memo is keyed by the wrap id a
 * relay CLAIMS; a listed id is trusted only once recomputed (`listedBy`), and
 * a forged copy opened earlier under the same claimed id must not answer for
 * the real one.
 */
export function openListedWrap(
  wrap: NostrRumor,
  channel: Channel,
  planePk: string,
): OpenedChat | null {
  if (wrap.pubkey !== planePk) return null;
  for (const stream of channel.streams) {
    if (stream.group.pk !== planePk) continue;
    const opened = openReadWrap(wrap, channel, stream);
    if (opened) return opened;
  }
  return null;
}

/**
 * Open a wrap served at one of a restricted Channel's writer addresses
 * (CORD-03 §1). The address signs the wrap, so its signature is checked (it is
 * what says a writer key published it); the encryption is the Channel's READ
 * key, at whichever read epoch the rumor commits, so each held read key is
 * tried until one opens it. The rumor must then bind this Channel, that read
 * epoch, and exactly this writer epoch (`wepoch`, CORD-03 §3).
 *
 * Opening proves only where it came from. Whether it stands is the Writers
 * ledger's call, made at read time (`judgeWrite`).
 */
function openWriterWrap(
  wrap: NostrRumor,
  channel: Channel,
  writerEpoch: number,
): OpenedChat | null {
  for (const read of channel.streams) {
    let ev;
    try {
      ev = openWrap(wrap, {
        pk: wrap.pubkey,
        convKey: read.group.convKey,
        restricted: true,
      });
    } catch (e) {
      // Another read epoch's key: try the next one.
      if (e instanceof StreamError && e.code === "decrypt") continue;
      return null;
    }
    try {
      if (ev.sealKind !== KIND_SEAL_ENCRYPTED) return null;
      checkChannelBinding(ev, channel.idHex, read.epoch, writerEpoch);
      if (read.retiredAt !== undefined && ev.createdAt > read.retiredAt) {
        return null;
      }
      return {
        ...ev,
        channelIdHex: channel.idHex,
        epoch: read.epoch,
        writerAddress: wrap.pubkey,
      };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Drop stored events that violate their epoch's retirement cutoff.
 *
 * {@link openOne} refuses these at ingest, but rows written before the rotation
 * was adopted locally — or by a client that predates cutoffs — are already in
 * the store, so the READ side applies the same rule. A retired epoch has to be
 * history everywhere, not just for freshly-arriving wraps.
 */
export function filterEpochCutoff(
  events: OpenedChat[],
  channel: Channel,
): OpenedChat[] {
  let cutoffs: Map<string, number> | undefined;
  for (const s of channel.streams) {
    if (s.retiredAt === undefined) continue;
    (cutoffs ??= new Map()).set(s.epoch.toString(), s.retiredAt);
  }
  if (!cutoffs) return events;
  const caps = cutoffs;
  return events.filter((ev) => {
    const cap = caps.get(ev.epoch.toString());
    return cap === undefined || ev.createdAt <= cap;
  });
}

/**
 * Max unbroken main-thread time (ms) spent decoding before yielding.
 *
 * Time-based rather than a fixed wrap count, so a slow phone yields sooner than
 * a fast desktop instead of both blocking for a fixed number of Schnorr
 * verifies. Kept well under 16ms so the input pipeline has room between slices.
 */
const DECODE_SLICE_MS = 5;

/**
 * Open a batch of sealed wraps for one channel, memoized and time-sliced.
 *
 * Each wrap costs two synchronous NIP-44 decrypts plus a Schnorr verify, so a
 * large first decode in one unbroken loop freezes the UI for its duration.
 * Skips — foreign epochs, malformed, spliced — are silent.
 */
export async function openChatBatch(
  wraps: NostrRumor[],
  channel: Channel,
  opts?: { signal?: AbortSignal },
): Promise<OpenedChat[]> {
  const out: OpenedChat[] = [];
  let sliceStart = Date.now();
  for (let i = 0; i < wraps.length; i++) {
    if (opts?.signal?.aborted) break;
    const opened = openOne(wraps[i], channel);
    if (opened) out.push(opened);
    if (i + 1 < wraps.length && Date.now() - sliceStart >= DECODE_SLICE_MS) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      sliceStart = Date.now();
    }
  }
  return out;
}

// ── Tag helpers ──────────────────────────────────────────────────────────────

/**
 * The thread-root rumor id a message belongs to, or undefined for a top-level
 * message.
 *
 * Threaded replies are NIP-22 kind-1111 comments carrying the root in their
 * uppercase `E` tag. A kind-9 `q` tag is an INLINE quote-reply per NIP-C7 — a
 * timeline row, not a thread — so it is deliberately NOT treated as a root.
 * Conflating the two is a rendering bug in every other client.
 */
export function replyTargetOf(ev: {
  kind: number;
  tags: string[][];
}): string | undefined {
  return ev.kind === KIND_COMMENT
    ? ev.tags.find((t) => t[0] === "E")?.[1]
    : undefined;
}

/** Reactions, edits and deletes name their target rumor with an `e` tag. */
export function eTargetOf(ev: { tags: string[][] }): string | undefined {
  return ev.tags.find((t) => t[0] === "e")?.[1];
}

/** One emoji key: a `:shortcode:` collapses to its bare name. */
function reactionContentKey(content: string): string {
  const shortcode = /^:([a-zA-Z0-9_-]+):$/.exec(content.trim());
  return shortcode ? shortcode[1] : content.trim();
}

// ── The fold ─────────────────────────────────────────────────────────────────

export interface ChatModeration {
  /**
   * Banned author pubkeys — every event from them is dropped (CORD-04 §4).
   *
   * This is the ONLY author-identity drop an honest client performs. Nothing
   * here filters on epoch: a retired epoch's key is held by everyone who ever
   * had it, but CORD-02 §5 makes an author seen publishing observably present
   * and a self-signed Join unsuppressable, and CORD-04 §6 makes the Banlist the
   * removal that enforces. An allow-list gate over retired-epoch history would
   * invert both, and would hide real history from exactly the clients whose
   * local anchors are thinnest.
   */
  banned: Set<string>;
  /**
   * Whether `deleter` may delete a message by `author` (MANAGE_MESSAGES).
   *
   * `citation` is the delete rumor's `vac` (CORD-04 §5) — the Grant the deleter
   * claims their rank under. A non-owner moderation delete without a resolvable
   * one PARKS: the permission check alone would honor an actor whose demotion
   * this client has not synced yet. A self-delete is not an authority action and
   * never carries one.
   */
  canDelete: (
    deleter: string,
    author: string,
    action?: { citation?: AuthorityCitation; ms: number },
  ) => boolean;
  /**
   * Whether `author` may be believed about a disappearing-messages timer change
   * (CORD-08 §4): holds MANAGE_METADATA in the fold. A kind-1740 notice is
   * informational — the metadata fold is the authority — but display is gated
   * like an authority claim, or anyone could spell the tag.
   */
  canSetTimer?: (author: string) => boolean;
  /**
   * Whether `author` could make a post here (CORD-04 §8: SEND_MESSAGES in this
   * Channel, by the Roster as it stands). A post that fails is COLLAPSED,
   * never dropped: it stays in `messages`, flagged in `collapsed`, and the
   * reader can expand it. Absent means nothing is judged.
   */
  canPost?: (author: string) => boolean;
  /**
   * Whether `author` could react here (CORD-04 §8: ADD_REACTIONS). A reaction
   * that fails is not counted, shown or listed — ignored, never deleted, so a
   * Roster that gives the bit back counts it again.
   */
  canReact?: (author: string) => boolean;
  /**
   * Whether a Timeout of `author`'s runs at `atSecs` (CORD-04 §8). A post
   * dated, or edited, inside the window is collapsed like one its author
   * couldn't make — in every Channel, since a Timeout reaches the whole
   * Community.
   */
  timedOut?: (author: string, atSecs: number) => boolean;
  /**
   * A restricted Channel's Writers ledger verdict on a write (CORD-03 §1).
   * Present only where the Channel keeps a ledger. `held` and `drop` are not
   * shown; `roster` is judged as in an open Channel (`canPost`, `canReact`);
   * `stands` stands by the ledger, whatever SEND_MESSAGES the Roster now
   * reads.
   */
  judgeWrite?: (ev: OpenedChat) => WriterVerdict;
  /**
   * Whether this reader manages the Channel (the owner, or an unbanned
   * present member holding MANAGE_CHANNELS): it sees a held message flagged
   * as from an unauthorized poster, where every other reader sees nothing
   * (CORD-03 §1 "Held posts").
   */
  reviewsHeld?: boolean;
  /** The reader: "its own posts it keeps" (CORD-03 §1 "Take-backs"). */
  self?: string;
  /**
   * The tombstone's ms when the Community is dissolved (CORD-02 §9): "nothing
   * new is honored". A write dated after it is not shown, counted or applied,
   * the reader's own included; the one carve-out is the spec's, a member's
   * delete of their own past message.
   */
  dissolvedAtMs?: number;
  /**
   * The Community and Channel a held post counts against, for the 16 MiB
   * Community budget (CORD-03 §1 "Held posts"). Set with `judgeWrite`.
   */
  heldScope?: { communityIdHex: string; channelIdHex: string };
}

/** CORD-03 §1: at most this many held wraps per Channel, and per author. */
export const HELD_CHANNEL_CAP = 500;
export const HELD_AUTHOR_CAP = 50;
/** CORD-03 §1: "4 MiB of them" per Channel. */
export const HELD_CHANNEL_BYTES = 4 * 1024 * 1024;

/** CORD-03 §1: "past a Community's 16 MiB". */
export const HELD_COMMUNITY_BYTES = 16 * 1024 * 1024;

/**
 * How many held wraps each Channel keeps under the Community budget: "past a
 * Community's 16 MiB, the Channel holding the most gives up its furthest
 * first, so one Channel's flood never empties another." Each list is a
 * Channel's held wrap sizes after its own caps, nearest to now first. Ties
 * between Channels holding as much go to the lower channel id.
 */
export function communityHeldKeep(
  perChannel: ReadonlyMap<string, readonly number[]>,
  budget: number = HELD_COMMUNITY_BYTES,
): Map<string, number> {
  const keep = new Map<string, number>();
  const bytes = new Map<string, number>();
  let total = 0;
  for (const [channel, sizes] of perChannel) {
    keep.set(channel, sizes.length);
    const sum = sizes.reduce((n, s) => n + s, 0);
    bytes.set(channel, sum);
    total += sum;
  }
  while (total > budget) {
    let most: string | undefined;
    for (const [channel, sum] of bytes) {
      if ((keep.get(channel) ?? 0) === 0) continue;
      const held = bytes.get(most ?? "") ?? -1;
      if (
        most === undefined ||
        sum > held ||
        (sum === held && channel < most)
      ) {
        most = channel;
      }
    }
    if (most === undefined) break;
    const n = keep.get(most)! - 1;
    const size = perChannel.get(most)![n];
    keep.set(most, n);
    bytes.set(most, bytes.get(most)! - size);
    total -= size;
  }
  return keep;
}

/**
 * Each Channel's held wrap sizes as this session last folded them, per
 * reader and Community: what the Community budget is judged over. A Channel not folded
 * this session holds nothing here, so the budget is judged over what the
 * reader has read, like the held posts themselves.
 */
const heldSizes = new Map<string, Map<string, number[]>>();

/** Forget the held sizes (tests; sign-out). */
export function resetHeldBudget(): void {
  heldSizes.clear();
}

/** NIP-44 v2's padded plaintext length. */
function nip44PaddedLen(len: number): number {
  if (len <= 32) return 32;
  const next = 1 << (Math.floor(Math.log2(len - 1)) + 1);
  const chunk = next <= 256 ? 32 : next / 8;
  return chunk * (Math.floor((len - 1) / chunk) + 1);
}

/** The base64 length of a NIP-44 v2 payload over `len` plaintext bytes. */
function nip44PayloadLen(len: number): number {
  // version + nonce + length prefix + padded plaintext + MAC
  return Math.ceil((1 + 32 + 2 + nip44PaddedLen(len) + 32) / 3) * 4;
}

/** What a signed event's JSON adds around its `content` and `tags`. */
const EVENT_FRAME_BYTES = 360;

/**
 * The size of the wrap that carried a rumor, estimated from the rumor: the
 * store keeps rumors, not wraps, and the held cap is counted in wraps. An
 * encrypted seal around the rumor, an encrypted wrap around the seal.
 */
export function estimatedWrapBytes(ev: {
  content: string;
  tags: string[][];
}): number {
  const rumor =
    new TextEncoder().encode(JSON.stringify([ev.content, ev.tags])).length +
    EVENT_FRAME_BYTES;
  const seal = nip44PayloadLen(rumor) + EVENT_FRAME_BYTES;
  return nip44PayloadLen(seal) + EVENT_FRAME_BYTES + 80;
}

/** The Community facts a Writers ledger judgment reads (CORD-03 §1). */
export interface WriterContext {
  rootEpoch: number;
  /** When a retired root epoch's planes stopped taking posts (ms, exclusive). */
  rootCutoverMs?: (root: number) => number | undefined;
  /** Each member's spans away, from the Guestbook (`foldWriterDepartures`). */
  departures?: ReadonlyMap<string, readonly WriterDepartureSpan[]>;
  /** The reader's pubkey. */
  self?: string;
  /**
   * The rumor ids a Channel's seal chain names (CORD-03 §1 "Sealed
   * history"), as far as this session walked it.
   */
  sealed?: (channelIdHex: string, seal: LedgerSeal) => ReadonlySet<string>;
}

/** {@link WriterContext} from the held Community. */
export function writerContextOf(
  community: Pick<Community, "rootEpoch" | "heldRoots"> &
    Partial<Pick<Community, "idHex">>,
): WriterContext {
  const communityIdHex = community.idHex;
  return {
    ...(communityIdHex
      ? {
          sealed: (channelIdHex: string, seal: LedgerSeal) =>
            sealedRumorIds(communityIdHex, channelIdHex, seal),
        }
      : {}),
    rootEpoch: Number(community.rootEpoch),
    rootCutoverMs: (root) => {
      const held = community.heldRoots.find((r) => Number(r.epoch) === root);
      return held?.retiredAt === undefined
        ? undefined
        : (held.retiredAt + 1) * 1000;
    },
  };
}

/** Why a post is collapsed (CORD-04 §8). */
export type CollapseReason = "permission" | "timeout" | "held";

/** The kinds that become a timeline row: what CORD-04 §8 calls a post. */
export function isTimelinePostKind(kind: number): boolean {
  return (
    kind === KIND_MESSAGE ||
    kind === KIND_COMMENT ||
    kind === KIND_POLL ||
    kind === KIND_CALENDAR_DATE ||
    kind === KIND_CALENDAR_TIME
  );
}

/**
 * The moderation wiring a fold of one community's chat needs.
 *
 * Extracted so the two readers of a channel's history — the timeline and the
 * local search — cannot wire it differently. A search result the timeline
 * would refuse to render is the whole failure mode search has to avoid, and it
 * would arrive as a slightly different `canDelete` rather than as anything a
 * reviewer would spot.
 */
export function chatModerationOf(
  folded: FoldedControl,
  communityId: Uint8Array,
  channelIdHex?: string,
  timeouts?: ReadonlyMap<string, MemberTimeout>,
  nowSecs: number = Math.floor(Date.now() / 1000),
  writerContext?: WriterContext,
): ChatModeration {
  const ledger = channelIdHex
    ? folded.writers?.get(channelIdHex.toLowerCase())
    : undefined;
  return {
    banned: folded.banned,
    canDelete: (deleter, author, action) =>
      deleter !== author &&
      canActOnMember(
        folded.roster,
        deleter,
        folded.ownerHex,
        author,
        Permissions.MANAGE_MESSAGES,
      ) &&
      citationSatisfied(folded, communityId, deleter, action?.citation),
    canSetTimer: (author) =>
      isAuthorized(
        folded.roster,
        author,
        folded.ownerHex,
        Permissions.MANAGE_METADATA,
      ),
    ...(channelIdHex && folded.rolesV2
      ? channelGates(folded, channelIdHex, ledger !== undefined)
      : {}),
    ...(channelIdHex && ledger
      ? writerJudge(
          folded,
          bytesToHex(communityId),
          channelIdHex.toLowerCase(),
          ledger,
          nowSecs,
          writerContext,
        )
      : {}),
    ...(timeouts && timeouts.size > 0
      ? {
          // A Timeout "runs only while `until` is in the future" (CORD-04
          // §8): once it ends, what was posted during it shows again.
          timedOut: (author: string, atSecs: number) => {
            const t = timeouts.get(author);
            return (
              author !== folded.ownerHex &&
              timeoutRunsAt(t, nowSecs) &&
              timeoutRunsAt(t, atSecs)
            );
          },
        }
      : {}),
  };
}

/**
 * CORD-04 §8's two reader rules for one Channel of a Community on Roles v2.
 *
 * Resolution is per author and memoized for the life of the moderation
 * object, which is one fold of one Channel. A permission this client cannot
 * resolve (a fold rehydrated without its library state, policy still
 * settling) judges nothing: an unknown is never a deny.
 */
function channelGates(
  folded: FoldedControl,
  channelIdHex: string,
  keepsLedger = false,
): Pick<ChatModeration, "canPost" | "canReact"> {
  const memo = new Map<string, bigint | undefined>();
  const perms = (author: string) => {
    if (!memo.has(author)) {
      memo.set(author, channelPermissionsOf(folded, channelIdHex, author));
    }
    return memo.get(author);
  };
  const holds = (author: string, bit: bigint) => {
    if (author === folded.ownerHex) return true;
    const p = perms(author);
    return p === undefined || permsContain(p, bit);
  };
  return {
    // With a Writers ledger, `canPost` reaches only what the ledger hands
    // back to the Roster (`judgeWrite` → `roster`).
    ...(keepsLedger || collapsesPostsIn(folded, channelIdHex)
      ? {
          canPost: (author: string) => holds(author, Permissions.SEND_MESSAGES),
        }
      : {}),
    canReact: (author) => holds(author, Permissions.ADD_REACTIONS),
  };
}

/**
 * The Writers ledger judge for one Channel (CORD-03 §1), memoized per rumor
 * for the life of the moderation object (one fold).
 *
 * Membership for posting (the Guestbook's departures) isn't read yet: every
 * author counts as present. A permission this client cannot resolve (a fold
 * rehydrated without its library state) is unknown, never a deny, as on the
 * open path; the ledger itself persists with the fold.
 */
function writerJudge(
  folded: FoldedControl,
  communityIdHex: string,
  channelIdHex: string,
  ledger: WritersView,
  nowSecs: number,
  context: WriterContext | undefined,
): Pick<ChatModeration, "judgeWrite" | "reviewsHeld" | "self" | "heldScope"> {
  const verdicts = new Map<string, WriterVerdict>();
  const judgment = writerJudgmentOf(
    folded,
    communityIdHex,
    channelIdHex,
    ledger,
    nowSecs,
    context,
  );
  const { isMember, manages } = judgment;
  const self = context?.self;
  return {
    judgeWrite: (ev) => {
      let verdict = verdicts.get(ev.rumorId);
      if (verdict === undefined) {
        verdict = judgeWrite(ev, judgment);
        verdicts.set(ev.rumorId, verdict);
      }
      return verdict;
    },
    heldScope: { communityIdHex, channelIdHex },
    ...(self
      ? {
          self,
          reviewsHeld:
            self === folded.ownerHex || (isMember(self) && manages(self)),
        }
      : {}),
  };
}

/**
 * The facts the Writers ledger judges one Channel's writes by (CORD-03 §1),
 * as this reader holds them. The send path judges its own write with the
 * very same facts before signing it, so what it sends stands for itself.
 */
export function writerJudgmentOf(
  folded: FoldedControl,
  communityIdHex: string,
  channelIdHex: string,
  ledger: WritersView,
  nowSecs: number,
  context: WriterContext | undefined,
): WriterJudgment {
  const departures = (member: string) => context?.departures?.get(member) ?? [];
  // "A member who left or was removed is no writer or manager"; the owner is
  // always a member. Absence from the Guestbook is no departure.
  const isMember = (member: string) =>
    member === folded.ownerHex || !awayNow(departures(member));
  const manages = (member: string) =>
    !folded.banned.has(member) &&
    isAuthorized(
      folded.roster,
      member,
      folded.ownerHex,
      Permissions.MANAGE_CHANNELS,
    );
  const holds = (author: string, bit: bigint) => {
    if (author === folded.ownerHex) return true;
    const p = channelPermissionsOf(folded, channelIdHex, author);
    return p === undefined || permsContain(p, Permissions.VIEW_CHANNEL | bit);
  };
  return {
    communityIdHex,
    channelIdHex,
    owner: folded.ownerHex,
    nowMs: nowSecs * 1000,
    rootEpoch: context?.rootEpoch ?? 0,
    ...(context?.rootCutoverMs ? { rootCutoverMs: context.rootCutoverMs } : {}),
    ledger,
    manages,
    canSend: (member: string, kind: number) =>
      holds(member, Permissions[postBitFor(kind)]),
    isMember,
    departures,
    ...(ledger.seal && context?.sealed
      ? { sealed: context.sealed(channelIdHex, ledger.seal) }
      : {}),
  };
}

/** A tallied reaction: reactors (pubkey → rumorId) plus any custom-emoji URL. */
export interface ReactionEntry {
  reactors: Map<string, string>;
  url?: string;
}

/** A message a MODERATOR removed, kept so the reader can be told it existed. */
export interface RemovedMessage {
  /** The message that was removed — its author, id and time, not its content. */
  target: OpenedChat;
  /** The moderator whose authorized kind-5 removed it. */
  deleter: string;
  /** Millisecond time of the removed message (not of the delete). */
  ms: number;
}

export interface FoldedTimeline {
  /** Surviving messages, sorted by `ms` ascending. */
  messages: OpenedChat[];
  /** target rumor id → emoji → tally. */
  reactions: Map<string, Map<string, ReactionEntry>>;
  /**
   * target rumor id → VERIFIED private zaps (CORD.md §4), earliest first.
   *
   * A zap whose proof does not check out never appears here, and one settled
   * payment appears at most once per channel — see the dedup pass in
   * {@link foldTimeline}.
   */
  zaps: Map<string, ZapEntry[]>;
  /**
   * target rumor id → on-chain zap CLAIMS (kind 8333), earliest first.
   *
   * Deliberately not `ZapEntry`: these carry no verified amount, because
   * verifying one means fetching a Bitcoin transaction and this fold is pure
   * and synchronous. Every claim here has passed the checks that need no
   * network — well-formed txid, at least one recipient, not a self-zap, one
   * claim per transaction — and nothing more. A reader MUST run it through
   * `useOnchainZap` before displaying any amount.
   */
  onchainZaps: Map<string, OnchainZapClaim[]>;
  /**
   * Authorized disappearing-messages timer notices (kind 1740, CORD-08 §4),
   * sorted by `ms` ascending. Not messages — a reader interleaves them as
   * centered notice rows.
   */
  timerNotices: OpenedChat[];
  /**
   * Moderator removals, sorted by target `ms` ascending — the facts a tombstone
   * row is drawn from.
   *
   * A SELF-delete is never in here, deliberately. A member scrubbing their own
   * past message is the one erasure CORD-02 §9 protects even after a community
   * is dissolved, and a row saying "something was here" would advertise exactly
   * what they removed. Their message stays a silent gap; only a removal someone
   * ELSE performed is announced, because that is an act of moderation the
   * community's members are entitled to see happened.
   */
  removed: RemovedMessage[];
  /**
   * The `created_at` (seconds) of the NEAREST message withheld for being dated
   * ahead of the fold's clock (CORD-03 §3), or undefined when none was.
   *
   * A held message is in the store and in `opened`, just not in `messages`
   * yet. The reader re-folds when this comes due — see `holdReleaseAtMs` — and
   * the message then shows, counts and announces as if it had arrived then.
   */
  heldUntil?: number;
  /**
   * Rumor id → why, for messages in `messages` whose author couldn't post them
   * here or posted them while timed out (CORD-04 §8). Collapsed by default,
   * expandable, never removed.
   */
  collapsed: Map<string, CollapseReason>;
}

/**
 * Reaction rumor ids deleted by a kind-5, remembered ACROSS folds.
 *
 * The store's NIP-09 pass only sees deletes in the same write batch, so a
 * reaction re-delivered by a relay echo in a later batch is re-added. This set
 * keeps such a reaction removed instead of resurrecting it.
 */
const deletedReactionIds = new Set<string>();
const DELETED_REACTION_CAP = 8192;

/**
 * zap rumor id → its verdict (payment hash, or null for "fails the proof").
 *
 * A rumor's tags never change, so the hash and the invoice decode are done once
 * per session instead of on every fold — a channel re-folds on each write batch.
 */
const zapVerdicts = new Map<string, string | null>();
const ZAP_VERDICT_CAP = 8192;

/**
 * Mark a reaction rumor id deleted NOW, before the kind-5 is sealed and stored,
 * so the removal shows immediately rather than after the send round-trips.
 */
export function markReactionDeleted(rumorId: string): void {
  if (deletedReactionIds.size >= DELETED_REACTION_CAP) {
    deletedReactionIds.delete(
      deletedReactionIds.values().next().value as string,
    );
  }
  deletedReactionIds.add(rumorId);
}

/**
 * Fold a batch of opened chat events into the channel timeline: drop banned
 * authors and expired rumors, apply edits (author-only, latest by `ms`), and
 * tally reactions per target.
 *
 * Deletes are applied HERE and nowhere else. Nothing ever removes a row from
 * the store — `writeChatRumors` only puts — so the kind-5 and the message it
 * names both stay on disk and this pass re-applies the removal on every read.
 * That is deliberate rather than incidental: a tombstone row needs both events
 * to still exist, and a physical delete would leave the reader with an
 * unexplained gap and no way to say who made it. (Armada does delete the row;
 * CORD.md §405 authorizes a moderator's delete without mandating removal, so the
 * two clients differ here and both are honest.)
 *
 * The removal is not silent for a moderator's delete: `removed` carries the
 * target and the deleter so the reader is told a message was taken down. A
 * self-delete leaves nothing behind — see {@link FoldedTimeline.removed}.
 *
 * `nowSecs` is the fold's one clock — for expiry, and for holding a message
 * dated ahead of it (CORD-03 §3). Injectable so the hold can be tested without
 * waiting for the wall clock; callers in the app leave it to default.
 */
export function foldTimeline(
  opened: OpenedChat[],
  moderation?: ChatModeration,
  nowSecs: number = Math.floor(Date.now() / 1000),
): FoldedTimeline {
  const byId = new Map<string, OpenedChat>();
  // target rumor id → (deleter → their citation + the delete's own ms). Both
  // have to survive: collapsing to a bare author set is what makes the authority
  // check permission-only, and the ms is what tells a delete that predates a
  // tombstone from one published after it.
  const deletes = new Map<
    string,
    Map<string, { citation?: AuthorityCitation; ms: number }>
  >();
  // ALL edits per target — author validity is judged in the apply phase, or a
  // non-author's later "edit" would suppress the author's legitimate one.
  const edits = new Map<
    string,
    Array<{ author: string; content: string; ms: number }>
  >();
  const reactions = new Map<string, Map<string, ReactionEntry>>();
  // Verified zaps, deduped by payment hash after the loop: a published proof is
  // visible to every member, so without that pass anyone could replay someone
  // else's — as their own zap, or on another message (CORD.md §4).
  const zapCandidates: Array<{
    target: string;
    hash: string;
    ms: number;
    entry: ZapEntry;
  }> = [];
  // On-chain zap claims, deduped by transaction id after the loop for the same
  // reason the Lightning ones are deduped by payment hash: a transaction is
  // public, so anyone can publish an 8333 pointing at someone else's.
  const onchainCandidates: OnchainZapClaim[] = [];
  const timerNotices: OpenedChat[] = [];
  // ONE clock per fold (the parameter): a rumor expiring mid-loop must not
  // split the batch, and a held message must come due for the whole fold at
  // once.
  let heldUntil: number | undefined;
  // Posts a Writers ledger handed back to the Roster (see `judgeWrite`).
  const rosterJudged = new Set<string>();
  // Held messages a manager reviews (CORD-03 §1 "Held posts").
  const held: OpenedChat[] = [];

  for (const ev of opened) {
    // A message dated more than a few seconds past the clock is held until
    // that time, "and only then judges and shows it, as if it arrived then"
    // (CORD-03 §3). Judged FIRST, before the ban and expiry checks: those are
    // what "judges it then" defers, and a ban landing meanwhile must apply.
    if (isHeldMessage(ev.kind, ev.createdAt, nowSecs)) {
      if (heldUntil === undefined || ev.createdAt < heldUntil) {
        heldUntil = ev.createdAt;
      }
      continue;
    }
    if (moderation?.banned.has(ev.author)) continue;
    // Past a dissolution's tombstone nothing new is honored (CORD-02 §9) but a
    // self-delete, which the apply phase below tells from a moderator's.
    if (
      moderation?.dissolvedAtMs !== undefined &&
      ev.ms > moderation.dissolvedAtMs &&
      ev.kind !== KIND_DELETE
    ) {
      continue;
    }
    // Expired rumors are refused at ingest (CORD-08 §3), but rows stored before
    // their deadline passed — and freshly-decrypted events folded in ahead of
    // the store round-trip — reach here, so the read side applies the rule too.
    if (isExpired(ev.tags, nowSecs)) continue;
    // A restricted Channel's ledger decides first what stands at all (CORD-03
    // §1): a write it doesn't stand behind is held apart, never shown.
    const verdict = moderation?.judgeWrite?.(ev);
    if (
      (verdict === "held" || verdict === "drop") &&
      !(moderation?.self !== undefined && ev.author === moderation.self)
    ) {
      // A manager sees a held message flagged; everyone else, nothing.
      if (
        verdict === "held" &&
        moderation?.reviewsHeld &&
        reviewableHeld(ev.kind)
      ) {
        held.push(ev);
        byId.set(ev.rumorId, ev);
      }
      continue;
    }
    if (verdict === "roster" && isTimelinePostKind(ev.kind)) {
      rosterJudged.add(ev.rumorId);
    }

    if (ev.kind === KIND_TIMER_NOTICE) {
      // A notice with no readable timer value is malformed, not "off"; an author
      // the roster doesn't trust with MANAGE_METADATA is dropped (CORD-08 §4).
      // Anyone can spell the tag; only staff are believed.
      if (timerNoticeSeconds(ev) === undefined) continue;
      if (moderation?.canSetTimer && !moderation.canSetTimer(ev.author)) {
        continue;
      }
      timerNotices.push(ev);
      continue;
    }

    if (ev.kind === KIND_DELETE) {
      // NIP-09 shape: possibly several `e` targets.
      for (const t of ev.tags) {
        if (t[0] !== "e" || !t[1]) continue;
        const target = t[1];
        let authors = deletes.get(target);
        if (!authors) deletes.set(target, (authors = new Map()));
        // Prefer a CITED delete when the same actor published both — an uncited
        // duplicate must never mask the one that carries authority.
        const cite = citationFromTags(ev.tags);
        if (cite || !authors.has(ev.author)) {
          authors.set(ev.author, { citation: cite, ms: ev.ms });
        }
        // Remember deleted reaction ids across folds, so a relay-echoed reaction
        // re-added to the store in a later batch stays removed.
        const kTag = ev.tags.find(([n]) => n === "k")?.[1];
        if (kTag === String(KIND_REACTION)) markReactionDeleted(target);
      }
      continue;
    }

    if (ev.kind === KIND_EDIT) {
      const target = eTargetOf(ev);
      if (!target) continue;
      let list = edits.get(target);
      if (!list) edits.set(target, (list = []));
      list.push({ author: ev.author, content: ev.content, ms: ev.ms });
      continue;
    }

    if (ev.kind === KIND_REACTION) {
      const target = eTargetOf(ev);
      if (!target || !ev.content) continue;
      if (deletedReactionIds.has(ev.rumorId)) continue;
      // One the ledger stands behind (a Locked window's certified reaction)
      // stays theirs whoever later demotes them, as a writer's post does.
      if (
        verdict !== "stands" &&
        moderation?.canReact &&
        !moderation.canReact(ev.author)
      ) {
        continue;
      }
      const key = reactionContentKey(ev.content);
      const url = ev.tags.find((t) => t[0] === "emoji")?.[2];
      let byEmoji = reactions.get(target);
      if (!byEmoji) reactions.set(target, (byEmoji = new Map()));
      let entry = byEmoji.get(key);
      if (!entry) byEmoji.set(key, (entry = { reactors: new Map() }));
      entry.reactors.set(ev.author, ev.rumorId);
      if (url && !entry.url) entry.url = url;
      continue;
    }

    if (ev.kind === KIND_ZAP) {
      const target = eTargetOf(ev);
      if (!target) continue;
      let verdict = zapVerdicts.get(ev.rumorId);
      if (verdict === undefined) {
        if (zapVerdicts.size >= ZAP_VERDICT_CAP) {
          zapVerdicts.delete(zapVerdicts.keys().next().value as string);
        }
        verdict = verifyZapRumor({ kind: ev.kind, tags: ev.tags });
        zapVerdicts.set(ev.rumorId, verdict);
      }
      // A zap whose payment proof does not check out is not a weaker zap, it is
      // no zap: it never enters a total.
      if (!verdict) continue;
      const msats = Number(ev.tags.find((t) => t[0] === "amount")?.[1]);
      zapCandidates.push({
        target,
        hash: verdict,
        ms: ev.ms,
        entry: {
          id: ev.rumorId,
          pubkey: ev.author,
          recipient: ev.tags.find((t) => t[0] === "p")?.[1] ?? "",
          sats: Math.floor(msats / 1000),
          comment: ev.content,
          emojiTags: ev.tags.filter((t) => t[0] === "emoji"),
          createdAt: ev.createdAt,
        },
      });
      continue;
    }

    if (ev.kind === KIND_ONCHAIN_ZAP) {
      // Every check that needs no network. What is left — did the transaction
      // actually pay these recipients, and how much — the reader does.
      const claim = parseOnchainZapRumor(ev);
      // `targetId` is the `e` tag once it has been confirmed to look like a
      // rumor id. A side event that names something else decorates nothing, so
      // there is no row for it to attach to.
      if (!claim?.targetId || claim.targetId !== eTargetOf(ev)) continue;
      onchainCandidates.push(claim);
      continue;
    }

    // kind-9 messages, kind-1111 threaded replies, and the standalone-content
    // kinds grimoire does not fold specially (polls, calendar events) all land
    // in the timeline pool, where the kind registry renders them. Side events
    // that reference another rumor — votes, RSVPs, zap receipts — are skipped
    // above by omission: a vote is not a timeline row.
    if (isTimelinePostKind(ev.kind)) byId.set(ev.rumorId, ev);
  }

  // A Channel holds at most 500 held wraps, 4 MiB of them and 50 from any one
  // author, "those dated furthest from now going first".
  const heldIds = new Set<string>();
  {
    const nowMs = nowSecs * 1000;
    const perAuthor = new Map<string, number>();
    let bytes = 0;
    const kept: OpenedChat[] = [];
    const keptSizes: number[] = [];
    // Once a post overflows the byte budget, everything farther goes too:
    // "those dated furthest from now going first".
    let bytesFull = false;
    held.sort(
      (a, b) =>
        Math.abs(a.ms - nowMs) - Math.abs(b.ms - nowMs) ||
        (a.rumorId < b.rumorId ? -1 : 1),
    );
    for (const ev of held) {
      const n = perAuthor.get(ev.author) ?? 0;
      const size = estimatedWrapBytes(ev);
      if (
        !bytesFull &&
        n < HELD_AUTHOR_CAP &&
        bytes + size > HELD_CHANNEL_BYTES
      ) {
        bytesFull = true;
      }
      if (
        heldIds.size >= HELD_CHANNEL_CAP ||
        n >= HELD_AUTHOR_CAP ||
        bytesFull
      ) {
        byId.delete(ev.rumorId);
        continue;
      }
      bytes += size;
      perAuthor.set(ev.author, n + 1);
      heldIds.add(ev.rumorId);
      keptSizes.push(size);
      kept.push(ev);
    }
    // Then the Community's 16 MiB, across the Channels this session folded.
    // Only a fold that reviews held posts records or reads it: a search, or a
    // fold for a reader who manages nothing, holds nothing and must not erase
    // what a manager's fold recorded.
    const scope = moderation?.reviewsHeld ? moderation.heldScope : undefined;
    if (scope) {
      // Per reader as well: what one account reviewed must not judge the
      // next one's budget after an account switch.
      const key = `${moderation?.self ?? ""}|${scope.communityIdHex}`;
      let channels = heldSizes.get(key);
      if (!channels) heldSizes.set(key, (channels = new Map()));
      channels.set(scope.channelIdHex, keptSizes);
      const keep = communityHeldKeep(channels).get(scope.channelIdHex) ?? 0;
      for (const ev of kept.slice(keep)) {
        heldIds.delete(ev.rumorId);
        byId.delete(ev.rumorId);
      }
    }
  }

  // Edits: only the original author may edit; their latest (by ms) wins.
  for (const [id, list] of edits) {
    const msg = byId.get(id);
    if (!msg) continue;
    let best: { content: string; ms: number } | undefined;
    for (const e of list) {
      if (e.author !== msg.author) continue;
      if (!best || e.ms > best.ms) best = e;
    }
    if (best) {
      const tags = msg.tags.filter(([name]) => name !== "edited");
      tags.push(["edited", String(Math.floor(best.ms / 1000))]);
      byId.set(id, { ...msg, content: best.content, tags });
    }
  }

  // Deletes: a self-delete, or an authorized moderator delete.
  const removed: RemovedMessage[] = [];
  for (const [id, msg] of byId) {
    const deleters = deletes.get(id);
    if (!deleters) continue;
    // Self FIRST, and the order is the rule: a message its own author deleted
    // leaves no trace even when a moderator deleted it too. Recording the
    // moderator there would announce an erasure the author performed themselves.
    if (deleters.has(msg.author)) {
      byId.delete(id);
      continue;
    }
    if (moderation === undefined) continue;
    // The EARLIEST authorized delete is the one credited, so two moderators
    // acting on the same message name the one who actually took it down rather
    // than whichever the Map happened to iterate first.
    let actor: { deleter: string; ms: number } | undefined;
    for (const [deleter, act] of deleters) {
      // A moderator's delete after the tombstone is new authority (CORD-02 §9).
      if (
        moderation.dissolvedAtMs !== undefined &&
        act.ms > moderation.dissolvedAtMs
      ) {
        continue;
      }
      if (!moderation.canDelete(deleter, msg.author, act)) continue;
      if (!actor || act.ms < actor.ms) actor = { deleter, ms: act.ms };
    }
    if (!actor) continue;
    byId.delete(id);
    removed.push({ target: msg, deleter: actor.deleter, ms: msg.ms });
  }

  // Posts their author couldn't make here, or made while timed out:
  // collapsed, never dropped (§8). A Timeout is judged first, as the library's
  // reader does, since it reaches every Channel.
  const collapsed = new Map<string, CollapseReason>();
  for (const [id, msg] of byId) {
    if (msg.author === undefined) continue;
    const editedAt = Number(msg.tags.find(([n]) => n === "edited")?.[1]);
    if (
      moderation?.timedOut &&
      (moderation.timedOut(msg.author, msg.createdAt) ||
        (Number.isFinite(editedAt) &&
          moderation.timedOut(msg.author, editedAt)))
    ) {
      collapsed.set(id, "timeout");
    } else if (
      moderation?.canPost &&
      (!moderation.judgeWrite || rosterJudged.has(id)) &&
      !moderation.canPost(msg.author)
    ) {
      collapsed.set(id, "permission");
    }
  }

  // Held, and shown only to a manager: flagged, whatever else would apply.
  for (const id of heldIds) if (byId.has(id)) collapsed.set(id, "held");

  // In-batch reaction deletes: a kind-5 targeting a reaction rumor removes that
  // reactor from the tally.
  for (const [targetId, byEmoji] of reactions) {
    for (const [emoji, entry] of byEmoji) {
      for (const [pubkey, rumorId] of entry.reactors) {
        if (deletes.get(rumorId)?.has(pubkey)) entry.reactors.delete(pubkey);
      }
      if (entry.reactors.size === 0) byEmoji.delete(emoji);
    }
    if (byEmoji.size === 0) reactions.delete(targetId);
  }

  // Zaps: one settled payment counts once per channel, and the winner is picked
  // deterministically (earliest `ms`, then lowest rumor id) so every member —
  // grimoire or armada — folds the same set from the same rumors.
  const zaps = new Map<string, ZapEntry[]>();
  const claimedHashes = new Set<string>();
  zapCandidates.sort((a, b) =>
    a.ms !== b.ms ? a.ms - b.ms : a.entry.id < b.entry.id ? -1 : 1,
  );
  for (const { target, hash, entry } of zapCandidates) {
    if (claimedHashes.has(hash)) continue;
    claimedHashes.add(hash);
    let list = zaps.get(target);
    if (!list) zaps.set(target, (list = []));
    list.push(entry);
  }

  // On-chain zaps: one transaction counts once per target, earliest claim
  // winning, which is `dedupeOnchainZaps`'s rule and matches the spec's
  // tiebreak. Grouped per target afterwards so the shape mirrors `zaps`.
  const onchainZaps = new Map<string, OnchainZapClaim[]>();
  for (const claim of dedupeOnchainZaps(onchainCandidates)) {
    const target = claim.targetId;
    if (!target) continue;
    let list = onchainZaps.get(target);
    if (!list) onchainZaps.set(target, (list = []));
    list.push(claim);
  }
  for (const list of onchainZaps.values()) {
    list.sort((a, b) =>
      a.createdAt !== b.createdAt
        ? a.createdAt - b.createdAt
        : a.eventId < b.eventId
          ? -1
          : 1,
    );
  }

  return {
    messages: [...byId.values()].sort((a, b) => a.ms - b.ms),
    reactions,
    zaps,
    onchainZaps,
    timerNotices: timerNotices.sort((a, b) => a.ms - b.ms),
    removed: removed.sort((a, b) => a.ms - b.ms),
    collapsed,
    ...(heldUntil !== undefined ? { heldUntil } : {}),
  };
}
