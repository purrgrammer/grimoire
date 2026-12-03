import { Subscription } from "rxjs";
import eventStore from "./event-store";
import profileSearch from "./profile-search";
import { addressLoader, profileLoader } from "./loaders";
import { contactsMissingProfiles } from "@/lib/contact-profiles";

/**
 * Fill the `@` autocomplete with the people an account follows.
 *
 * Profile search only knows the kind 0s that have passed through the event
 * store or sit in IndexedDB from an earlier session. On a fresh login that is
 * the user's own profile and nothing else, so `@` offers nobody until enough
 * feeds have been scrolled to drag profiles in by accident.
 *
 * This loads the account's contact list and then the profiles on it that are
 * not known yet. The profiles land in the event store, which is where
 * `profileSearch` already listens — nothing is written to the index from here.
 *
 * Bounded on every side: one pass per version of the contact list, known
 * profiles skipped, the count capped (`CONTACT_PROFILE_LIMIT`), and the
 * requests go through `profileLoader`, which batches them into a handful of
 * REQs instead of one per contact.
 *
 * Returns a teardown that cancels whatever is still in flight.
 */
export function warmContactProfiles(pubkey: string): () => void {
  const subscription = new Subscription();
  let warmedFor: string | undefined;

  subscription.add(addressLoader({ kind: 3, pubkey }).subscribe());

  subscription.add(
    eventStore.replaceable(3, pubkey, "").subscribe((contactList) => {
      if (!contactList || contactList.id === warmedFor) return;
      warmedFor = contactList.id;

      const missing = contactsMissingProfiles(
        contactList,
        (contact) =>
          eventStore.hasReplaceable(0, contact) ||
          profileSearch.getByPubkey(contact) !== undefined,
      );

      for (const contact of missing) {
        subscription.add(
          profileLoader({ kind: 0, pubkey: contact }).subscribe(),
        );
      }
    }),
  );

  return () => subscription.unsubscribe();
}
