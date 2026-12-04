/**
 * CORD-03 §1 "Sealed history", the READ side: seal pages (kind 3321) and the
 * chain they form below a Locked run's `until`.
 *
 * A lock leaves history at the read address, and anyone holding the read key
 * can date a wrap into it, so below the ledger's `seal.until` a reader takes
 * from the read address only the wrap ids a manager listed in seal pages:
 * "A wrap at the read address dated below `until` stands only as the seal
 * names it." This module reads one page, checks it, and keeps the pages a
 * session walked; `judgeWrite` (`writers.ts`) asks it which rumors the chain
 * names. Fetching is `concord-sealed-history.ts`.
 *
 * Written from the spec text at `7e4eb23`: the library at `c2eb843` reads no
 * kind 3321.
 *
 * Every page is untrusted input. Anything a page gets wrong (an id that isn't
 * its hash, another plane, a broken binding, a signer who can't vouch, an
 * oversized or malformed body, a cycle, a chain past the cap) ends the walk
 * there: what lies past it is unread, and what is unread below `until` is
 * hidden. The timeline never breaks on a page; it only shows less.
 */

import { getEventHash, type NostrEvent } from "nostr-tools/pure";

import { KIND_SEAL_ENCRYPTED, KIND_WRAP } from "@/lib/concord/kinds";
import {
  checkChannelBinding,
  openWrap,
  type OpenedWireEvent,
} from "@/lib/concord/stream";
import type { Channel } from "@/lib/concord/types";
import type { LedgerSeal } from "@/lib/concord/writers";

/** Kind 3321: one seal page (CORD-03 §1). */
export const KIND_SEAL_PAGE = 3321;
/** "at most 300 ids so its wrap stays under 64 KB". */
export const SEAL_PAGE_MAX_IDS = 300;
/** A page's wrap content past this is oversized, whatever it lists. */
export const SEAL_PAGE_MAX_BYTES = 65_536;
/**
 * The longest chain a reader walks. Not in the spec: a bound on what a hostile
 * chain can make a reader fetch (256 pages is 76,800 messages of history).
 */
export const SEAL_CHAIN_MAX_PAGES = 256;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX_RUN = /^[0-9a-f]*$/;

/** A page's content, checked. Times are unix ms. */
export interface SealPageBody {
  /** The listed wrap ids, newest first as written. */
  ids: string[];
  range: [number, number];
  next: { id: string; epoch: number } | null;
}

/** Parse a page's content, or undefined when anything is malformed. */
export function readSealPageBody(content: string): SealPageBody | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const r = raw as Record<string, unknown>;
  const int = (v: unknown): v is number =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

  if (typeof r.ids !== "string" || !HEX_RUN.test(r.ids)) return undefined;
  if (r.ids.length % 64 !== 0) return undefined;
  if (r.ids.length / 64 > SEAL_PAGE_MAX_IDS) return undefined;
  const ids: string[] = [];
  for (let at = 0; at < r.ids.length; at += 64) {
    ids.push(r.ids.slice(at, at + 64));
  }

  if (!Array.isArray(r.range) || r.range.length !== 2) return undefined;
  const [oldest, newest] = r.range as unknown[];
  if (!int(oldest) || !int(newest) || oldest > newest) return undefined;

  let next: SealPageBody["next"];
  if (r.next === null) next = null;
  else if (
    Array.isArray(r.next) &&
    r.next.length === 2 &&
    typeof r.next[0] === "string" &&
    HEX64.test(r.next[0]) &&
    int(r.next[1])
  ) {
    next = { id: r.next[0], epoch: r.next[1] };
  } else return undefined;

  return { ids, range: [oldest, newest], next };
}

/** One page a reader opened and checked. */
export interface WalkedPage extends SealPageBody {
  id: string;
  /** The read epoch whose plane it rode. */
  epoch: number;
  /** That plane's address. */
  plane: string;
  /** The manager who vouched for it (the rumor's verified author). */
  signer: string;
  /**
   * Rumor id → its ms and whether it is a timeline row (a message, not a
   * reaction or a delete), for the listed wraps opened so far.
   */
  rumors: Map<string, { ms: number; post: boolean }>;
  /**
   * Whether its listed wraps were fetched: a relay answered, and what came
   * back was stored. A page that times out or fails to store is fetched again
   * on the next scroll, not taken as listing nothing.
   */
  listed: boolean;
}

/** Why a page didn't open as named. */
export type SealPageRefusal =
  | "id"
  | "oversized"
  | "plane"
  | "binding"
  | "kind"
  | "signer"
  | "date"
  | "body";

/**
 * Open the page `pointer` names (CORD-03 §1: "fetches the first page by event
 * id, as the plane of the read epoch it names … checks the id, the plane and
 * the binding"). A Channel made private has root planes and its own that can
 * share an epoch number, so every held stream at that epoch is tried.
 *
 * `mayVouch` says whether the rumor's author may seal this Channel: the owner,
 * or a member holding MANAGE_CHANNELS. `until` is the seal being walked; a
 * page is dated "one millisecond below where the seal reaches", and an older
 * seal's pages lie below an older, lower `until`.
 */
export function openSealPage(
  wrap: NostrEvent,
  pointer: { id: string; epoch: number },
  channel: Pick<Channel, "idHex" | "streams">,
  mayVouch: (pubkey: string) => boolean,
  until: number,
): WalkedPage | SealPageRefusal {
  // The id commits to the content, so a page served under a pointer it
  // doesn't hash to is someone else's page.
  if (wrap.id !== pointer.id || hashOf(wrap) !== pointer.id) return "id";
  if (wrap.kind !== KIND_WRAP) return "plane";
  if (
    typeof wrap.content !== "string" ||
    wrap.content.length > SEAL_PAGE_MAX_BYTES
  ) {
    return "oversized";
  }
  const planes = channel.streams.filter(
    (s) => s.epoch === BigInt(pointer.epoch) && s.group.pk === wrap.pubkey,
  );
  if (planes.length === 0) return "plane";
  for (const stream of planes) {
    let ev: OpenedWireEvent;
    try {
      // "a kind 3321 rumor in a wrap signed and encrypted by the plane's key":
      // the wrap's signature is what says the plane published it.
      ev = openWrap(wrap, {
        pk: stream.group.pk,
        convKey: stream.group.convKey,
        restricted: true,
      });
    } catch {
      continue;
    }
    if (ev.sealKind !== KIND_SEAL_ENCRYPTED) return "binding";
    try {
      checkChannelBinding(ev, channel.idHex, stream.epoch);
    } catch {
      return "binding";
    }
    if (ev.kind !== KIND_SEAL_PAGE) return "kind";
    if (!mayVouch(ev.author)) return "signer";
    if (ev.ms >= until) return "date";
    const body = readSealPageBody(ev.content);
    if (!body || body.range[1] >= until) return "body";
    return {
      ...body,
      id: pointer.id,
      epoch: pointer.epoch,
      plane: wrap.pubkey,
      signer: ev.author,
      rumors: new Map(),
      listed: false,
    };
  }
  return "plane";
}

/** A wrap's real id, recomputed: a relay's `id` field is only a claim. */
export function hashOf(wrap: NostrEvent): string | undefined {
  try {
    return getEventHash(wrap);
  } catch {
    return undefined;
  }
}

/**
 * Whether a wrap served for a page's ids is one the page lists: its claimed
 * id is its hash, it is listed, and it rides the page's plane ("A page lists
 * one plane's ids and rides that plane").
 */
export function listedBy(page: WalkedPage, wrap: NostrEvent): boolean {
  return (
    wrap.pubkey === page.plane &&
    page.ids.includes(wrap.id) &&
    hashOf(wrap) === wrap.id
  );
}

// ── What a session walked ────────────────────────────────────────────────────

interface ChannelWalk {
  pages: Map<string, WalkedPage>;
  /** Pages that didn't open as named, or that no relay served. */
  refused: Map<string, SealPageRefusal | "missing">;
  /** Bumped on every change, so a memoized sealed set knows it is stale. */
  version: number;
}

const walks = new Map<string, ChannelWalk>();
const sealedMemo = new Map<
  string,
  { page: string | null; version: number; ids: ReadonlySet<string> }
>();

function keyOf(communityIdHex: string, channelIdHex: string): string {
  return `${communityIdHex.toLowerCase()}:${channelIdHex.toLowerCase()}`;
}

function walkOf(communityIdHex: string, channelIdHex: string): ChannelWalk {
  const key = keyOf(communityIdHex, channelIdHex);
  let walk = walks.get(key);
  if (!walk) {
    walk = { pages: new Map(), refused: new Map(), version: 0 };
    walks.set(key, walk);
  }
  return walk;
}

/** Keep a page this session opened. */
export function recordSealPage(
  communityIdHex: string,
  channelIdHex: string,
  page: WalkedPage,
): void {
  const walk = walkOf(communityIdHex, channelIdHex);
  walk.pages.set(page.id, page);
  walk.refused.delete(page.id);
  walk.version++;
}

/** Note that the page `id` didn't open as named, or wasn't served. */
export function refuseSealPage(
  communityIdHex: string,
  channelIdHex: string,
  id: string,
  why: SealPageRefusal | "missing",
): void {
  const walk = walkOf(communityIdHex, channelIdHex);
  walk.refused.set(id, why);
  walk.version++;
}

/**
 * Record the rumors opened from a page's listed wraps, and that its listed
 * fetch is done.
 */
export function recordSealedRumors(
  communityIdHex: string,
  channelIdHex: string,
  pageId: string,
  rumors: ReadonlyArray<{ rumorId: string; ms: number; post: boolean }>,
): void {
  const walk = walkOf(communityIdHex, channelIdHex);
  const page = walk.pages.get(pageId);
  if (!page) return;
  for (const r of rumors) {
    page.rumors.set(r.rumorId, { ms: r.ms, post: r.post });
  }
  page.listed = true;
  walk.version++;
}

/** Where a walk of `seal`'s chain stands. */
export interface SealChain {
  /** The pages reached from `seal.page`, newest first. */
  pages: WalkedPage[];
  /**
   * - `complete`: the chain ends (`next: null`, or the seal names no page);
   * - `pending`: `next` is the page to fetch;
   * - `ended`: a page refused, missing, a cycle, or the cap: nothing past it
   *   is read.
   */
  state: "complete" | "pending" | "ended";
  next?: { id: string; epoch: number };
  /** The newest page reached whose listed wraps still have to be fetched. */
  unlisted?: WalkedPage;
}

/** Follow `seal`'s chain through the pages this session holds. */
export function sealChainOf(
  communityIdHex: string,
  channelIdHex: string,
  seal: LedgerSeal,
): SealChain {
  const walk = walks.get(keyOf(communityIdHex, channelIdHex));
  const pages: WalkedPage[] = [];
  const done = (
    state: SealChain["state"],
    next?: { id: string; epoch: number },
  ): SealChain => {
    const unlisted = pages.find((p) => !p.listed);
    return {
      pages,
      state,
      ...(next ? { next } : {}),
      ...(unlisted ? { unlisted } : {}),
    };
  };
  if (seal.page === null) return done("complete");
  const seen = new Set<string>();
  let pointer: { id: string; epoch: number } | null = {
    id: seal.page,
    epoch: seal.read,
  };
  while (pointer) {
    if (seen.has(pointer.id) || pages.length >= SEAL_CHAIN_MAX_PAGES) {
      return done("ended");
    }
    seen.add(pointer.id);
    if (walk?.refused.has(pointer.id)) return done("ended");
    const page: WalkedPage | undefined = walk?.pages.get(pointer.id);
    // A page opened as one epoch's plane is not the page another pointer
    // names under a different epoch.
    if (!page || page.epoch !== pointer.epoch) return done("pending", pointer);
    pages.push(page);
    pointer = page.next;
  }
  return done("complete");
}

/**
 * Whether the chain's pages name a timeline row dated before `ms`. Reactions,
 * deletes and edits don't count: a scroll they alone answer adds no row, and
 * the viewer would take the history as ended.
 */
export function chainNamesBelow(chain: SealChain, ms: number): boolean {
  for (const page of chain.pages) {
    for (const r of page.rumors.values()) if (r.post && r.ms < ms) return true;
  }
  return false;
}

/**
 * The rumor ids `seal`'s chain names, as far as this session walked it: what
 * the read address held below `until`. Everything else dated there is set
 * aside. Empty before the first page lands, so an unread chain hides rather
 * than lets a backdated wrap through.
 */
export function sealedRumorIds(
  communityIdHex: string,
  channelIdHex: string,
  seal: LedgerSeal,
): ReadonlySet<string> {
  const key = keyOf(communityIdHex, channelIdHex);
  const version = walks.get(key)?.version ?? -1;
  const memo = sealedMemo.get(key);
  if (memo && memo.page === seal.page && memo.version === version) {
    return memo.ids;
  }
  const ids = new Set<string>();
  for (const page of sealChainOf(communityIdHex, channelIdHex, seal).pages) {
    for (const id of page.rumors.keys()) ids.add(id);
  }
  sealedMemo.set(key, { page: seal.page, version, ids });
  return ids;
}

/** Forget every walk (tests; an account switch). */
export function resetSealedHistory(): void {
  walks.clear();
  sealedMemo.clear();
}
