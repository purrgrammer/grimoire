/**
 * The adapter's half of moved/forked-group detection (#310): it writes the
 * admins down while the relay answers, and repoints the reader's own list only
 * when asked. Mock relay over a real socket, throwaway keys.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const account = vi.hoisted(() => ({
  value: undefined as undefined | { pubkey: string; signer: unknown },
}));
vi.mock("@/services/accounts", () => ({
  default: {
    active$: account,
    get active() {
      return account.value;
    },
  },
}));
const published = vi.hoisted(() => [] as unknown[]);
vi.mock("@/services/hub", () => ({
  publishEvent: async (event: unknown) => {
    published.push(event);
  },
  publishEventToRelays: async () => undefined,
}));

import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import { PrivateKeySigner } from "applesauce-signers";
import { Nip29Adapter } from "./nip-29-adapter";
import pool from "@/services/relay-pool";
import db from "@/services/db";
import eventStore from "@/services/event-store";
import { readGroupAdmins } from "@/services/nip29-admins";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import type { Conversation } from "@/types/chat";
import type { NostrEvent } from "@/types/nostr";

const MY_KEY = generateSecretKey();
const ME = getPublicKey(MY_KEY);
account.value = { pubkey: ME, signer: new PrivateKeySigner(MY_KEY) };
const RELAY_KEY = generateSecretKey();
const ADMIN = "a1".repeat(32);
const now = Math.floor(Date.now() / 1000);

const relays: MockRelay[] = [];
beforeEach(async () => {
  published.length = 0;
  await db.groupAdmins.clear();
});
afterEach(async () => {
  pool.close();
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

let counter = 0;

describe("NIP-29 moved groups, adapter side", () => {
  it("remembers the admins the relay named, for when it is gone", async () => {
    const group = `moved-${Date.now()}-${counter++}`;
    const sign = (kind: number, tags: string[][]) =>
      finalizeEvent(
        { kind, tags, content: "", created_at: now - 100 },
        RELAY_KEY,
      ) as NostrEvent;
    const relay = await startMockRelay({
      kind: "paged",
      events: [
        sign(39000, [["d", group]]),
        sign(39001, [
          ["d", group],
          ["p", ADMIN, "admin"],
        ]),
        sign(39002, [
          ["d", group],
          ["p", ME],
        ]),
      ],
    });
    relays.push(relay);

    await new Nip29Adapter().resolveConversation({
      type: "group",
      value: group,
      relays: [relay.url],
    });

    await vi.waitFor(async () =>
      expect(await readGroupAdmins(relay.url, group)).toEqual([ADMIN]),
    );
    // Members are not admins, and are not who the NIP says to ask.
    expect(await readGroupAdmins(relay.url, group)).not.toContain(ME);
  });

  it("repoints the reader's own list at the new relay, on request", async () => {
    const group = `moved-${Date.now()}-${counter++}`;
    eventStore.add(
      finalizeEvent(
        {
          kind: 10009,
          content: "",
          created_at: now - 50,
          tags: [
            ["group", "other", "wss://old.example.com"],
            ["group", group, "wss://old.example.com"],
          ],
        },
        MY_KEY,
      ) as NostrEvent,
    );
    const conversation = {
      id: `nip-29:wss://old.example.com'${group}`,
      protocol: "nip-29",
      metadata: { groupId: group, relayUrl: "wss://old.example.com" },
    } as Conversation;

    await new Nip29Adapter().moveGroupBookmark(
      conversation,
      "wss://new.example.com",
    );

    expect(published).toHaveLength(1);
    const event = published[0] as NostrEvent;
    expect(event.kind).toBe(10009);
    expect(event.pubkey).toBe(ME);
    expect(event.tags).toEqual([
      ["group", "other", "wss://old.example.com"],
      ["group", group, "wss://new.example.com/"],
    ]);
  });

  it("publishes nothing for a group the reader never listed", async () => {
    const conversation = {
      id: "nip-29:wss://old.example.com'unlisted",
      protocol: "nip-29",
      metadata: { groupId: "unlisted", relayUrl: "wss://old.example.com" },
    } as Conversation;

    await expect(
      new Nip29Adapter().moveGroupBookmark(
        conversation,
        "wss://new.example.com",
      ),
    ).rejects.toThrow(/not in your list/);
    expect(published).toEqual([]);
  });
});
