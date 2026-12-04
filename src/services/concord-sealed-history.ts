/**
 * Walk a Locked Channel's seal chain (CORD-03 §1 "Sealed history"): fetch a
 * page by event id, check it, fetch the wraps it lists, store their rumors,
 * and note which rumors the chain names, so `judgeWrite` can stand them below
 * the seal's `until` and set aside everything else dated there.
 *
 * "opens the next page only when it scrolls past the range before": a walk
 * is asked to reach a date (`targetMs`, the oldest row the reader holds) and
 * fetches pages until one reaches below it, at most {@link PAGES_PER_WALK} a
 * call. "It goes on from each page's range whether or not relays still serve
 * its ids." A page no relay serves, or that doesn't open as named, ends the
 * walk; what lies past it is unread and stays hidden.
 *
 * Session-only, like the fold's head floors: a fresh session walks again,
 * from the first page, the first time the Channel is read.
 */

import { openListedWrap, type OpenedChat } from "@/lib/concord/chat";
import { KIND_WRAP } from "@/lib/concord/kinds";
import { planeRequest } from "@/lib/concord/plane-request";
import {
  listedBy,
  openSealPage,
  recordSealedRumors,
  recordSealPage,
  refuseSealPage,
  sealChainOf,
  type WalkedPage,
} from "@/lib/concord/sealed-history";
import { streamAuthsSettled } from "@/lib/concord/stream-auth";
import type { Channel, Community } from "@/lib/concord/types";
import { writeChatRumors } from "@/services/concord-rumor-store";
import type { NostrEvent } from "nostr-tools/pure";
import type { RelayPool } from "applesauce-relay";

/** Pages fetched by one walk call: a bound on one scroll's work. */
export const PAGES_PER_WALK = 4;

const inFlight = new Map<string, Promise<void>>();

export interface SealWalkOptions {
  pool?: RelayPool;
  /** Called after each page lands, so the timeline refolds. */
  onPage?: (fresh: OpenedChat[]) => void;
}

/**
 * Walk `channel`'s seal chain until a page reaches below `targetMs` (unix
 * ms), the chain ends, or {@link PAGES_PER_WALK} pages were fetched. A walk
 * already running for the Channel is awaited first, then continued.
 */
export async function walkSealedHistory(
  community: Community,
  channel: Channel,
  targetMs: number,
  opts: SealWalkOptions = {},
): Promise<void> {
  const sealed = channel.sealedHistory;
  if (!sealed) return;
  const key = `${community.idHex}:${channel.idHex}`;
  const running = inFlight.get(key);
  if (running) await running.catch(() => undefined);
  const walk = walkFrom(community, channel, sealed, targetMs, opts);
  inFlight.set(key, walk);
  try {
    await walk;
  } finally {
    if (inFlight.get(key) === walk) inFlight.delete(key);
  }
}

async function walkFrom(
  community: Community,
  channel: Channel,
  sealed: NonNullable<Channel["sealedHistory"]>,
  targetMs: number,
  opts: SealWalkOptions,
): Promise<void> {
  const seal = sealed.seal;
  const full = { ...seal, count: 0 };
  for (let fetched = 0; fetched < PAGES_PER_WALK; fetched++) {
    const chain = sealChainOf(community.idHex, channel.idHex, full);
    if (chain.state !== "pending" || !chain.next) return;
    const last = chain.pages.at(-1);
    if (last && last.range[0] < targetMs) return;

    const pointer = chain.next;
    const served = await fetchById(community, channel, pointer.id, opts.pool);
    if (served.length === 0) {
      // Missing only when a relay answered: a timeout says nothing, and the
      // next scroll tries again.
      if (served.answered) {
        refuseSealPage(community.idHex, channel.idHex, pointer.id, "missing");
      }
      return;
    }
    let page: WalkedPage | undefined;
    let refusal: ReturnType<typeof openSealPage> | undefined;
    for (const wrap of served) {
      const opened = openSealPage(
        wrap,
        pointer,
        channel,
        sealed.mayVouch,
        seal.until,
      );
      if (typeof opened !== "string") {
        page = opened;
        break;
      }
      refusal ??= opened;
    }
    if (!page) {
      refuseSealPage(
        community.idHex,
        channel.idHex,
        pointer.id,
        typeof refusal === "string" ? refusal : "id",
      );
      return;
    }
    recordSealPage(community.idHex, channel.idHex, page);
    const fresh = await fetchListed(community, channel, page, opts.pool);
    opts.onPage?.(fresh);
  }
}

/** Every relay's answer for one wrap id, plus whether any relay answered. */
async function fetchById(
  community: Community,
  channel: Channel,
  id: string,
  pool: RelayPool | undefined,
): Promise<NostrEvent[] & { answered?: boolean }> {
  const out: NostrEvent[] & { answered?: boolean } = [];
  // Every read plane the Channel holds: a page rides its read epoch's plane,
  // and whether this one is it is `openSealPage`'s call.
  const authors = [...new Set(channel.streams.map((s) => s.group.pk))];
  await Promise.all(
    community.relays.map(async (url) => {
      const filter = { kinds: [KIND_WRAP], ids: [id], authors, limit: 1 };
      const result = await readPlane(url, filter, authors, pool);
      if (result.outcome === "eose") out.answered = true;
      for (const ev of result.events) if (ev.id === id) out.push(ev);
    }),
  );
  return out;
}

/**
 * Fetch the wraps `page` lists, keep the ones it really lists (hash, plane),
 * store their rumors, and record them as named by the chain.
 */
async function fetchListed(
  community: Community,
  channel: Channel,
  page: WalkedPage,
  pool: RelayPool | undefined,
): Promise<OpenedChat[]> {
  if (page.ids.length === 0) return [];
  const byWrap = new Map<string, OpenedChat>();
  await Promise.all(
    community.relays.map(async (url) => {
      const filter = {
        kinds: [KIND_WRAP],
        ids: page.ids,
        authors: [page.plane],
        limit: page.ids.length,
      };
      const result = await readPlane(url, filter, [page.plane], pool);
      for (const wrap of result.events) {
        if (byWrap.has(wrap.id) || !listedBy(page, wrap)) continue;
        const opened = openListedWrap(wrap, channel, page.plane);
        if (opened) byWrap.set(wrap.id, opened);
      }
    }),
  );
  const opened = [...byWrap.values()];
  if (opened.length === 0) return [];
  const stored = await writeChatRumors(
    community.idHex,
    opened.map((ev) => ({ ...ev, channel: ev.channelIdHex })),
  );
  if (!stored.ok) return [];
  recordSealedRumors(
    community.idHex,
    channel.idHex,
    page.id,
    opened.map((ev) => ev.rumorId),
  );
  return opened;
}

/** One plane read, retried once across a NIP-42 race (see `syncChannel`). */
async function readPlane(
  url: string,
  filter: Parameters<typeof planeRequest>[1],
  authors: string[],
  pool: RelayPool | undefined,
) {
  let result = await planeRequest(url, filter, { pool });
  if (
    result.outcome === "refused" ||
    (result.events.length === 0 && !streamAuthsSettled(url, authors))
  ) {
    result = await planeRequest(url, filter, { pool });
  }
  return result;
}
