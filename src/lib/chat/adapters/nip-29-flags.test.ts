/**
 * NIP-29 metadata flags and the reader's membership (#308), resolved from a
 * relay over a real socket. Throwaway keys, localhost only.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const account = vi.hoisted(() => ({
  value: undefined as undefined | { pubkey: string; signer?: unknown },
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

const ME = getPublicKey(generateSecretKey());
account.value = { pubkey: ME };
const RELAY_KEY = generateSecretKey();
const now = Math.floor(Date.now() / 1000);

const relays: MockRelay[] = [];
afterEach(async () => {
  pool.close();
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

let counter = 0;
const sign = (kind: number, tags: string[][], ago = 100) =>
  finalizeEvent(
    { kind, tags, content: "", created_at: now - ago },
    RELAY_KEY,
  ) as NostrEvent;

/** `paged` matches on kind, so each relay holds exactly one group. */
async function resolve(build: (group: string) => NostrEvent[]) {
  const group = `flags-${Date.now()}-${counter++}`;
  const relay = await startMockRelay({ kind: "paged", events: build(group) });
  relays.push(relay);
  const adapter = new Nip29Adapter();
  const conversation = await adapter.resolveConversation({
    type: "group",
    value: group,
    relays: [relay.url],
  });
  return { adapter, conversation, relay };
}

describe("NIP-29 flags on the resolved conversation", () => {
  it("carries the flags and knows an outsider", async () => {
    const { conversation } = await resolve((g) => [
      sign(39000, [["d", g], ["name", "Pizza"], ["restricted"], ["closed"]]),
      sign(39002, [
        ["d", g],
        ["p", "bb".repeat(32)],
      ]),
    ]);
    expect(conversation.metadata?.groupFlags).toEqual({
      private: false,
      restricted: true,
      closed: true,
      hidden: false,
    });
    expect(conversation.metadata?.viewerIsMember).toBe(false);
  });

  it("knows a listed member", async () => {
    const { conversation } = await resolve((g) => [
      sign(39000, [["d", g], ["restricted"]]),
      sign(39002, [
        ["d", g],
        ["p", ME],
      ]),
    ]);
    expect(conversation.metadata?.viewerIsMember).toBe(true);
  });

  it("knows a member the relay added but does not list", async () => {
    const { conversation } = await resolve((g) => [
      sign(39000, [["d", g], ["restricted"]]),
      sign(9000, [
        ["h", g],
        ["p", ME],
      ]),
    ]);
    expect(conversation.metadata?.viewerIsMember).toBe(true);
  });

  it("knows a removed member a stale list still names", async () => {
    const { conversation } = await resolve((g) => [
      sign(39000, [["d", g], ["restricted"]]),
      sign(
        39002,
        [
          ["d", g],
          ["p", ME],
        ],
        500,
      ),
      sign(
        9000,
        [
          ["h", g],
          ["p", ME],
        ],
        400,
      ),
      sign(
        9001,
        [
          ["h", g],
          ["p", ME],
        ],
        300,
      ),
    ]);
    expect(conversation.metadata?.viewerIsMember).toBe(false);
  });

  it("leaves an unflagged group open", async () => {
    const { conversation } = await resolve((g) => [
      sign(39000, [
        ["d", g],
        ["name", "Open"],
      ]),
    ]);
    expect(conversation.metadata?.groupFlags).toEqual({
      private: false,
      restricted: false,
      closed: false,
      hidden: false,
    });
  });

  it("does not send a join request to a closed group", async () => {
    const { adapter, conversation, relay } = await resolve((g) => [
      sign(39000, [["d", g], ["closed"]]),
    ]);
    const join = adapter
      .getActions({ conversation, activePubkey: ME })
      .find((action) => action.name === "join");

    const result = await join!.handler({
      activePubkey: ME,
      activeSigner: undefined,
      conversation,
    });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/closed/);
    expect(relay.accepted()).toEqual([]);
  });
});
