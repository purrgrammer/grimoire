import { describe, it, expect } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  type NostrEvent,
} from "nostr-tools/pure";
import eventStore from "./event-store";

/** As a relay delivers it: parsed JSON, carrying no "verified" memo. */
function fromRelay(event: NostrEvent): NostrEvent {
  return JSON.parse(JSON.stringify(event));
}

function note(sk: Uint8Array, content: string): NostrEvent {
  return finalizeEvent(
    { kind: 1, created_at: 1_700_000_000, tags: [], content },
    sk,
  );
}

describe("singleton EventStore verification", () => {
  it("ignores a kind 5 that its claimed author did not sign", () => {
    const victimKey = generateSecretKey();
    const victim = fromRelay(note(victimKey, "still here"));
    expect(eventStore.add(victim)).not.toBeNull();

    // Signed by the attacker, then re-attributed to the victim.
    const forgedDelete = fromRelay({
      ...finalizeEvent(
        {
          kind: 5,
          created_at: 1_700_000_100,
          tags: [["e", victim.id]],
          content: "",
        },
        generateSecretKey(),
      ),
      pubkey: victim.pubkey,
    });

    expect(eventStore.add(forgedDelete)).toBeNull();
    expect(eventStore.getEvent(victim.id)?.content).toBe("still here");
  });

  it("still honours a deletion its author did sign", () => {
    const key = generateSecretKey();
    const target = fromRelay(note(key, "delete me"));
    eventStore.add(target);

    const deletion = fromRelay(
      finalizeEvent(
        {
          kind: 5,
          created_at: 1_700_000_100,
          tags: [["e", target.id]],
          content: "",
        },
        key,
      ),
    );

    expect(eventStore.add(deletion)).not.toBeNull();
    expect(eventStore.getEvent(target.id)).toBeUndefined();
  });

  it("does not hand back a forged copy of a deleted event as accepted", () => {
    const key = generateSecretKey();
    const target = fromRelay(note(key, "original"));
    eventStore.add(target);
    eventStore.add(
      fromRelay(
        finalizeEvent(
          {
            kind: 5,
            created_at: 1_700_000_100,
            tags: [["e", target.id]],
            content: "",
          },
          key,
        ),
      ),
    );

    // Same id and author as the deleted event, different words.
    const forged = fromRelay({ ...target, content: "words they never said" });

    expect(eventStore.add(forged)).toBeNull();
  });
});
