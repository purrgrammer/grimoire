/**
 * Leaving a Community (CORD-02 §5, §8): a member action, like joining.
 *
 * In order:
 * 1. The List is read first ("every write ... is a read-modify-write"), and
 *    nothing is written when part of it would not decrypt or none of it was
 *    served: a tombstone published over an unread fragment would replace
 *    every membership in it.
 * 2. The departing membership's keys are captured locally "before tombstoning
 *    it; afterwards there is nothing left to capture" (§8, SHOULD). Kept in
 *    `concordKv`, so the logout wipe takes them.
 * 3. The List tombstone, the entry it retires dropped (§8). It goes FIRST:
 *    if it fails nothing else happens, so no member reads this one as gone
 *    while every device still holds the membership.
 * 4. The member's own word that they left: a self-signed Leave (kind 3306,
 *    content "leave") at the current epoch's Guestbook (§5). Off-consensus, so
 *    a failure is reported and the leave stands.
 * 5. Local teardown: the vault re-read drops the membership (and its
 *    adoptions); once it has, the decrypted messages go with it.
 *
 * Refused for the owner and for a staffer holding the `control_root`: the
 * entry is the only place that key lives (§8), and no invite carries it back.
 *
 * Grimoire never rekeys, kicks or bans: leaving changes only this member's
 * own records.
 */

import { guestbookGroupKey } from "@/lib/concord/derive";
import { mergeCommunityLists } from "@/lib/concord/community-list";
import { LEAVE_RUMOR } from "@/lib/concord/join";
import {
  KIND_COMMUNITY_LIST_LEGACY,
  KIND_SEAL_ENCRYPTED,
} from "@/lib/concord/kinds";
import { buildRumor, sealRumor, wrapSeal } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";
import {
  loadStoredCommunities,
  readListSlotsForWrite,
  syncCommunities,
} from "@/services/concord-communities";
import {
  JoinError,
  writeMembership,
  type JoinSigner,
} from "@/services/concord-join";
import { publishWrap } from "@/services/concord-publish";
import { clearCommunityRumors } from "@/services/concord-rumor-store";
import db from "@/services/db";

export interface LeaveOutcome {
  communityId: string;
  /** Which generations of the List carry the tombstone. */
  listKinds: number[];
  /** The Guestbook is off-consensus: a failure costs visibility only. */
  guestbook: "published" | "failed";
  guestbookError?: string;
}

/** Where the departing membership's keys are captured (CORD-02 §8). */
export const departedKey = (pubkey: string, communityId: string) =>
  `concord:departed:${pubkey}:${communityId}`;

/** Publish the member's own Leave at the community's current Guestbook. */
export async function publishGuestbookLeave(
  community: Community,
  pubkey: string,
  signer: JoinSigner,
  ms = Date.now(),
): Promise<void> {
  const group = guestbookGroupKey(
    community.root,
    community.id,
    community.rootEpoch,
  );
  const rumor = buildRumor({
    kind: LEAVE_RUMOR.kind,
    content: LEAVE_RUMOR.content,
    tags: [],
    pubkey,
    ms,
  });
  const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, group, signer);
  await publishWrap(community.relays, wrapSeal(seal, group));
}

/** Leave one Community. Throws {@link JoinError} when nothing was written. */
export async function leaveCommunity(
  communityId: string,
  pubkey: string,
  signer: JoinSigner,
): Promise<LeaveOutcome> {
  if (!signer.nip44) {
    throw new JoinError(
      "This signer cannot leave: the Community List is encrypted to yourself, which needs NIP-44.",
    );
  }
  const id = communityId.toLowerCase();
  const community = (await loadStoredCommunities(pubkey)).find(
    (c) => c.idHex === id,
  );
  if (!community) throw new JoinError("You are not in this community.");
  if (community.owner === pubkey.toLowerCase()) {
    throw new JoinError(
      "You own this community, and an owner cannot leave it: the owner is always a member.",
    );
  }
  if (community.controlRoot) {
    throw new JoinError(
      "You hold this community's control key (you are staff). Leaving would remove it from every device, and no invite can give it back, so grimoire does not do it. Ask the owner to remove your role first.",
    );
  }

  const { slots, unreadable } = await readListSlotsForWrite(pubkey, signer);
  if (unreadable > 0) {
    throw new JoinError(
      "Part of your Community List would not decrypt just now, so nothing was changed. Check the signer holding your key and try again.",
    );
  }
  if (slots.length === 0) {
    throw new JoinError(
      "Your Community List could not be read from any relay just now, so nothing was changed. Try again in a moment.",
    );
  }

  // §8: capture before tombstoning. The entry as the List holds it — seed and
  // current — is the only path back to pre-leave history on a re-join.
  const entry = mergeCommunityLists(
    slots.map((slot) => ({
      list: slot.list,
      rank: slot.kind === KIND_COMMUNITY_LIST_LEGACY ? 1 : 0,
    })),
  ).entries.find((e) => e.community_id?.toLowerCase() === id);
  if (entry) {
    await db.concordKv.put({
      key: departedKey(pubkey, id),
      value: { entry, capturedAt: Date.now() },
    });
  }

  // Liveness is `added_at > removed_at`: a tombstone dated before an
  // `added_at` written by a device whose clock runs ahead would lose.
  const addedAt = typeof entry?.added_at === "number" ? entry.added_at : 0;
  const outcome: LeaveOutcome = {
    communityId: id,
    listKinds: [],
    guestbook: "published",
  };
  try {
    outcome.listKinds = await writeMembership(
      slots,
      { kind: "leave", removedAt: Math.max(Date.now(), addedAt + 1) },
      id,
      { pubkey, signer },
    );
  } catch (error) {
    throw new JoinError(
      `You have not left: your community list could not be updated (${error instanceof Error ? error.message : String(error)}). Nothing was announced; try again.`,
    );
  }

  try {
    await publishGuestbookLeave(community, pubkey, signer);
  } catch (error) {
    outcome.guestbook = "failed";
    outcome.guestbookError =
      error instanceof Error ? error.message : String(error);
  }

  // The messages go only once the vault no longer holds the membership, so
  // a failed re-read cannot leave an emptied community in the sidebar.
  const synced = await syncCommunities(pubkey, signer).then(
    () => true,
    () => false,
  );
  if (synced) await clearCommunityRumors(id).catch(() => undefined);
  return outcome;
}

/** The keys captured when this account left `communityId`, if any. */
export async function departedEntry(
  pubkey: string,
  communityId: string,
): Promise<unknown> {
  const row = await db.concordKv.get(departedKey(pubkey, communityId));
  return row?.value;
}
