/**
 * The group list's last message, against a relay over a real socket (#292).
 *
 * The row showed the wrong author. The REQ has always asked for `kinds:[9]`,
 * so nothing here turns on what the client asks for — it turns on what the
 * relay sends back, which nothing checked. The mock's `normal` behaviour
 * serves its events whatever the filter says, which is exactly that relay.
 */

// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

vi.mock("@/services/accounts", async () => {
  const { BehaviorSubject } = await import("rxjs");
  return {
    default: { active$: new BehaviorSubject({ pubkey: "aa".repeat(32) }) },
  };
});

import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import pool from "@/services/relay-pool";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import { useGroupLastMessages } from "./useNip29GroupList";
import type { NostrEvent } from "@/types/nostr";

const ADMIN = generateSecretKey();
const MEMBER = generateSecretKey();
const now = Math.floor(Date.now() / 1000);

const relays: MockRelay[] = [];
afterEach(async () => {
  pool.close();
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

let counter = 0;
const freshGroup = () => `last-${Date.now()}-${counter++}`;

function sign(
  key: Uint8Array,
  kind: number,
  group: string,
  created_at: number,
  content: string,
  extra: string[][] = [],
): NostrEvent {
  return finalizeEvent(
    { kind, created_at, content, tags: [["h", group], ...extra] },
    key,
  ) as NostrEvent;
}

async function lastMessageOf(group: string, events: NostrEvent[]) {
  const relay = await startMockRelay({ kind: "normal", events });
  relays.push(relay);
  const relayUrl = `${relay.url}/`;
  const entries = [{ groupId: group, relayUrl }];
  const { result } = renderHook(() => useGroupLastMessages(entries));
  const key = `${relayUrl}'${group}`;
  await waitFor(() => expect(result.current.get(key)).toBeDefined());
  return result.current.get(key)!;
}

describe("useGroupLastMessages against a relay", () => {
  it("shows the last MESSAGE when the relay also sends moderation events", async () => {
    const group = freshGroup();
    const message = sign(MEMBER, 9, group, now - 60, "see you friday");
    // Newer than the message, signed by an admin, and not asked for.
    const putUser = sign(ADMIN, 9000, group, now - 10, "welcome", [
      ["p", getPublicKey(MEMBER)],
    ]);

    const last = await lastMessageOf(group, [message, putUser]);

    expect(last.id).toBe(message.id);
    expect(last.pubkey).toBe(getPublicKey(MEMBER));
  });

  it("does not let a message dated far ahead hold the row", async () => {
    const group = freshGroup();
    const pinned = sign(ADMIN, 9, group, now + 86_400 * 365, "first!");
    const real = sign(MEMBER, 9, group, now - 30, "the actual latest");

    const last = await lastMessageOf(group, [pinned, real]);

    expect(last.id).toBe(real.id);
    expect(last.pubkey).toBe(getPublicKey(MEMBER));
  });
});
