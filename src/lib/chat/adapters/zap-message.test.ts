/**
 * Zap messages in NIP-10 and NIP-22 threads took their comment from a bare
 * `JSON.parse` of the receipt's `description`, and their author from a tag the
 * receipt's signer controls — so a receipt could show any text under any name.
 */
import { describe, it, expect } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  type NostrEvent,
} from "nostr-tools/pure";
import { Nip10Adapter } from "./nip-10-adapter";
import { Nip22Adapter } from "./nip-22-adapter";
import type { Message } from "@/types/chat";

type ZapToMessage = (receipt: NostrEvent, conversationId: string) => Message;

const adapters: [string, ZapToMessage][] = [
  [
    "nip-10",
    (r, c) =>
      (
        new Nip10Adapter() as unknown as { zapToMessage: ZapToMessage }
      ).zapToMessage(r, c),
  ],
  [
    "nip-22",
    (r, c) =>
      (
        new Nip22Adapter() as unknown as { zapToMessage: ZapToMessage }
      ).zapToMessage(r, c),
  ],
];

const provider = generateSecretKey();
const sender = generateSecretKey();
const recipient = getPublicKey(generateSecretKey());
const victim = getPublicKey(generateSecretKey());

function zapRequest(content: string): NostrEvent {
  return finalizeEvent(
    {
      kind: 9734,
      created_at: 1_700_000_000,
      content,
      tags: [
        ["p", recipient],
        ["relays", "wss://relay.example.com"],
      ],
    },
    sender,
  );
}

function receipt(description: string, extraTags: string[][] = []): NostrEvent {
  return JSON.parse(
    JSON.stringify(
      finalizeEvent(
        {
          kind: 9735,
          created_at: 1_700_000_100,
          content: "",
          tags: [["p", recipient], ["description", description], ...extraTags],
        },
        provider,
      ),
    ),
  );
}

describe.each(adapters)("%s zap message", (_name, zapToMessage) => {
  it("shows a signed comment under the sender who signed it", () => {
    const message = zapToMessage(
      receipt(JSON.stringify(zapRequest("nice thread"))),
      "c",
    );

    expect(message.content).toBe("nice thread");
    expect(message.author).toBe(getPublicKey(sender));
  });

  it("shows no comment from a request re-attributed to someone else", () => {
    const forged = { ...zapRequest("I endorse this scam"), pubkey: victim };
    const r = receipt(JSON.stringify(forged), [["P", victim]]);

    const message = zapToMessage(r, "c");

    expect(message.content).toBe("");
    expect(message.author).not.toBe(victim);
    // Attributed to whoever actually signed the receipt.
    expect(message.author).toBe(r.pubkey);
  });

  it("does not let the receipt's P tag choose the author", () => {
    const message = zapToMessage(
      receipt(JSON.stringify(zapRequest("gm")), [["P", victim]]),
      "c",
    );

    expect(message.author).toBe(getPublicKey(sender));
  });
});
