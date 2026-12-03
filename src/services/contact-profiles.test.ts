import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  type NostrEvent,
} from "nostr-tools";

const requested = vi.hoisted(() => ({
  lists: [] as string[],
  profiles: [] as string[],
  cancelled: 0,
}));

vi.mock("./loaders", () => {
  const pending = () => ({
    subscribe: () => ({ unsubscribe: () => void requested.cancelled++ }),
  });
  return {
    addressLoader: (pointer: { pubkey: string }) => {
      requested.lists.push(pointer.pubkey);
      return pending();
    },
    profileLoader: (pointer: { pubkey: string }) => {
      requested.profiles.push(pointer.pubkey);
      return pending();
    },
  };
});

import eventStore from "./event-store";
import { warmContactProfiles } from "./contact-profiles";
import { CONTACT_PROFILE_LIMIT } from "@/lib/contact-profiles";

let seq = 0;
/** A pubkey nobody holds the key to — enough for a `p` tag. */
const stranger = () => (++seq).toString(16).padStart(64, "c");

/** Throwaway keys: the event store verifies what it is handed. */
function identity() {
  const secret = generateSecretKey();
  return { secret, pubkey: getPublicKey(secret) };
}

function event(
  kind: number,
  author: { secret: Uint8Array },
  tags: string[][],
  created_at = 1_700_000_000,
): NostrEvent {
  return finalizeEvent(
    {
      kind,
      created_at,
      tags,
      content: kind === 0 ? JSON.stringify({ name: "someone" }) : "",
    },
    author.secret,
  );
}

beforeEach(() => {
  requested.lists = [];
  requested.profiles = [];
  requested.cancelled = 0;
});

describe("warmContactProfiles", () => {
  it("asks for the account's contact list", () => {
    const user = identity();
    const stop = warmContactProfiles(user.pubkey);

    expect(requested.lists).toEqual([user.pubkey]);
    expect(requested.profiles).toEqual([]);
    stop();
  });

  it("asks for the profiles of contacts it does not know", () => {
    const user = identity();
    const known = identity();
    const unknown = stranger();
    eventStore.add(event(0, known, []));

    const stop = warmContactProfiles(user.pubkey);
    eventStore.add(
      event(3, user, [
        ["p", known.pubkey],
        ["p", unknown],
      ]),
    );

    expect(requested.profiles).toEqual([unknown]);
    stop();
  });

  it("works from a contact list that was already in the store", () => {
    const user = identity();
    const contact = stranger();
    eventStore.add(event(3, user, [["p", contact]]));

    const stop = warmContactProfiles(user.pubkey);

    expect(requested.profiles).toEqual([contact]);
    stop();
  });

  it("never asks for more than the cap", () => {
    const user = identity();
    const tags = Array.from({ length: CONTACT_PROFILE_LIMIT + 300 }, () => [
      "p",
      stranger(),
    ]);

    const stop = warmContactProfiles(user.pubkey);
    eventStore.add(event(3, user, tags));

    expect(requested.profiles).toHaveLength(CONTACT_PROFILE_LIMIT);
    stop();
  });

  it("does not ask again for a contact list it has already walked", () => {
    const user = identity();
    const list = event(3, user, [["p", stranger()]]);

    const stop = warmContactProfiles(user.pubkey);
    eventStore.add(list);
    eventStore.add(list);
    eventStore.add(event(0, identity(), []));

    expect(requested.profiles).toHaveLength(1);
    stop();
  });

  it("picks up a newer contact list, and only its new contacts", () => {
    const user = identity();
    const first = identity();
    const second = stranger();

    const stop = warmContactProfiles(user.pubkey);
    eventStore.add(event(3, user, [["p", first.pubkey]], 1_700_000_000));
    eventStore.add(event(0, first, []));
    eventStore.add(
      event(
        3,
        user,
        [
          ["p", first.pubkey],
          ["p", second],
        ],
        1_700_000_100,
      ),
    );

    expect(requested.profiles).toEqual([first.pubkey, second]);
    stop();
  });

  it("cancels what is in flight on teardown and stops listening", () => {
    const user = identity();
    const stop = warmContactProfiles(user.pubkey);
    eventStore.add(event(3, user, [["p", stranger()]]));

    stop();
    // the contact list load and the one profile load
    expect(requested.cancelled).toBe(2);

    eventStore.add(event(3, user, [["p", stranger()]], 1_800_000_000));
    expect(requested.profiles).toHaveLength(1);
  });
});
