/**
 * NIP-29 moderation events — the tags of `kind:9000`, `9001`, `9002` and
 * `9005`, and who is offered them.
 *
 * Pure builders, so the wire shape is tested without a signer or a relay. The
 * adapter adds the timeline references and publishes to the group's relay,
 * which is the only thing that decides whether the action is allowed: roles
 * are labels the relay defines (`kind:39003` describes them in prose), and no
 * part of the NIP says what a role may do.
 */

import { nip19 } from "nostr-tools";
import type { Participant } from "@/types/chat";

export const KIND_PUT_USER = 9000;
export const KIND_REMOVE_USER = 9001;
export const KIND_EDIT_METADATA = 9002;
export const KIND_DELETE_EVENT = 9005;

/**
 * Whether to OFFER moderation to this reader.
 *
 * "Users with any roles that have any privilege can be considered admins in a
 * broad sense and be returned in the `kind:39001` event" — so being listed
 * there is the only signal a client has. It is an offer, not a permission: a
 * relay whose `secretary` may pin but not remove will say so when asked, and
 * that refusal is shown as it comes.
 */
export function canModerateGroup(
  participants: readonly Participant[],
  pubkey: string | undefined,
): boolean {
  if (!pubkey) return false;
  return participants.some(
    (p) =>
      p.pubkey === pubkey && (p.role === "admin" || p.role === "moderator"),
  );
}

/** `put-user`: "`p` with pubkey hex and optional roles". */
export function buildPutUserTags(
  groupId: string,
  pubkey: string,
  roles: readonly string[] = [],
): string[][] {
  return [
    ["h", groupId],
    ["p", pubkey, ...roles.map((r) => r.trim()).filter(Boolean)],
  ];
}

/** `remove-user`: "`p` with pubkey hex". */
export function buildRemoveUserTags(
  groupId: string,
  pubkey: string,
): string[][] {
  return [
    ["h", groupId],
    ["p", pubkey],
  ];
}

/** `delete-event`: "`e` with event id hex". */
export function buildDeleteEventTags(
  groupId: string,
  eventId: string,
): string[][] {
  return [
    ["h", groupId],
    ["e", eventId],
  ];
}

/** The fields this client edits. An empty string removes the field. */
export interface GroupMetadataEdit {
  name?: string;
  about?: string;
  picture?: string;
}

const EDITABLE = ["name", "about", "picture"] as const;

/**
 * `edit-metadata`: "all the fields of group-metadata".
 *
 * ALL of them, which is why this starts from the group's current `kind:39000`
 * rather than from the form. An edit is a replacement on relays that implement
 * the current spec: a `kind:9002` without the `parent` tag detaches a subgroup,
 * one that does not list every `child` "MUST be rejected", and one without
 * `private` or `closed` opens a group that was neither. Renaming a group must
 * not do any of that, so every tag this client does not edit is carried over
 * exactly as the relay published it.
 */
export function buildEditMetadataTags(
  groupId: string,
  currentMetadataTags: readonly string[][],
  edit: GroupMetadataEdit,
): string[][] {
  const edited = new Set<string>(
    EDITABLE.filter((field) => edit[field] !== undefined),
  );
  const tags: string[][] = [["h", groupId]];
  for (const field of EDITABLE) {
    const value = edit[field]?.trim();
    if (value) tags.push([field, value]);
  }
  for (const tag of currentMetadataTags) {
    // `d` is the 39000's own address; the 9002 names the group with `h`.
    if (tag[0] === "d" || tag[0] === "h" || edited.has(tag[0])) continue;
    tags.push([...tag]);
  }
  return tags;
}

/**
 * A pubkey out of what someone pasted into "add member": hex, `npub1…` or
 * `nprofile1…`, with or without a `nostr:` prefix.
 */
export function parseMemberInput(input: string): string | undefined {
  const value = input.trim().replace(/^nostr:/i, "");
  if (/^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
  try {
    const decoded = nip19.decode(value);
    if (decoded.type === "npub") return decoded.data;
    if (decoded.type === "nprofile") return decoded.data.pubkey;
  } catch {
    // Not bech32.
  }
  return undefined;
}
