/**
 * Finding a NIP-29 group that moved or forked.
 *
 * A group is its id plus the relay enforcing it, so when that relay goes away
 * — or the community splits — the same id turns up on another relay. The NIP's
 * way to notice: "look at the `kind:10009` event of the group's admins … If a
 * `kind:10009` entry for a group now points to a different relay hint than the
 * one the client was previously using, the client SHOULD notify the user that
 * the group may have moved or been forked".
 *
 * "May have": one admin listing the group elsewhere is evidence, not proof —
 * it is also exactly what a fork by one admin looks like. So this reports WHO
 * lists it WHERE and decides nothing; the reader does.
 */

import { normalizeRelayURL } from "@/lib/relay-url";
import type { NostrEvent } from "@/types/nostr";

export const KIND_GROUP_LIST = 10009;

export interface GroupRelocation {
  /** Where the group is now listed, normalized. */
  relayUrl: string;
  /** The admins whose list points there. */
  by: string[];
}

/** A tag value as a normalized relay URL, or undefined when it is not one. */
function asRelay(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  // A scheme that is not a relay's is not coerced into one.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^wss?:\/\//i.test(raw))
    return undefined;
  try {
    const url = normalizeRelayURL(raw);
    return /^wss?:\/\//.test(url) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The relay hint of a `group` tag. */
function relayOf(tag: readonly string[]): string | undefined {
  return asRelay(tag[2]);
}

/**
 * Where else the group's admins list it.
 *
 * `lists` are `kind:10009` events; only those authored by `admins` count, and
 * only the newest per author. An admin who still lists the group on the
 * current relay is not saying it moved — they may simply be in both, as with a
 * replica — so their other entries are left out. Most-attested relay first.
 */
export function findRelocations(
  groupId: string,
  currentRelayUrl: string,
  admins: readonly string[],
  lists: readonly NostrEvent[],
): GroupRelocation[] {
  let current: string;
  try {
    current = normalizeRelayURL(currentRelayUrl);
  } catch {
    return [];
  }
  const newest = new Map<string, NostrEvent>();
  for (const list of lists) {
    if (list.kind !== KIND_GROUP_LIST || !admins.includes(list.pubkey))
      continue;
    const held = newest.get(list.pubkey);
    if (!held || list.created_at > held.created_at)
      newest.set(list.pubkey, list);
  }

  const byRelay = new Map<string, string[]>();
  for (const [admin, list] of newest) {
    const relays = new Set<string>();
    for (const tag of list.tags) {
      if (tag[0] !== "group" || tag[1] !== groupId) continue;
      const relay = relayOf(tag);
      if (relay) relays.add(relay);
    }
    if (relays.size === 0 || relays.has(current)) continue;
    for (const relay of relays) {
      byRelay.set(relay, [...(byRelay.get(relay) ?? []), admin]);
    }
  }
  return [...byRelay.entries()]
    .map(([relayUrl, by]) => ({ relayUrl, by }))
    .sort((a, b) => b.by.length - a.by.length);
}

/**
 * The reader's own `kind:10009` tags with the group pointed at its new relay,
 * or undefined when their list does not hold the group on the old one — there
 * is nothing of theirs to migrate then.
 *
 * Everything else in the list, and anything after the relay in the tag itself,
 * is carried over; an entry already pointing at the new relay is not doubled.
 * NIP-51 has the list name "each relay in use" in `r` tags: a list that keeps
 * those gains one for the new relay (the old one stays — other groups may
 * still be there); a list that never had any is left without.
 */
export function moveGroupTag(
  tags: readonly string[][],
  groupId: string,
  fromRelayUrl: string,
  toRelayUrl: string,
): string[][] | undefined {
  let from: string;
  let to: string;
  try {
    from = normalizeRelayURL(fromRelayUrl);
    to = normalizeRelayURL(toRelayUrl);
  } catch {
    return undefined;
  }
  const isGroupAt = (tag: readonly string[], relay: string) =>
    tag[0] === "group" && tag[1] === groupId && relayOf(tag) === relay;
  if (from === to || !tags.some((tag) => isGroupAt(tag, from)))
    return undefined;
  const alreadyThere = tags.some((tag) => isGroupAt(tag, to));
  const next: string[][] = [];
  for (const tag of tags) {
    if (!isGroupAt(tag, from)) {
      next.push([...tag]);
      continue;
    }
    if (!alreadyThere) next.push(["group", groupId, to, ...tag.slice(3)]);
  }
  const relayTags = next.filter((tag) => tag[0] === "r");
  if (relayTags.length > 0 && !relayTags.some((tag) => asRelay(tag[1]) === to))
    next.push(["r", to]);
  return next;
}
