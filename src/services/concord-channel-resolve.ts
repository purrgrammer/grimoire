/**
 * One channel, with the community and control fold behind it.
 *
 * Its own module because two callers need the same answer and neither can own
 * it: the chat adapter resolves a channel to read and to send in it, and the
 * outbox drain resolves the same channel from a wire doorbell, where no adapter
 * instance exists. The refusals are the interesting part and are shared with
 * the resolution — a locked vault, a Refounded community whose snapshot has not
 * landed, and a channel this member holds no key for all read differently to a
 * user and identically to the code that has to stop.
 */

import Dexie, { RangeSet, type ObservabilitySet } from "dexie";

import { channelsView } from "@/lib/concord/channels";
import type { FoldedControl } from "@/lib/concord/control";
import { PLANE_RULES } from "@/lib/concord/kinds";
import type { Channel, Community } from "@/lib/concord/types";
import accountManager from "@/services/accounts";
import { loadStoredCommunities } from "@/services/concord-communities";
import { foldStoredControl } from "@/services/concord-state";
import db from "@/services/db";

export interface ResolvedChannel {
  community: Community;
  channel: Channel;
  folded: FoldedControl;
}

/**
 * Resolved channels, by `pubkey:community:channel`, held as the PROMISE so
 * callers that overlap share one resolution instead of each paying for it.
 *
 * Resolving re-reads every control edition the community has ever published,
 * and the chat timeline resolves on every read: first paint, each relay's
 * backfill page and each doorbell ring (#301). The control plane changes far
 * less often than the chat plane, so the answer is kept until the store under
 * it moves.
 *
 * Invalidated by Dexie's `storagemutated` rather than by the wire's `c2ctl:`
 * doorbell. The doorbell is rung by the wire and by the sweep, but not by every
 * writer — the dissolution probe, a rotation the rekey watch adopts, the
 * Community List mirror — and never from another tab. Dexie fires a storage
 * mutation for every committed write, in this tab and in others, and
 * synchronously at commit: before the doorbell's coalescing window closes, so
 * the re-read a ring triggers is never served the fold from before the write.
 */
const cache = new Map<string, Promise<ResolvedChannel>>();

const CONTROL_KINDS = PLANE_RULES.control.kinds;

/** Tables whose every write can change a resolution: membership and keys. */
const WHOLE_TABLES = [
  "concordCommunities",
  "concordAdoptions",
  "concordSnapshots",
].map((table) => `idb://${db.name}/${table}/`);
const RUMORS = `idb://${db.name}/concordRumors/`;
const RUMORS_BY_KIND = `${RUMORS}[communityId+kind]`;

const communityOf = (key: string) => key.split(":")[1];

/**
 * Drop what a committed write may have changed. Exported for the tests.
 *
 * Membership and key tables drop everything: they are written on a join, a
 * leave, a rotation or a list sync — rarely — and any of them can change any
 * community. The rumor table is the chat plane's too, so a write there drops
 * only a community whose CONTROL rows it touched, read off the
 * `[communityId+kind]` index's key set. Dexie reports a whole-range key set for
 * a batch of 50 or more, and no index keys at all for a delete whose old rows
 * it did not see; both read as "could be anything" and drop everything.
 */
export function _invalidateResolvedChannels(parts: ObservabilitySet): void {
  if (cache.size === 0) return;
  const names = Object.keys(parts);
  if (names.some((n) => WHOLE_TABLES.some((t) => n.startsWith(t)))) {
    cache.clear();
    return;
  }
  if (!names.some((n) => n.startsWith(RUMORS))) return;
  const byKind = parts[RUMORS_BY_KIND];
  if (!byKind) {
    cache.clear();
    return;
  }
  const touched = RangeSet(byKind);
  for (const communityId of new Set([...cache.keys()].map(communityOf))) {
    if (!CONTROL_KINDS.some((kind) => touched.hasKey([communityId, kind])))
      continue;
    for (const key of cache.keys()) {
      if (communityOf(key) === communityId) cache.delete(key);
    }
  }
}

/**
 * Whether a committed write can have changed the Control fold of any of
 * `communityIds`: a membership or key table, a control rumor of one of them,
 * or a rumor write whose kinds Dexie didn't report. The same reading as
 * {@link _invalidateResolvedChannels}, for a caller holding folds of its own.
 */
export function controlWriteTouches(
  parts: ObservabilitySet,
  communityIds: Iterable<string>,
): boolean {
  const names = Object.keys(parts);
  if (names.some((n) => WHOLE_TABLES.some((t) => n.startsWith(t)))) return true;
  if (!names.some((n) => n.startsWith(RUMORS))) return false;
  const byKind = parts[RUMORS_BY_KIND];
  if (!byKind) return true;
  const touched = RangeSet(byKind);
  for (const id of communityIds) {
    if (CONTROL_KINDS.some((kind) => touched.hasKey([id, kind]))) return true;
  }
  return false;
}

let listening = false;

/**
 * One channel, with the community and control fold behind it — served from
 * memory while nothing it was resolved from has been written since.
 *
 * A refusal is never kept: "still catching up" and "not in your list" are
 * exactly the answers the next write is expected to change.
 */
export function resolveChannel(
  communityId: string,
  channelId: string,
): Promise<ResolvedChannel> {
  const pubkey = accountManager.active$.value?.pubkey;
  if (!pubkey) return Promise.reject(new Error("No active account"));
  if (!listening) {
    listening = true;
    Dexie.on("storagemutated", _invalidateResolvedChannels);
  }
  const key = `${pubkey}:${communityId}:${channelId}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const pending = resolveUncached(pubkey, communityId, channelId);
  cache.set(key, pending);
  pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

/** Test seam: forget every resolution. */
export function _resetResolvedChannelsForTests(): void {
  cache.clear();
}

async function resolveUncached(
  pubkey: string,
  communityId: string,
  channelId: string,
): Promise<ResolvedChannel> {
  const communities = await loadStoredCommunities(pubkey);
  const community = communities.find((c) => c.idHex === communityId);
  if (!community) {
    throw new Error("That community is not in your Community List");
  }
  const folded = await foldStoredControl(community);
  if (!folded) {
    // A Refounded community whose compaction snapshot has not been recorded
    // yet. Folding by old-root contiguity would anchor on a superseded
    // fragment, so there is nothing safe to resolve against.
    throw new Error(
      "Still catching up with this community — try again in a moment.",
    );
  }
  const channel = channelsView(community, folded).find(
    (ch) => ch.idHex === channelId,
  );
  if (!channel) {
    // Either the channel was deleted, or it is private and this member holds no
    // key for it. Both read the same from here, and both mean the same thing to
    // the reader: there is nothing to show.
    throw new Error("That channel is not readable with the keys you hold");
  }
  return { community, channel, folded };
}
