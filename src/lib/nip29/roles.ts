/**
 * NIP-29 roles, in the relay's own words.
 *
 * Role names are "arbitrarily defined by the relays": one calls its staff
 * `admin` and `moderator`, another `ceo` and `gardener`. `kind:39003` MAY list
 * the names a relay supports with a description of each, and `kind:39001`
 * gives every listed user one or more of them. Neither says what a role is
 * allowed to do — that stays relay policy — so these are labels to show, not
 * permissions to act on.
 */

import type { NostrEvent } from "@/types/nostr";

export const KIND_GROUP_ROLES = 39003;

export interface GroupRole {
  name: string;
  /** The relay's explanation of the role, when it gives one. */
  description?: string;
}

/** The `role` tags of a `kind:39003`, in the relay's order, first name wins. */
export function parseGroupRoles(event: NostrEvent | undefined): GroupRole[] {
  if (!event) return [];
  const roles = new Map<string, GroupRole>();
  for (const tag of event.tags) {
    if (tag[0] !== "role") continue;
    const name = tag[1]?.trim();
    if (!name || roles.has(name)) continue;
    const description = tag[2]?.trim();
    roles.set(name, description ? { name, description } : { name });
  }
  return [...roles.values()];
}

/**
 * The roles one `p` tag of a `kind:39001` gives its user —
 * `["p", <pubkey>, <role>, <role>, …]` — each with the relay's description
 * when `kind:39003` has one. A role the relay did not advertise is kept: "the
 * relay may also accept other role names".
 */
export function rolesOfAdminTag(
  tag: readonly string[],
  supported: readonly GroupRole[] = [],
): GroupRole[] {
  const seen = new Set<string>();
  const roles: GroupRole[] = [];
  for (const raw of tag.slice(2)) {
    const name = raw?.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    roles.push(supported.find((role) => role.name === name) ?? { name });
  }
  return roles;
}
