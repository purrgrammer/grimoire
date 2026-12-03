/**
 * NIP-29 roles (#303): the relay's own role names reach the participant list,
 * resolved from a mock relay over a real socket. Throwaway keys.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const account = vi.hoisted(() => ({
  value: undefined as undefined | { pubkey: string },
}));
vi.mock("@/services/accounts", () => ({
  default: {
    active$: account,
    get active() {
      return account.value;
    },
  },
}));

import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import { Nip29Adapter } from "./nip-29-adapter";
import pool from "@/services/relay-pool";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import type { NostrEvent } from "@/types/nostr";

account.value = { pubkey: getPublicKey(generateSecretKey()) };
const RELAY_KEY = generateSecretKey();
const CEO = "c1".repeat(32);
const MOD = "d2".repeat(32);
const MEMBER = "e3".repeat(32);
const now = Math.floor(Date.now() / 1000);

const relays: MockRelay[] = [];
afterEach(async () => {
  pool.close();
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

let counter = 0;
const sign = (kind: number, tags: string[][]) =>
  finalizeEvent(
    { kind, tags, content: "", created_at: now - 100 },
    RELAY_KEY,
  ) as NostrEvent;

async function resolve(build: (group: string) => NostrEvent[]) {
  const group = `roles-${Date.now()}-${counter++}`;
  const relay = await startMockRelay({ kind: "paged", events: build(group) });
  relays.push(relay);
  return new Nip29Adapter().resolveConversation({
    type: "group",
    value: group,
    relays: [relay.url],
  });
}

const who = (
  conversation: Awaited<ReturnType<typeof resolve>>,
  pubkey: string,
) => conversation.participants.find((p) => p.pubkey === pubkey);

describe("NIP-29 roles on the resolved conversation", () => {
  it("carries the relay's role names and descriptions", async () => {
    const conversation = await resolve((g) => [
      sign(39000, [
        ["d", g],
        ["name", "Pizza"],
      ]),
      sign(39001, [
        ["d", g],
        ["p", CEO, "ceo"],
        ["p", MOD, "moderator", "gardener"],
      ]),
      sign(39002, [
        ["d", g],
        ["p", CEO],
        ["p", MEMBER],
      ]),
      sign(39003, [
        ["d", g],
        ["role", "ceo", "runs the place"],
        ["role", "moderator", "deletes messages"],
      ]),
    ]);

    expect(conversation.metadata?.groupRoles).toEqual([
      { name: "ceo", description: "runs the place" },
      { name: "moderator", description: "deletes messages" },
    ]);
    // `role` is still the coarse rank the UI sorts and gates on…
    expect(who(conversation, CEO)?.role).toBe("admin");
    // …and `roles` is what the relay actually said.
    expect(who(conversation, CEO)?.roles).toEqual([
      { name: "ceo", description: "runs the place" },
    ]);
    expect(who(conversation, MOD)?.role).toBe("moderator");
    expect(who(conversation, MOD)?.roles).toEqual([
      { name: "moderator", description: "deletes messages" },
      { name: "gardener" },
    ]);
    expect(who(conversation, MEMBER)).toEqual({
      pubkey: MEMBER,
      role: "member",
    });
  });

  it("keeps the names when the relay publishes no kind 39003", async () => {
    const conversation = await resolve((g) => [
      sign(39000, [["d", g]]),
      sign(39001, [
        ["d", g],
        ["p", CEO, "ceo"],
      ]),
    ]);
    expect(conversation.metadata?.groupRoles).toBeUndefined();
    expect(who(conversation, CEO)?.roles).toEqual([{ name: "ceo" }]);
  });

  it("gives a listed admin with no role label no invented one", async () => {
    const conversation = await resolve((g) => [
      sign(39000, [["d", g]]),
      sign(39001, [
        ["d", g],
        ["p", CEO],
      ]),
    ]);
    expect(who(conversation, CEO)).toEqual({ pubkey: CEO, role: "admin" });
  });
});
