/**
 * NIP-29 timeline references — the `previous` tag.
 *
 * An event sent to a group names a few events its author recently saw ON THAT
 * RELAY, by the first 8 hex characters of their ids. A relay refuses an event
 * whose references it does not hold, which is what stops a message from being
 * replayed into a fork of the group on another relay.
 *
 * What relays actually do with it (relay29 `CheckPreviousTag`, pyramid
 * `groups/reject-event.go`, both read 2026-12-03):
 *
 * - the tag is optional — an event without one is accepted;
 * - only the FIRST `previous` tag is read, so every reference goes in one tag,
 *   as the NIP's own example has it;
 * - each value must prefix one of the last 50 event ids the relay holds for
 *   that group, of ANY kind, in arrival order. One miss refuses the event.
 *
 * So a reference is a liability as well as a proof: a stale one turns a message
 * the relay would have taken into a rejected one. That decides both choices
 * below — the newest events rather than a random sample of the window, and the
 * NIP's recommended minimum of three rather than more.
 */

import type { NostrEvent } from "@/types/nostr";

/** "It's recommended that clients include at least 3". */
export const PREVIOUS_REF_COUNT = 3;

/** "The last 50 events seen by the user in the relay". */
export const PREVIOUS_WINDOW = 50;

/** "The first 8 characters (4 bytes)". */
const REF_LENGTH = 8;

/**
 * The references to send, newest first.
 *
 * `events` must already be scoped to the group AND to the relay — this function
 * cannot recover either attribution. It drops the sender's own events, as the
 * NIP requires, and anything dated in the future: the relay's window is by
 * arrival, and a clock-skewed event sorting first here says nothing about
 * whether the relay still holds it among its newest.
 */
export function pickPreviousRefs(
  events: readonly NostrEvent[],
  self: string,
  nowSecs = Math.floor(Date.now() / 1000),
): string[] {
  const refs: string[] = [];
  const newestFirst = [...events]
    .filter((event) => event.created_at <= nowSecs)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, PREVIOUS_WINDOW);
  for (const event of newestFirst) {
    if (event.pubkey === self) continue;
    const ref = event.id.slice(0, REF_LENGTH);
    if (refs.includes(ref)) continue;
    refs.push(ref);
    if (refs.length === PREVIOUS_REF_COUNT) break;
  }
  return refs;
}

/** One tag carrying every reference, or nothing when there is none to make. */
export function previousTags(refs: readonly string[]): string[][] {
  return refs.length > 0 ? [["previous", ...refs]] : [];
}

/**
 * Whether a publish failed because the relay did not hold a reference.
 *
 * Matched on the word rather than a full phrase: relay29 says "previous id
 * '…' wasn't found in this relay", pyramid "…in this group", and there is no
 * machine-readable prefix for it.
 */
export function isPreviousRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\bprevious\b/i.test(message);
}
