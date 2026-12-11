/**
 * Which Channel grants of an invite bundle this reader keeps (CORD-03 §5
 * Delivery, Path 1; CORD-05 §1, §6). Pure: the fold is the caller's.
 */

import {
  judgeBundleGrant,
  READ_DELIVERY_MAX_JUMP,
} from "@/lib/concord/access-plane";
import type { FoldedControl } from "@/lib/concord/control";
import type { InviteBundle } from "@/lib/concord/invite";
import { isAuthorized, Permissions } from "@/lib/concord/roles";
import {
  channelPermissionsOf,
  isRolesV2Fold,
  rolesV2FoldFailed,
} from "@/lib/concord/roles-v2";

/** The sealed edition's epoch for a Private Channel, if the fold has one. */
function sealedEpochOf(folded: FoldedControl, id: string): number | undefined {
  const raw = (
    folded.channels.get(id)?.metadata as { sealedEpoch?: unknown } | undefined
  )?.sealedEpoch;
  if (typeof raw !== "string" || !/^(0|[1-9][0-9]*)$/.test(raw)) {
    return undefined;
  }
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** A grant's epoch as a safe non-negative integer, or undefined. */
function epochOf(raw: unknown): number | undefined {
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^(0|[1-9][0-9]*)$/.test(raw)
        ? Number(raw)
        : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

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
  /** Channel id (hex) → the epoch this reader already holds. */
  heldEpochs: ReadonlyMap<string, number> = new Map(),
): { bundle: InviteBundle; refused: number } {
  const owner = folded.ownerHex;
  const rolesV2 = isRolesV2Fold(folded);
  // A fold that only looks legacy can't be judged as one: a Roles v2 fold
  // that threw falls back to the legacy Roster, and a plane never read has
  // no genesis metadata. Neither may wave a private key through.
  const unjudgeable =
    !folded.metadata || (!rolesV2 && rolesV2FoldFailed(bundle.community_id));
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
    if (verdict === "public") continue;
    if (verdict === "refused" || unjudgeable) {
      refused++;
      continue;
    }
    // CORD-03 §5: "at an epoch no more than 1024 past the one it holds", and
    // never below the sealed edition's (a stale key). One at or below the
    // held epoch adds nothing.
    const epoch = epochOf(grant.epoch);
    const held = heldEpochs.get(id) ?? 0;
    const sealed = sealedEpochOf(folded, id);
    if (
      epoch === undefined ||
      epoch - held > READ_DELIVERY_MAX_JUMP ||
      (sealed !== undefined && epoch < sealed)
    ) {
      refused++;
      continue;
    }
    if (heldEpochs.has(id) && epoch <= held) continue;
    kept.push(grant);
  }
  return { bundle: { ...bundle, channels: kept }, refused };
}
