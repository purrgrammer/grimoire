/**
 * Messages reach the pane as the relay sends them, not at EOSE (#277).
 *
 * The mock trickles its page and then holds EOSE, the shape measured against a
 * live group relay: first event in under a second, EOSE seconds later.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey } from "nostr-tools/pure";
import { Nip29Adapter } from "./nip-29-adapter";
import pool from "@/services/relay-pool";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import type { Conversation, Message } from "@/types/chat";
import type { RelayLoadState } from "@/lib/relay-subscription";
import type { NostrEvent } from "@/types/nostr";

const KEY = generateSecretKey();
const now = Math.floor(Date.now() / 1000);

const relays: MockRelay[] = [];
const adapters: Nip29Adapter[] = [];
afterEach(async () => {
  for (const adapter of adapters.splice(0)) adapter.cleanupAll();
  pool.close();
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

let counter = 0;
function open(relay: MockRelay) {
  const groupId = `stream-${Date.now()}-${counter++}`;
  const adapter = new Nip29Adapter();
  adapters.push(adapter);
  const conversation = {
    id: `nip-29:${relay.url}'${groupId}`,
    protocol: "nip-29",
    metadata: { groupId, relayUrl: relay.url },
  } as Conversation;
  return { adapter, conversation, groupId };
}

function messages(groupId: string, count: number): NostrEvent[] {
  return Array.from(
    { length: count },
    (_, i) =>
      finalizeEvent(
        {
          kind: 9,
          created_at: now - (count - i) * 60,
          content: `m${i}`,
          tags: [["h", groupId]],
        },
        KEY,
      ) as NostrEvent,
  );
}

describe("NIP-29 message streaming", () => {
  it("shows messages while the relay is still sending, before EOSE", async () => {
    const events: NostrEvent[] = [];
    const relay = await startMockRelay({
      kind: "paged",
      events,
      trickleMs: 40,
      eoseDelayMs: 1_500,
    });
    relays.push(relay);
    const { adapter, conversation, groupId } = open(relay);
    events.push(...messages(groupId, 10));

    const states: RelayLoadState[] = [];
    const batches: Message[][] = [];
    const sub = adapter
      .loadMessages(conversation, { onStatus: (s) => states.push(s) })
      .subscribe((batch) => batches.push(batch));
    try {
      await vi.waitFor(() => expect(batches.length).toBeGreaterThan(0));
      // The relay has not said EOSE: the read is still loading.
      expect(states.at(-1)?.status).toBe("loading");
      expect(batches[0].length).toBeGreaterThan(0);
      expect(batches[0].length).toBeLessThan(10);

      await vi.waitFor(() => expect(batches.at(-1)).toHaveLength(10), {
        timeout: 4_000,
      });
      // Ascending, whatever order they arrived in.
      expect(batches.at(-1)!.map((m) => m.content)).toEqual(
        Array.from({ length: 10 }, (_, i) => `m${i}`),
      );
      // Coalesced: far fewer repaints than events.
      expect(batches.length).toBeLessThan(10);
    } finally {
      sub.unsubscribe();
    }
  }, 10_000);

  it("does not call a group empty before the relay has answered", async () => {
    const relay = await startMockRelay({
      kind: "paged",
      events: [],
      eoseDelayMs: 600,
    });
    relays.push(relay);
    const { adapter, conversation } = open(relay);

    const batches: Message[][] = [];
    const started = Date.now();
    const sub = adapter
      .loadMessages(conversation)
      .subscribe((batch) => batches.push(batch));
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(batches).toEqual([]);
      await vi.waitFor(() => expect(batches).toEqual([[]]), { timeout: 3_000 });
      expect(Date.now() - started).toBeGreaterThanOrEqual(550);
    } finally {
      sub.unsubscribe();
    }
  }, 10_000);
});
