import { EventStore } from "applesauce-core";
import type { NostrEvent } from "nostr-tools";

/**
 * The singleton store, with one hole in applesauce's `add()` closed.
 *
 * Upstream verifies an event's signature just before inserting it — which is
 * AFTER two early returns that hand the event straight back (applesauce-core
 * 6.2.0, `event-store.js` `add()`):
 *
 *  - a kind 5 is passed to the delete manager and returned, unverified. A
 *    relay could therefore serve `{kind: 5, pubkey: <anyone>, tags: [["e",
 *    id]]}` with a junk signature and have that author's event removed from
 *    the store, i.e. hidden everywhere in the app.
 *  - an event matching a recorded deletion is returned, unverified, as if it
 *    had been accepted. Chained after the first, that is a forged event under
 *    any pubkey coming out of `mapEventsToStore` — and so out of
 *    `pool.subscription()`, `requestEvents()` and `streamWithEose()` — as
 *    though the store had vouched for it.
 *
 * Verifying first closes both. The verdict is memoized on the event object by
 * nostr-tools, so upstream's own check further down becomes a property read:
 * no event is verified twice.
 */
class VerifiedEventStore extends EventStore {
  add(event: NostrEvent, fromRelay?: string): NostrEvent | null {
    if (this.verifyEvent && this.verifyEvent(event) === false) return null;
    return super.add(event, fromRelay);
  }
}

const eventStore: EventStore = new VerifiedEventStore();

export default eventStore;
