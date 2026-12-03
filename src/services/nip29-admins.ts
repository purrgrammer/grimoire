/**
 * The local memory of who administers each NIP-29 group.
 *
 * Written whenever a group's relay answers with its `kind:39001`; read when it
 * does not answer at all. See {@link GroupAdminsRow} for why it exists.
 */

import db from "./db";
import { groupReadKey } from "./nip29-reads";

/** More than a group plausibly has; a relay listing thousands is not trusted to. */
const MAX_ADMINS = 50;

export async function rememberGroupAdmins(
  relayUrl: string,
  groupId: string,
  admins: readonly string[],
): Promise<void> {
  const key = groupReadKey(relayUrl, groupId);
  // An empty list is a relay that published none (or did not answer), which is
  // no reason to forget the admins it named last time.
  if (!key || admins.length === 0) return;
  await db.groupAdmins.put({
    key,
    admins: [...new Set(admins)].slice(0, MAX_ADMINS),
    updatedAt: Date.now(),
  });
}

export async function readGroupAdmins(
  relayUrl: string,
  groupId: string,
): Promise<string[]> {
  const key = groupReadKey(relayUrl, groupId);
  if (!key) return [];
  return (await db.groupAdmins.get(key))?.admins ?? [];
}
