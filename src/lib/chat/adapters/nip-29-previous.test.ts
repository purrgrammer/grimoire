/**
 * NIP-29 timeline references (#307), against a relay that checks them.
 *
 * The mock's `nip29` behaviour refuses an EVENT the way relay29 and pyramid
 * do: any `previous` value that does not prefix one of the last 50 ids it holds
 * for the group. With `minPrevious` it also models the relay the NIP
 * recommends — one that wants at least three — which is the relay that
 * rejected every message this client sent before it emitted the tag.
 *
 * Every key here is generated per run and every write goes to localhost.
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
import { addSeenRelay } from "applesauce-core/helpers/relays";
import { normalizeURL } from "applesauce-core/helpers";

import { Nip29Adapter } from "./nip-29-adapter";
import pool from "@/services/relay-pool";
import eventStore from "@/services/event-store";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import type { Conversation } from "@/types/chat";
import type { NostrEvent } from "@/types/nostr";

const MY_KEY = generateSecretKey();
const ME = getPublicKey(MY_KEY);
account.value = { pubkey: ME, signer: new PrivateKeySigner(MY_KEY) };

const THEIR_KEY = generateSecretKey();
const now = Math.floor(Date.now() / 1000);

const relays: MockRelay[] = [];
const adapters: Nip29Adapter[] = [];
afterEach(async () => {
  for (const adapter of adapters.splice(0)) adapter.cleanupAll();
  pool.close();
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

let counter = 0;
/** Unique per test: the EventStore singleton has no reset. */
function freshGroup(): string {
  return `previous-${Date.now()}-${counter++}`;
}

function message(
  groupId: string,
  secondsAgo: number,
  key = THEIR_KEY,
  kind = 9,
): NostrEvent {
  return finalizeEvent(
    {
      kind,
      created_at: now - secondsAgo,
      content: `m${secondsAgo}`,
      tags: [["h", groupId]],
    },
    key,
  ) as NostrEvent;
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

async function start(
  events: NostrEvent[],
  minPrevious?: number,
): Promise<MockRelay> {
  const relay = await startMockRelay({ kind: "nip29", events, minPrevious });
  relays.push(relay);
  return relay;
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

async function open(conversation: Conversation): Promise<Nip29Adapter> {
  const adapter = new Nip29Adapter();
  adapters.push(adapter);
  await loaded(adapter, conversation);
  return adapter;
}

const previousOf = (event: NostrEvent) =>
  event.tags.filter((t) => t[0] === "previous");
const ref = (event: NostrEvent) => event.id.slice(0, 8);

describe("NIP-29 timeline references", () => {
  it("references the newest events seen on the relay, in one tag", async () => {
    const group = freshGroup();
    const history = [50, 40, 30, 20, 10].map((s) => message(group, s));
    // A relay enforcing the recommended minimum: without the tag this send is
    // refused, which is the failure #307 reports.
    const relay = await start(history, 3);
    const conversation = pane(relay, group);
    const adapter = await open(conversation);

    await adapter.sendMessage(conversation, "hello");

    const [sent] = relay.accepted();
    expect(sent.content).toBe("hello");
    expect(previousOf(sent)).toEqual([
      ["previous", ref(history[4]), ref(history[3]), ref(history[2])],
    ]);
  });

  it("does not reference the sender's own events", async () => {
    const group = freshGroup();
    const theirs = [50, 40].map((s) => message(group, s));
    const mine = [30, 20, 10].map((s) => message(group, s, MY_KEY));
    const relay = await start([...theirs, ...mine], 3);
    const conversation = pane(relay, group);
    const adapter = await open(conversation);

    await adapter.sendMessage(conversation, "hello");

    expect(previousOf(relay.accepted()[0])).toEqual([
      ["previous", ref(theirs[1]), ref(theirs[0])],
    ]);
  });

  it("ignores a same-named group seen on another relay", async () => {
    // A group id is only unique within its relay. The other relay's messages
    // are newer and sit in the same EventStore timeline; referencing them here
    // would get the send refused.
    const group = freshGroup();
    const here = [50, 40, 30].map((s) => message(group, s));
    const elsewhere = [3, 2, 1].map((s) => message(group, s));
    const relay = await start(here);
    const other = await start(elsewhere);
    const conversation = pane(relay, group);
    await open(pane(other, group));
    const adapter = await open(conversation);

    await adapter.sendMessage(conversation, "hello");

    expect(other.accepted()).toEqual([]);
    expect(previousOf(relay.accepted()[0])).toEqual([
      ["previous", ref(here[2]), ref(here[1]), ref(here[0])],
    ]);
  });

  it("sends no tag when nothing has been seen from the relay", async () => {
    const group = freshGroup();
    const relay = await start([]);
    const conversation = pane(relay, group);
    const adapter = new Nip29Adapter();
    adapters.push(adapter);

    await adapter.sendMessage(conversation, "first");

    expect(previousOf(relay.accepted()[0])).toEqual([]);
  });

  it("asks the relay again when its window has moved past what was seen", async () => {
    // The relay keeps 50 events of every kind and the pane subscribes to four
    // kinds, so in a busy group the newest event held locally can already be
    // gone from the relay's window. Modelled with an event marked as seen on
    // the relay that the relay does not hold.
    const group = freshGroup();
    const history = [50, 40, 30].map((s) => message(group, s));
    const relay = await start(history, 3);
    const conversation = pane(relay, group);
    const adapter = await open(conversation);
    const gone = message(group, 5);
    addSeenRelay(gone, normalizeURL(relay.url));
    eventStore.add(gone);

    await adapter.sendMessage(conversation, "hello");

    expect(relay.accepted()).toHaveLength(1);
    expect(previousOf(relay.accepted()[0])).toEqual([
      ["previous", ref(history[2]), ref(history[1]), ref(history[0])],
    ]);
  });

  it("surfaces a refusal that is not about references", async () => {
    const relay = await startMockRelay({ kind: "auth-required" });
    relays.push(relay);
    const conversation = pane(relay, freshGroup());
    const adapter = new Nip29Adapter();
    adapters.push(adapter);

    await expect(adapter.sendMessage(conversation, "hello")).rejects.toThrow(
      /auth-required/,
    );
  }, 15_000);

  it("references the timeline from a reaction too", async () => {
    const group = freshGroup();
    const history = [50, 40, 30].map((s) => message(group, s));
    const relay = await start(history, 3);
    const conversation = pane(relay, group);
    const adapter = await open(conversation);

    await adapter.sendReaction(conversation, history[2].id, "+");

    const [sent] = relay.accepted();
    expect(sent.kind).toBe(7);
    expect(previousOf(sent)).toEqual([
      ["previous", ref(history[2]), ref(history[1]), ref(history[0])],
    ]);
  });
});
