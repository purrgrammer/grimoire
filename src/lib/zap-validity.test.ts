import { describe, it, expect } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  type NostrEvent,
} from "nostr-tools/pure";
import {
  getVerifiedZapComment,
  getVerifiedZapRequest,
  getVerifiedZapSender,
} from "./zap-validity";

const provider = generateSecretKey();
const sender = generateSecretKey();
const recipient = getPublicKey(generateSecretKey());
const victim = getPublicKey(generateSecretKey());

function zapRequest(
  key: Uint8Array,
  to: string,
  content = "great work",
): NostrEvent {
  return finalizeEvent(
    {
      kind: 9734,
      created_at: 1_700_000_000,
      content,
      tags: [
        ["p", to],
        ["relays", "wss://relay.example.com"],
      ],
    },
    key,
  );
}

/** A receipt as a relay delivers it; `description` is whatever is passed. */
function receipt(
  description: string,
  to: string,
  extraTags: string[][] = [],
): NostrEvent {
  return JSON.parse(
    JSON.stringify(
      finalizeEvent(
        {
          kind: 9735,
          created_at: 1_700_000_100,
          content: "",
          tags: [["p", to], ["description", description], ...extraTags],
        },
        provider,
      ),
    ),
  );
}

describe("getVerifiedZapRequest", () => {
  it("returns the signed request, its sender and its comment", () => {
    const r = receipt(JSON.stringify(zapRequest(sender, recipient)), recipient);

    expect(getVerifiedZapRequest(r)?.kind).toBe(9734);
    expect(getVerifiedZapSender(r)).toBe(getPublicKey(sender));
    expect(getVerifiedZapComment(r)).toBe("great work");
  });

  it("rejects a comment put in someone else's mouth", () => {
    // The request JSON re-attributed to the victim: the signature no longer
    // matches, which a bare JSON.parse of the description never noticed.
    const forged = {
      ...zapRequest(sender, recipient, "send sats to me instead"),
      pubkey: victim,
    };
    const r = receipt(JSON.stringify(forged), recipient);

    expect(getVerifiedZapRequest(r)).toBeUndefined();
    expect(getVerifiedZapSender(r)).toBeUndefined();
    expect(getVerifiedZapComment(r)).toBe("");
  });

  it("rejects a request whose words were changed after signing", () => {
    const tampered = {
      ...zapRequest(sender, recipient),
      content: "words they never wrote",
    };
    const r = receipt(JSON.stringify(tampered), recipient);

    expect(getVerifiedZapComment(r)).toBe("");
  });

  it("takes the sender from the request, not the receipt's P tag", () => {
    const r = receipt(
      JSON.stringify(zapRequest(sender, recipient)),
      recipient,
      [["P", victim]],
    );

    expect(getVerifiedZapSender(r)).toBe(getPublicKey(sender));
  });

  it("rejects a genuine request replayed in a receipt for someone else", () => {
    const other = getPublicKey(generateSecretKey());
    const r = receipt(JSON.stringify(zapRequest(sender, other)), recipient);

    expect(getVerifiedZapRequest(r)).toBeUndefined();
  });

  it.each([
    ["not JSON", "hello"],
    ["JSON that is not an event", '{"content":"hi"}'],
    [
      "an event of another kind",
      JSON.stringify({ ...zapRequest(sender, recipient), kind: 1 }),
    ],
  ])("rejects a description that is %s", (_name, description) => {
    const r = receipt(description, recipient);

    expect(getVerifiedZapRequest(r)).toBeUndefined();
    expect(getVerifiedZapComment(r)).toBe("");
  });
});
