/**
 * The table half of a Concord logout, importing nothing but the database.
 *
 * The user menu imports this statically, so the wipe runs even when the
 * Concord stack itself was never loaded or its chunk fails to load (a stale
 * hash after a deploy, or offline). The stack is lazy, so a logout must not
 * depend on fetching it to forget this account's keys. The in-memory half
 * (derivation memo, sweep memos, …) lives in `clearCommunities`, and only
 * exists once that chunk has loaded, which is when the lazy import resolves
 * from the module registry instead of the network.
 *
 * The rumor store, snapshots and `concordKv` are keyed by COMMUNITY, not by
 * account, so there is no account-scoped delete for them. This wipes them
 * whole. That is correct while grimoire is single-account, and it is the
 * reason a second account would need those tables scoped BEFORE it shipped;
 * otherwise one logout takes the other account's history with it.
 */

import db from "@/services/db";

/** Delete every Concord row this account left. Reports, never throws. */
export async function wipeConcordTables(pubkey: string): Promise<void> {
  // allSettled, NOT all, and NOT sequential awaits: a rejection anywhere in a
  // `Promise.all`, or a throw from an earlier `await`, abandons every wipe
  // after it, which on a wipe is precisely backwards. Every table gets its
  // attempt, and whatever failed is reported rather than swallowed.
  const wipes = await Promise.allSettled([
    // Decrypted community roots and channel keys.
    db.concordCommunities.where("pubkey").equals(pubkey).delete(),
    // Adoptions hold decrypted roots and channel keys of their own.
    db.concordAdoptions.where("pubkey").equals(pubkey).delete(),
    // Writer and certifier secrets (CORD-03 §1): key material too.
    db.concordWriterKeys.where("pubkey").equals(pubkey).delete(),
    // Decrypted rumors, control snapshots, parked wraps, and every cursor,
    // fold, seen-memo, dissolution verdict and notification level in
    // `concordKv`. The table is emptied WHOLE and is treated as Concord-owned:
    // notification-level keys carry a protocol so a NIP-29 container cannot
    // collide with a community, but the rows still live here and a Concord
    // logout still takes them. A family that must outlive one needs its own
    // table, not a different key.
    db.concordRumors.clear(),
    db.concordSnapshots.clear(),
    db.concordPendingWraps.clear(),
    db.concordKv.clear(),
    // Read state is account-scoped: which channels this person was reading
    // and when they last looked.
    db.chatReads.where("pubkey").equals(pubkey).delete(),
    // Queued sends and half-typed drafts: prose this account WROTE, that no
    // relay has even seen. The outbox by column, the drafts by key prefix,
    // since the account is the first segment of a draft's key.
    db.concordOutbox.where("pubkey").equals(pubkey).delete(),
    db.chatDrafts.where("key").startsWith(`${pubkey}:`).delete(),
  ]);
  const failed = wipes.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    console.warn(
      "[concord] some tables survived the logout wipe:",
      failed.map((r) => r.reason),
    );
  }
}
