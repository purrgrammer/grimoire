/**
 * The supporter badge is granted from kind 9735 receipts fetched by a loader
 * that is not given the shared EventStore — so nothing verified them, and the
 * sender was read from a tag the receipt's signer controls.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  type NostrEvent,
} from "nostr-tools/pure";
import supportersService from "./supporters";
import db from "./db";
import { GRIMOIRE_DONATE_PUBKEY } from "@/lib/grimoire-members";

// BOLT11 spec example invoice (2500u); only its amount is read here.
const BOLT11 =
  "lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh";

const provider = generateSecretKey();
const sender = generateSecretKey();
const senderPubkey = getPublicKey(sender);
const victim = getPublicKey(generateSecretKey());

function zapRequest(key: Uint8Array, to = GRIMOIRE_DONATE_PUBKEY): NostrEvent {
  return finalizeEvent(
    {
      kind: 9734,
      created_at: 1_700_000_000,
      content: "thanks",
      tags: [
        ["p", to],
        ["relays", "wss://relay.example.com"],
      ],
    },
    key,
  );
}

/** As a relay delivers it: parsed JSON, no "verified" memo on the object. */
function receipt(request: NostrEvent, extraTags: string[][] = []): NostrEvent {
  return JSON.parse(
    JSON.stringify(
      finalizeEvent(
        {
          kind: 9735,
          created_at: 1_700_000_100,
          content: "",
          tags: [
            ["p", GRIMOIRE_DONATE_PUBKEY],
            ["bolt11", BOLT11],
            ["description", JSON.stringify(request)],
            ...extraTags,
          ],
        },
        provider,
      ),
    ),
  );
}

beforeEach(async () => {
  await db.grimoireZaps.clear();
});

describe("supporters zap receipt processing", () => {
  it("records a genuine receipt under the request's signer", async () => {
    await supportersService.processZapReceipt(receipt(zapRequest(sender)));

    expect(await supportersService.isSupporter(senderPubkey)).toBe(true);
  });

  it("ignores a receipt whose signature does not verify", async () => {
    const forged = { ...receipt(zapRequest(sender)), sig: "0".repeat(128) };

    await supportersService.processZapReceipt(forged);

    expect(await db.grimoireZaps.count()).toBe(0);
  });

  it("ignores a receipt altered after signing", async () => {
    const genuine = receipt(zapRequest(sender));
    const altered = {
      ...genuine,
      tags: [...genuine.tags, ["P", victim]],
    };

    await supportersService.processZapReceipt(altered);

    expect(await db.grimoireZaps.count()).toBe(0);
  });

  it("does not make a supporter of whoever the P tag names", async () => {
    await supportersService.processZapReceipt(
      receipt(zapRequest(sender), [["P", victim]]),
    );

    expect(await supportersService.isSupporter(victim)).toBe(false);
    // Since applesauce v7, `isValidZap` rejects a receipt whose `P` tag
    // contradicts the zap request's signer (NIP-57: `P` is the sender), so
    // the inconsistent receipt credits nobody rather than the real signer.
    expect(await db.grimoireZaps.count()).toBe(0);
  });

  it("credits the request's signer when the P tag agrees", async () => {
    await supportersService.processZapReceipt(
      receipt(zapRequest(sender), [["P", senderPubkey]]),
    );

    expect(await supportersService.isSupporter(senderPubkey)).toBe(true);
  });

  it("ignores a request made out to someone else", async () => {
    const other = getPublicKey(generateSecretKey());

    await supportersService.processZapReceipt(
      receipt(zapRequest(sender, other)),
    );

    expect(await db.grimoireZaps.count()).toBe(0);
  });
});
