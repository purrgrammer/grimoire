/**
 * NIP-29 invite codes (#306): `naddr1…?invite=` through to the `code` tag of
 * the join request, against a mock relay. Throwaway keys, localhost only.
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

import { nip19 } from "nostr-tools";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import { PrivateKeySigner } from "applesauce-signers";
import { Nip29Adapter } from "./nip-29-adapter";
import pool from "@/services/relay-pool";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import type { NostrEvent } from "@/types/nostr";

const MY_KEY = generateSecretKey();
const ME = getPublicKey(MY_KEY);
account.value = { pubkey: ME, signer: new PrivateKeySigner(MY_KEY) };
const RELAY_KEY = generateSecretKey();
const RELAY_PUBKEY = getPublicKey(RELAY_KEY);
const now = Math.floor(Date.now() / 1000);

const relays: MockRelay[] = [];
afterEach(async () => {
  pool.close();
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

let counter = 0;

async function open(suffix: string, flags: string[][] = [["closed"]]) {
  const group = `invite-${Date.now()}-${counter++}`;
  const events: NostrEvent[] = [
    finalizeEvent(
      {
        kind: 39000,
        content: "",
        created_at: now - 100,
        tags: [["d", group], ["name", "Pizza"], ...flags],
      },
      RELAY_KEY,
    ) as NostrEvent,
  ];
  const relay = await startMockRelay({ kind: "paged", events });
  relays.push(relay);
  const naddr = nip19.naddrEncode({
    kind: 39000,
    pubkey: RELAY_PUBKEY,
    identifier: group,
    relays: [relay.url],
  });
  const adapter = new Nip29Adapter();
  const identifier = adapter.parseIdentifier(naddr + suffix);
  const conversation = await adapter.resolveConversation(identifier!);
  return { adapter, conversation, relay, identifier: identifier!, group };
}

const join = (
  adapter: Nip29Adapter,
  conversation: Awaited<ReturnType<typeof open>>["conversation"],
) =>
  adapter
    .getActions({ conversation, activePubkey: ME })
    .find((action) => action.name === "join")!
    .handler({ activePubkey: ME, activeSigner: undefined, conversation });

describe("NIP-29 invite codes", () => {
  it("reads the code off the naddr and still resolves the group", async () => {
    const { identifier, conversation, group } = await open("?invite=s3cret");
    expect(identifier.value).toBe(group);
    expect(identifier.invite).toBe("s3cret");
    expect(conversation.title).toBe("Pizza");
    expect(conversation.metadata?.inviteCode).toBe("s3cret");
  });

  it("ignores a suffix it does not understand", async () => {
    const { identifier, conversation } = await open("?ref=abc");
    expect(identifier.invite).toBeUndefined();
    expect(conversation.metadata?.inviteCode).toBeUndefined();
  });

  it("sends the code in the join request, which a closed group honours", async () => {
    const { adapter, conversation, relay, group } =
      await open("?invite=s3cret");

    const result = await join(adapter, conversation);

    expect(result.success).toBe(true);
    const [request] = relay.accepted();
    expect(request.kind).toBe(9021);
    expect(request.tags).toContainEqual(["h", group]);
    expect(request.tags).toContainEqual(["code", "s3cret"]);
  });

  it("still refuses to ask a closed group without a code", async () => {
    const { adapter, conversation, relay } = await open("");

    const result = await join(adapter, conversation);

    expect(result.success).toBe(false);
    expect(relay.accepted()).toEqual([]);
  });

  it("sends no code tag when there is no invite", async () => {
    const { adapter, conversation, relay } = await open("", []);

    await join(adapter, conversation);

    expect(relay.accepted()[0].tags.some((t) => t[0] === "code")).toBe(false);
  });
});
