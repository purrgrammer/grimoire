/**
 * NIP-29 moderation authoring (#305), against the mock group relay over a real
 * socket. Throwaway keys, localhost only.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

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

import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import { PrivateKeySigner } from "applesauce-signers";

import { Nip29Adapter } from "./nip-29-adapter";
import pool from "@/services/relay-pool";
import eventStore from "@/services/event-store";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import type { Conversation } from "@/types/chat";
import type { NostrEvent } from "@/types/nostr";

const MY_KEY = generateSecretKey();
const ME = getPublicKey(MY_KEY);
account.value = { pubkey: ME, signer: new PrivateKeySigner(MY_KEY) };
const RELAY_KEY = generateSecretKey();
const THEIR_KEY = generateSecretKey();
const THEM = getPublicKey(THEIR_KEY);
const now = Math.floor(Date.now() / 1000);

const relays: MockRelay[] = [];
const adapters: Nip29Adapter[] = [];
afterEach(async () => {
  for (const adapter of adapters.splice(0)) adapter.cleanupAll();
  pool.close();
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

let counter = 0;
const freshGroup = () => `mod-${Date.now()}-${counter++}`;

const sign = (
  key: Uint8Array,
  kind: number,
  tags: string[][],
  secondsAgo = 0,
) =>
  finalizeEvent(
    { kind, tags, content: "", created_at: now - secondsAgo },
    key,
  ) as NostrEvent;

async function setup(events: NostrEvent[], refuse?: string) {
  const relay = await startMockRelay({
    kind: "nip29",
    events,
    minPrevious: 3,
    react: refuse ? () => ({ refuse }) : undefined,
  });
  relays.push(relay);
  const adapter = new Nip29Adapter();
  adapters.push(adapter);
  return { relay, adapter };
}

function pane(relay: MockRelay, groupId: string): Conversation {
  return {
    id: `nip-29:${relay.url}'${groupId}`,
    type: "group",
    protocol: "nip-29",
    title: groupId,
    participants: [],
    metadata: { groupId, relayUrl: relay.url },
    unreadCount: 0,
  } as Conversation;
}

/**
 * Resolves once the relay has finished its stored batch.
 *
 * Not on the first emission: messages stream before EOSE (#277), and the
 * `#h` timeline is not relay-scoped, so a pane can emit from what ANOTHER
 * relay already put in the store before its own relay has sent anything. A
 * send made then has seen nothing from this relay and references nothing.
 */
function loaded(adapter: Nip29Adapter, conversation: Conversation) {
  return new Promise<void>((resolve) => {
    adapter
      .loadMessages(conversation, {
        onStatus: (state) => {
          if (state.status !== "loading") resolve();
        },
      })
      .subscribe();
  });
}

async function open(adapter: Nip29Adapter, conversation: Conversation) {
  await loaded(adapter, conversation);
}

const tagsOf = (event: NostrEvent, name: string) =>
  event.tags.filter((t) => t[0] === name);

describe("NIP-29 moderation authoring", () => {
  it("publishes put-user, remove-user and delete-event with their arguments", async () => {
    const group = freshGroup();
    const history = [30, 20, 10].map((s) =>
      sign(THEIR_KEY, 9, [["h", group]], s),
    );
    const { relay, adapter } = await setup(history);
    const conversation = pane(relay, group);
    await open(adapter, conversation);

    await adapter.putMember(conversation, THEM, ["moderator"]);
    await adapter.removeMember(conversation, THEM);
    await adapter.removeMessage(conversation, history[0].id);

    const [put, remove, del] = relay.accepted();
    expect(put.kind).toBe(9000);
    expect(tagsOf(put, "p")).toEqual([["p", THEM, "moderator"]]);
    expect(remove.kind).toBe(9001);
    expect(tagsOf(remove, "p")).toEqual([["p", THEM]]);
    expect(del.kind).toBe(9005);
    expect(tagsOf(del, "e")).toEqual([["e", history[0].id]]);
    for (const event of [put, remove, del]) {
      expect(tagsOf(event, "h")).toEqual([["h", group]]);
      // The relay enforces three references; all three were accepted.
      expect(tagsOf(event, "previous")[0]).toHaveLength(4);
    }
  });

  it("drops a deleted message from the local timeline", async () => {
    const group = freshGroup();
    const history = [30, 20, 10].map((s) =>
      sign(THEIR_KEY, 9, [["h", group]], s),
    );
    const { relay, adapter } = await setup(history);
    const conversation = pane(relay, group);
    await open(adapter, conversation);
    expect(eventStore.getEvent(history[1].id)).toBeDefined();

    await adapter.removeMessage(conversation, history[1].id);

    expect(eventStore.getEvent(history[1].id)).toBeUndefined();
  });

  it("keeps a message the relay refused to delete", async () => {
    const group = freshGroup();
    const history = [30, 20, 10].map((s) =>
      sign(THEIR_KEY, 9, [["h", group]], s),
    );
    const { relay, adapter } = await setup(
      history,
      "blocked: insufficient permissions",
    );
    const conversation = pane(relay, group);
    await open(adapter, conversation);

    await expect(
      adapter.removeMessage(conversation, history[1].id),
    ).rejects.toThrow(/insufficient permissions/);
    expect(eventStore.getEvent(history[1].id)).toBeDefined();
  });

  it("edits metadata on top of the relay's current kind 39000", async () => {
    const group = freshGroup();
    const metadata = sign(
      RELAY_KEY,
      39000,
      [
        ["d", group],
        ["name", "Pizza Lovers"],
        ["about", "we love pizza"],
        ["private"],
        ["closed"],
        ["parent", "food"],
        ["child", "calzone"],
      ],
      100,
    );
    const { relay, adapter } = await setup([metadata]);
    const conversation = pane(relay, group);

    await adapter.editGroupMetadata(conversation, { name: "Pizza!" });

    const [edit] = relay.accepted();
    expect(edit.kind).toBe(9002);
    expect(edit.tags).toEqual([
      ["h", group],
      ["name", "Pizza!"],
      ["about", "we love pizza"],
      ["private"],
      ["closed"],
      ["parent", "food"],
      ["child", "calzone"],
    ]);
  });

  it("refuses to edit a group whose metadata the relay does not return", async () => {
    const group = freshGroup();
    const { relay, adapter } = await setup([]);

    await expect(
      adapter.editGroupMetadata(pane(relay, group), { name: "x" }),
    ).rejects.toThrow(/cannot be edited safely/);
    expect(relay.accepted()).toEqual([]);
  });
});
