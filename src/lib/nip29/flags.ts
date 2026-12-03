/**
 * The access flags of a NIP-29 group — valueless tags on its `kind:39000`.
 *
 * Each is about people who are NOT members, which is why none of them changed
 * anything on screen while a group rendered the same for everyone:
 *
 * - `private` — only members can read.
 * - `restricted` — only members can write.
 * - `closed` — join requests are ignored (an invite code is the way in).
 * - `hidden` — the metadata itself is withheld from non-members.
 *
 * Absence is the permissive answer in every case.
 */

import type { NostrEvent } from "@/types/nostr";

export interface GroupFlags {
  private: boolean;
  restricted: boolean;
  closed: boolean;
  hidden: boolean;
}

export const GROUP_FLAG_NAMES = [
  "private",
  "restricted",
  "closed",
  "hidden",
] as const satisfies ReadonlyArray<keyof GroupFlags>;

/** What each flag means for a reader, for a tooltip. */
export const GROUP_FLAG_HINTS: Record<keyof GroupFlags, string> = {
  private: "Only members can read",
  restricted: "Only members can write",
  closed: "Join requests are ignored without an invite",
  hidden: "Hidden from non-members",
};

export function groupFlags(metadata: NostrEvent | undefined): GroupFlags {
  const has = (name: string) => !!metadata?.tags.some((tag) => tag[0] === name);
  return {
    private: has("private"),
    restricted: has("restricted"),
    closed: has("closed"),
    hidden: has("hidden"),
  };
}

/** The flags that are set, in display order. */
export function activeGroupFlags(
  flags: GroupFlags | undefined,
): Array<keyof GroupFlags> {
  return flags ? GROUP_FLAG_NAMES.filter((name) => flags[name]) : [];
}

/**
 * Whether the reader is a member, the way the NIP says to check:
 *
 * "The latest of either `kind:9000` or `kind:9001` events present in a group
 * should tell a user that they are currently members of the group or if they
 * were removed. In case none of these exist the user is assumed to not be a
 * member."
 *
 * The published lists come second, and only to say yes: `kind:39002` is
 * optional and may be partial, so absence from it proves nothing, but a relay
 * that lists the reader has no reason to refuse them.
 */
export function isGroupMember(
  self: string,
  listed: readonly { pubkey: string }[],
  /** The newest `kind:9000`/`9001` naming the reader, if the relay has one. */
  latestModeration: NostrEvent | undefined,
): boolean {
  if (latestModeration) return latestModeration.kind === 9000;
  return listed.some((participant) => participant.pubkey === self);
}
