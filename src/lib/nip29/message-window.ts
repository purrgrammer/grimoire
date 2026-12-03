/**
 * The bounded newest-first window of messages the sidebar keeps per group.
 *
 * NIP-29 has no local mirror — a kind 9 lives in the in-memory EventStore and
 * nowhere else — so the unread count is computed over whatever the sidebar's
 * standing REQ has collected. This is that collection: capped, deduped, newest
 * first, and pure so the merge can be tested without a relay.
 *
 * Kept as an ARRAY rather than read back out of the EventStore, because the
 * store is not relay-scoped and a `{"#h":[groupId]}` query cannot be: a group id
 * is only unique within the relay hosting it, so two relays each hosting a
 * `bitcoin` would count into one another. The subscription knows which relay it
 * opened; the store does not.
 */

import { NIP29_READ_MAX_FUTURE_SECS } from "@/lib/nip29/unread";
import type { NostrEvent } from "@/types/nostr";

/** The only kind the window holds: what the row previews and the badge counts. */
export const GROUP_WINDOW_KIND = 9;

/**
 * Which of `groupIds` an event the relay delivered belongs in, if any.
 *
 * The REQ asks for `kinds:[9]`, and a relay is not obliged to honour it — the
 * client is the only thing that checks. An `h`-tagged event of another kind
 * that slips through is typically a `kind:9000`/`9001` signed by an admin or by
 * the relay itself, and as the newest event in the window it became the row's
 * "last message": the admin's name beside whatever that event's content was
 * (#292), and one more unread in the badge.
 */
export function groupWindowTarget(
  event: NostrEvent,
  groupIds: readonly string[],
): string | undefined {
  if (event.kind !== GROUP_WINDOW_KIND) return undefined;
  const groupId = event.tags.find((t) => t[0] === "h")?.[1];
  return groupId && groupIds.includes(groupId) ? groupId : undefined;
}

/**
 * The message a group's row shows: the newest one that has happened.
 *
 * `created_at` is author-chosen, so "first in a newest-first window" is whoever
 * dated their message furthest ahead — and it stays first, under every real
 * message that follows, until the clock catches up. The bound is the unread
 * count's own, so the row and the badge agree on what exists. A window holding
 * nothing but future-dated messages has no last message, which sorts the group
 * with the silent ones instead of pinning it to the top.
 */
export function lastGroupMessage(
  window: readonly NostrEvent[] | undefined,
  nowSecs = Math.floor(Date.now() / 1000),
): NostrEvent | undefined {
  const upper = nowSecs + NIP29_READ_MAX_FUTURE_SECS;
  return window?.find((event) => event.created_at <= upper);
}

/**
 * Fold new events into one group's window.
 *
 * One past the cap on purpose: the summary treats a full window as a floor, so
 * it needs one message more than it will report to know the count was capped.
 */
export function mergeGroupWindow(
  existing: readonly NostrEvent[],
  incoming: readonly NostrEvent[],
  cap: number,
): NostrEvent[] {
  if (incoming.length === 0) return existing as NostrEvent[];
  const byId = new Map<string, NostrEvent>();
  for (const event of existing) byId.set(event.id, event);
  let changed = false;
  for (const event of incoming) {
    if (byId.has(event.id)) continue;
    byId.set(event.id, event);
    changed = true;
  }
  // Identity is preserved when nothing is new: four inbox relays delivering four
  // copies of the same message must not repaint the sidebar four times.
  if (!changed) return existing as NostrEvent[];
  return [...byId.values()]
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, cap);
}
