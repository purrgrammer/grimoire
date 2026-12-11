/**
 * Which Channel grants of an invite bundle this reader keeps (CORD-03 §5
 * Delivery, Path 1; CORD-05 §1, §6). Pure: the fold is the caller's.
 */

import { judgeBundleGrant } from "@/lib/concord/access-plane";
import type { FoldedControl } from "@/lib/concord/control";
import type { InviteBundle } from "@/lib/concord/invite";
import { isAuthorized, Permissions } from "@/lib/concord/roles";
import { channelPermissionsOf, isRolesV2Fold } from "@/lib/concord/roles-v2";

/**
 * The bundle with only the Channel grants this reader may keep (CORD-03 §5,
 * CORD-05 §1): public grants (key = `community_root`) are not private keys,
 * and a private key needs an entitled reader and, for a Direct Invite, an
 * entitled sender. Guestbook departures are not read here: the fold's Roster
 * and Banlist decide.
 */
export function entitledBundle(
  bundle: InviteBundle,
  folded: FoldedControl,
  self: string,
  sender?: string,
): { bundle: InviteBundle; refused: number } {
  const owner = folded.ownerHex;
  const rolesV2 = isRolesV2Fold(folded);
  const isBanned = (m: string) => folded.banned.has(m.toLowerCase());
  const kept: NonNullable<InviteBundle["channels"]> = [];
  let refused = 0;
  for (const grant of Array.isArray(bundle.channels) ? bundle.channels : []) {
    if (
      !grant ||
      typeof grant.id !== "string" ||
      typeof grant.key !== "string" ||
      !/^[0-9a-f]{64}$/i.test(grant.id) ||
      !/^[0-9a-f]{64}$/i.test(grant.key)
    ) {
      refused++;
      continue;
    }
    const id = grant.id.toLowerCase();
    const verdict = judgeBundleGrant(grant, {
      root: bundle.community_root,
      ...(sender ? { sender } : {}),
      rolesV2,
      channel: folded.channels.get(id),
      authority: {
        self: self.toLowerCase(),
        owner,
        permissions: (m) =>
          m === owner
            ? ~0n
            : channelPermissionsOf(folded, id, m, {
                creatorUnknown: "lower-bound",
              }),
        manages: (m) =>
          m === owner ||
          (!isBanned(m) &&
            isAuthorized(folded.roster, m, owner, Permissions.MANAGE_CHANNELS)),
        isBanned,
        isMember: () => true,
      },
    });
    if (verdict === "private") kept.push(grant);
    else if (verdict === "refused") refused++;
  }
  return { bundle: { ...bundle, channels: kept }, refused };
}
