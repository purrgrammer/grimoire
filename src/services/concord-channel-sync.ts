/**
 * One channel's Chat Plane: backfill the wraps, decode once, store the rumors.
 *
 * Chat is read back from the STORE, never straight off the wire (see
 * `concord-rumor-store.ts`): a wrap is opened once at ingest and the rumor its
 * author signed is what persists, so a timeline read is an indexed query with no
 * crypto. This module is the only thing that puts chat rumors there.
 *
 * A channel is not one address. It accumulates a stream per held epoch — root
 * epochs for what it wrote while public, channel keys current and prior for each
 * private epoch — and history spans all of them. Reading only the current one is
 * why rotating a key appears to erase the conversation.
 */

import { dissolvedAt } from "@/services/concord-dissolution";
import { openChatBatch, type OpenedChat } from "@/lib/concord/chat";
import { KIND_WRAP } from "@/lib/concord/kinds";
import { planeRequest } from "@/lib/concord/plane-request";
import { streamAuthsSettled } from "@/lib/concord/stream-auth";
import { readUntilBelowQuiet } from "@/lib/concord/writers";
import type { Channel, Community } from "@/lib/concord/types";
import { writeChatRumors } from "@/services/concord-rumor-store";
import { walkSealedHistory } from "@/services/concord-sealed-history";
import type { RelayPool } from "applesauce-relay";

/** Per-request page size. Chat is read forward from the store, so this only
 *  bounds one relay answer. */
const PAGE_LIMIT = 300;

export interface ChannelSyncResult {
  /** Freshly decoded and stored rumors (empty on a warm read). */
  fresh: OpenedChat[];
  /** Whether any relay answered at all — refused and dead relays do not count. */
  answered: boolean;
  /** Whether a relay's NIP-42 gate turned us away for every stream. */
  refused: boolean;
}

/**
 * Fetch a channel's newest wraps across every held epoch and ingest them.
 *
 * One REQ per (relay, epoch): the addresses are distinct derived pubkeys, and a
 * single multi-author filter would let one busy epoch's page cap starve the
 * others. `until` walks a channel backwards for pagination.
 */
export async function syncChannel(
  community: Community,
  channel: Channel,
  opts: {
    until?: number;
    limit?: number;
    pool?: RelayPool;
    /**
     * Called each time a relay's page has been decoded and stored.
     *
     * Progressive on purpose. Waiting for every (relay, stream) pair before
     * showing anything means the slowest relay sets the time to first message —
     * and a relay that accepts a REQ and never answers holds the channel on
     * "Loading messages…" for the full request deadline while another relay
     * already handed over the history.
     */
    onFresh?: (fresh: OpenedChat[]) => void;
  } = {},
): Promise<ChannelSyncResult> {
  const limit = opts.limit ?? PAGE_LIMIT;
  // A dissolved Community's history is still paged in (held keys open it),
  // but never past the tombstone: nothing there is honored (CORD-02 §9).
  const dead = await dissolvedAt(community.idHex).catch(() => undefined);
  if (dead !== undefined) {
    const graveSecs = Math.floor(dead / 1000);
    opts = {
      ...opts,
      until:
        opts.until === undefined ? graveSecs : Math.min(opts.until, graveSecs),
    };
  }
  const fresh: OpenedChat[] = [];
  let answered = false;
  let refused = false;

  // Every address the channel's history was written at: one per held read
  // epoch, plus each writer address its Writers ledger names (CORD-03 §1,
  // §3). A reader holds no key to a writer address, so it never AUTHs as one.
  // A Locked Channel's read address is never paged by date inside a quiet
  // span (CORD-03 §1): its reads resume below the span instead.
  const readUntil = channel.readQuiet
    ? readUntilBelowQuiet(opts.until, channel.readQuiet.spans)
    : opts.until;
  // Below a seal's `until` the read address is read by id from the seal
  // chain, never by date (CORD-03 §1 "Sealed history"). A read by date still
  // meets the seal's own second, and what it brings from below `until` the
  // fold sets aside.
  const seal = channel.sealedHistory?.seal;
  const readTopMs =
    readUntil === undefined ? Date.now() : readUntil * 1000 + 999;
  const sealSince = seal ? Math.floor(seal.until / 1000) : undefined;
  const readByDate = !seal || readTopMs >= seal.until;
  const addresses = [
    ...(readByDate ? channel.streams : []).map((stream) => ({
      pk: stream.group.pk,
      auth: true,
      until: readUntil,
      since: sealSince,
    })),
    ...(channel.writers ?? []).map((w) => ({
      pk: w.pk,
      auth: false,
      until: opts.until,
      since: undefined,
    })),
  ];

  const reads = community.relays.flatMap((url) =>
    addresses.map(async ({ pk, auth, until, since }) => {
      const filter = {
        kinds: [KIND_WRAP],
        authors: [pk],
        limit,
        ...(until !== undefined ? { until } : {}),
        ...(since !== undefined ? { since } : {}),
      };
      let result = await planeRequest(url, filter, { pool: opts.pool });
      // Same discipline as the control sweep: a plane REQ racing the NIP-42
      // challenge is the common path on grimoire's pool, and an empty page from
      // an unacked socket is a refusal, not an empty channel.
      if (
        result.outcome === "refused" ||
        (auth && result.events.length === 0 && !streamAuthsSettled(url, [pk]))
      ) {
        result = await planeRequest(url, filter, { pool: opts.pool });
      }
      if (result.outcome === "eose") answered = true;
      else if (result.outcome === "refused") refused = true;
      if (result.events.length === 0) return;

      // Decode and store THIS page rather than pooling for the round. The decode
      // memo is keyed by wrap id, so the same wrap served by a second relay
      // still costs one decrypt.
      const opened = await openChatBatch(result.events, channel);
      if (opened.length === 0) return;
      const stored = await writeChatRumors(
        community.idHex,
        opened.map((ev) => ({ ...ev, channel: ev.channelIdHex })),
      );
      if (!stored.ok) return;
      fresh.push(...opened);
      opts.onFresh?.(opened);
    }),
  );

  // The seal chain, walked as far as the reader has scrolled: to the seal
  // itself on a first read, below the oldest row held on a page back.
  const walk = seal
    ? walkSealedHistory(community, channel, sealTargetMs(readUntil, seal), {
        ...(opts.pool ? { pool: opts.pool } : {}),
        onPage: (opened) => {
          fresh.push(...opened);
          // Even a page whose wraps were all held already moves the fold.
          opts.onFresh?.(opened);
        },
      }).catch(() => undefined)
    : undefined;

  await Promise.all([...reads, walk]);
  return { fresh, answered, refused };
}

/**
 * How far back a seal walk must reach: the bottom of the second the reader
 * asked below (the viewer's `before` is its oldest row's own second, whose
 * rows it already holds), or the seal itself on a first read.
 */
function sealTargetMs(
  readUntil: number | undefined,
  seal: { until: number },
): number {
  return readUntil === undefined
    ? seal.until
    : Math.min(readUntil * 1000, seal.until);
}
