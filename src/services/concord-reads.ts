/**
 * Concord read state — how far into each channel this account has caught up.
 *
 * Entirely client-local and never published. No CORD document defines a read
 * marker, and armada's only cross-device path is a NIP-78 settings upload,
 * which grimoire does not do: this client uploads nothing but the messages the
 * user types. So a stamp lives in Dexie on this device and nowhere else.
 *
 * Dexie rather than localStorage or a jotai atom because the requirement is
 * multi-WINDOW: `grimoireStateAtom`'s storage has no `subscribe`, and the
 * in-process wire bus cannot cross a tab. Two Concord windows over one
 * IndexedDB both see each other's marks (and each other's ingested rumors)
 * through `useLiveQuery`.
 *
 * The rows live in `chatReads`, which is PROTOCOL-QUALIFIED and shared: a
 * NIP-29 (relay, group) cursor is the same row shape as a Concord (community,
 * channel) one, and the discriminator went in while the table was days old
 * rather than after it had history to migrate. This module writes only Concord
 * rows — see {@link PROTOCOL}.
 *
 * This module stays PURE about the stamp: it stores what it is given, only ever
 * forwards, and knows nothing about clock skew or about the rows a fold hides.
 * That composition belongs to the Concord adapter's `markRead`, which is the
 * only caller that can see both halves — see the invariant documented there and
 * on {@link CONCORD_READ_MAX_FUTURE_SECS}.
 */

import { CHAT_HOLD_SKEW_SECS } from "@/lib/concord/clock";
import { channelUnreadSummary } from "@/services/concord-rumor-store";
import type { RowStands } from "@/services/concord-writer-judge";
import db, { type ChatReadRow } from "@/services/db";
import type { ChatProtocol } from "@/types/chat";

/**
 * How far ahead of the local clock a rumor may be dated and still count.
 *
 * The fold's hold window (CORD-03 §3, `CHAT_HOLD_SKEW_SECS`): a message dated
 * further ahead than this is in the store but not on screen, so it must not
 * badge — "counts only once shown". Ingest refuses anything past an hour
 * (`CHAT_FUTURE_HORIZON_SECS`), so a row is at most that far ahead; within the
 * hour it is held, and this is what keeps it out of the count meanwhile. Both
 * the unread scan and the stamp are bounded by this, and they must be bounded
 * by the SAME number: bound only the stamp and a future-dated row pins the
 * badge; bound only the scan and stamping `latest` marks the channel read for
 * a message nobody has seen yet.
 *
 * Self-healing: a row beyond the window starts counting, and becomes
 * stampable, when the clock catches up to it — the same moment the fold shows
 * it.
 */
export const CONCORD_READ_MAX_FUTURE_SECS = CHAT_HOLD_SKEW_SECS;

/**
 * Which protocol's cursors this module writes.
 *
 * `chatReads` is protocol-qualified and shared by design — a NIP-29 (relay,
 * group) pair occupies the same row shape a Concord (community, channel) pair
 * does. Only the KEY is generic so far: the counting below scans
 * `concordRumors` through the fold pipeline, which is Concord's alone, so the
 * functions here stay Concord-facing and stamp this constant. A second protocol
 * arrives by parameterising these signatures, not by re-keying the table.
 */
const PROTOCOL: ChatProtocol = "concord";

const key = (
  pubkey: string,
  communityId: string,
  channelId: string,
): [string, ChatProtocol, string, string] => [
  pubkey,
  PROTOCOL,
  communityId.toLowerCase(),
  channelId.toLowerCase(),
];

/**
 * This account's last-read stamp for one channel, in unix SECONDS.
 *
 * 0 for a channel never opened — and 0 is load-bearing rather than a null
 * stand-in: it means "everything is unread", which is what makes a freshly
 * joined community badge every channel, while the divider treats it as "do not
 * flag a history the reader has never seen".
 *
 * Degrades to 0 on a storage error rather than throwing: a badge that reads
 * high is a far smaller failure than a channel that will not open.
 */
export async function readLastRead(
  pubkey: string,
  communityId: string,
  channelId: string,
): Promise<number> {
  if (!pubkey || !communityId || !channelId) return 0;
  try {
    const row = await db.chatReads.get(key(pubkey, communityId, channelId));
    return row?.lastRead ?? 0;
  } catch (error) {
    console.warn("[concord] could not read the last-read stamp:", error);
    return 0;
  }
}

/**
 * Every stamp this account holds in one community, by lowercase channel id.
 *
 * One index range rather than a read per channel: the sidebar asks about every
 * channel at once, on every re-render the live query fires.
 */
export async function readCommunityLastReads(
  pubkey: string,
  communityId: string,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!pubkey || !communityId) return out;
  try {
    const rows = await db.chatReads
      .where("[pubkey+protocol+containerId]")
      .equals([pubkey, PROTOCOL, communityId.toLowerCase()])
      .toArray();
    for (const row of rows) out.set(row.channelId, row.lastRead);
  } catch (error) {
    console.warn("[concord] could not read this community's stamps:", error);
  }
  return out;
}

/**
 * Move one channel's stamp forward. Never backwards.
 *
 * Monotonic inside a transaction, not merely in the caller: two Concord windows
 * marking the same channel at once would otherwise read the same old value and
 * the slower write would win, silently rewinding the faster one's mark. The
 * read-compare-write is one `rw` transaction so the loser re-reads.
 *
 * A zero or negative stamp is ignored: it is what an empty channel produces,
 * and writing it would replace a real stamp with nothing.
 */
export async function markChannelRead(
  pubkey: string,
  communityId: string,
  channelId: string,
  timestampSecs: number,
): Promise<void> {
  if (!pubkey || !communityId || !channelId) return;
  if (!Number.isFinite(timestampSecs) || timestampSecs <= 0) return;
  const id = key(pubkey, communityId, channelId);
  try {
    await db.transaction("rw", db.chatReads, async () => {
      const existing = await db.chatReads.get(id);
      if (existing && existing.lastRead >= timestampSecs) return;
      const row: ChatReadRow = {
        pubkey: id[0],
        protocol: id[1],
        containerId: id[2],
        channelId: id[3],
        lastRead: timestampSecs,
        updatedAt: Date.now(),
      };
      await db.chatReads.put(row);
    });
  } catch (error) {
    console.warn("[concord] could not stamp the channel as read:", error);
  }
}

/** One community's part of a clear-all: which channels, and whose fold hides. */
export interface CommunityReadTarget {
  communityId: string;
  channelIdsHex: readonly string[];
  /** The community's banned authors, whose messages the timeline hides. */
  bannedAuthors?: ReadonlySet<string>;
}

/**
 * Stamp every channel of one community read — the one-community case of {@link
 * markAllCommunitiesRead}, which holds the why.
 */
export async function markCommunityRead(
  pubkey: string,
  communityId: string,
  channelIdsHex: readonly string[],
  bannedAuthors?: ReadonlySet<string>,
  nowSecs: number = Math.floor(Date.now() / 1000),
): Promise<void> {
  if (channelIdsHex.length === 0) return;
  await markAllCommunitiesRead(
    pubkey,
    [
      {
        communityId,
        channelIdsHex,
        ...(bannedAuthors ? { bannedAuthors } : {}),
      },
    ],
    nowSecs,
  );
}

/**
 * Stamp every channel of EVERY community read, in one transaction.
 *
 * One transaction rather than a loop over the communities, and the reason is
 * the repaint rather than the write: `useConcordUnread` watches this table,
 * and Dexie fires its observers per transaction — so one mark per community
 * would re-read every stamp once per community and repaint the sidebar under
 * the reader's cursor. `markAllGroupsRead` holds the same line for NIP-29.
 *
 * The summaries are measured BEFORE the transaction opens: they scan
 * `concordRumors`, and a Dexie `rw` transaction over `chatReads` should hold
 * only that table's reads and writes.
 *
 * Each channel is stamped at ITS OWN newest countable message rather than at
 * the clock: the summary already applies the future ceiling, the ban list and
 * the "not my own messages" rule, so stamping what it reports clears exactly
 * what the badge was counting and nothing the reader has not been shown.
 *
 * Channels with nothing waiting are skipped rather than stamped forward. A
 * stamp is a position, and moving one in a channel the reader never opened
 * would silently swallow whatever arrives next with an older `created_at`.
 */
export async function markAllCommunitiesRead(
  pubkey: string,
  communities: ReadonlyArray<CommunityReadTarget>,
  nowSecs: number = Math.floor(Date.now() / 1000),
): Promise<void> {
  if (!pubkey || communities.length === 0) return;
  try {
    const wanted: Array<{ id: ReturnType<typeof key>; at: number }> = [];
    for (const { communityId, channelIdsHex, bannedAuthors } of communities) {
      if (!communityId || channelIdsHex.length === 0) continue;
      const stamps = await readCommunityLastReads(pubkey, communityId);
      for (const channelId of channelIdsHex) {
        const id = channelId.toLowerCase();
        const summary = await channelUnreadSummary(communityId, id, {
          after: stamps.get(id) ?? 0,
          nowSecs,
          maxFutureSecs: CONCORD_READ_MAX_FUTURE_SECS,
          selfPubkey: pubkey,
          ...(bannedAuthors ? { bannedAuthors } : {}),
        });
        if (summary.count > 0 && summary.latest > 0)
          wanted.push({ id: key(pubkey, communityId, id), at: summary.latest });
      }
    }
    if (wanted.length === 0) return;

    await db.transaction("rw", db.chatReads, async () => {
      for (const { id, at } of wanted) {
        const existing = await db.chatReads.get(id);
        if (existing && existing.lastRead >= at) continue;
        await db.chatReads.put({
          pubkey: id[0],
          protocol: id[1],
          containerId: id[2],
          channelId: id[3],
          lastRead: at,
          updatedAt: Date.now(),
        });
      }
    });
  } catch (error) {
    console.warn("[concord] could not stamp the communities as read:", error);
  }
}

/** One community's channels, added up. */
export interface CommunityUnread {
  count: number;
  mention: boolean;
}

/**
 * What one community has waiting, across the channels it was handed.
 *
 * The channel list is an ARGUMENT rather than something this reads, and that is
 * a constraint from the hooks above it: resolving a community's channels goes
 * through the materialized fold in `concordKv`, and a Dexie live query that
 * touched `concordKv` would re-run on every fold write in the app. Here the
 * only tables touched are `chatReads` and `concordRumors`.
 */
export async function communityUnread(
  pubkey: string,
  communityId: string,
  channelIdsHex: readonly string[],
  nowSecs: number = Math.floor(Date.now() / 1000),
  /** The community's banned authors, whose messages the timeline hides. */
  bannedAuthors?: ReadonlySet<string>,
  /**
   * The Writers ledger judges of its Channels that keep one (CORD-03 §1): a
   * held post is "never counted as unread".
   */
  judges?: ReadonlyMap<string, RowStands>,
  /** Whether a row pings the reader through a Role they hold (CORD-04 §8). */
  roleMention?: Parameters<typeof channelUnreadSummary>[2]["roleMention"],
): Promise<CommunityUnread> {
  const total: CommunityUnread = { count: 0, mention: false };
  if (!pubkey || !communityId || channelIdsHex.length === 0) return total;
  const stamps = await readCommunityLastReads(pubkey, communityId);
  for (const channelId of channelIdsHex) {
    const id = channelId.toLowerCase();
    const summary = await channelUnreadSummary(communityId, id, {
      after: stamps.get(id) ?? 0,
      nowSecs,
      maxFutureSecs: CONCORD_READ_MAX_FUTURE_SECS,
      selfPubkey: pubkey,
      ...(bannedAuthors ? { bannedAuthors } : {}),
      ...(judges?.has(id) ? { stands: judges.get(id) } : {}),
      ...(roleMention ? { roleMention } : {}),
    });
    total.count += summary.count;
    total.mention = total.mention || summary.mention;
  }
  return total;
}

/**
 * Drop every stamp belonging to one account, in every protocol.
 *
 * The logout wipe's door. Unlike the rumor store beside it this table IS
 * account-scoped — the standalone `pubkey` index exists for exactly this — so a
 * logout takes only the account that left.
 *
 * Deliberately NOT protocol-scoped, even though the table now is. Concord's
 * rows have to go regardless: they index plaintext history that the same wipe
 * deletes, and a stamp says which channels this person was reading and when
 * they last looked. Leaving other protocols' rows behind would buy nothing —
 * they belong to the same account, which is the thing leaving the device — and
 * would cost the invariant that one call empties the reader's cursors. A cursor
 * is the cheapest row in the schema to lose: worst case a channel relights as
 * unread. So the wipe stays keyed on the reader alone.
 */
export async function clearReads(pubkey: string): Promise<void> {
  if (!pubkey) return;
  await db.chatReads.where("pubkey").equals(pubkey).delete();
}
