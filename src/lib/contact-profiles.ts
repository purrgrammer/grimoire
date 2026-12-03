import type { NostrEvent } from "nostr-tools";
import { isValidHexPubkey } from "@/lib/nostr-validation";

/**
 * How many contact profiles one login may ask for.
 *
 * A contact list is relay content and has no size limit — lists of several
 * thousand follows exist. The point here is that `@` offers the people you
 * mention, not to mirror the list, so the most recently followed (clients
 * append) win and the rest resolve the ordinary way: when something renders
 * them.
 */
export const CONTACT_PROFILE_LIMIT = 500;

/**
 * The contacts in a kind 3 whose profiles are worth fetching: valid pubkeys,
 * each once, without the ones already known, newest follows first, capped.
 */
export function contactsMissingProfiles(
  contactList: Pick<NostrEvent, "tags">,
  isKnown: (pubkey: string) => boolean,
  limit: number = CONTACT_PROFILE_LIMIT,
): string[] {
  const missing: string[] = [];
  const seen = new Set<string>();

  for (let i = contactList.tags.length - 1; i >= 0; i--) {
    if (missing.length >= limit) break;
    const [name, value] = contactList.tags[i];
    if (name !== "p" || typeof value !== "string") continue;
    const pubkey = value.toLowerCase();
    if (!isValidHexPubkey(pubkey) || seen.has(pubkey)) continue;
    seen.add(pubkey);
    if (!isKnown(pubkey)) missing.push(pubkey);
  }

  return missing;
}
