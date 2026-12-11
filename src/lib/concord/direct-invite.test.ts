/**
 * Receiving a Direct Invite (CORD-05 §6): a standard NIP-59 giftwrap peeled
 * with the signer's own NIP-44 decrypt.
 */

import { describe, expect, it } from "vitest";
import { nip44 } from "nostr-tools";
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
} from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools/pure";

import { internalGiftWrapEvents } from "applesauce-common/helpers/gift-wrap";
import { unwrapDirectInvite } from "./direct-invite";
import { KIND_DIRECT_INVITE, KIND_WRAP } from "./kinds";

const recipientSk = generateSecretKey();
const recipientPk = getPublicKey(recipientSk);
const inviterSk = generateSecretKey();
const inviterPk = getPublicKey(inviterSk);

const signer = {
  nip44: {
    decrypt: async (pubkey: string, ciphertext: string) =>
      nip44.decrypt(ciphertext, nip44.getConversationKey(recipientSk, pubkey)),
  },
};

type RumorFields = {
  kind: number;
  pubkey: string;
  created_at: number;
  tags: string[][];
  content: string;
  id?: string;
};

function rumorOf(over: Partial<RumorFields> = {}): RumorFields {
  const base = {
    kind: KIND_DIRECT_INVITE,
    pubkey: inviterPk,
    created_at: 1_700_000_000,
    tags: [],
    content: JSON.stringify({ name: "c" }),
    ...over,
  };
  return { ...base, id: getEventHash(base) };
}

/** Seal and wrap `rumor` by hand, so each layer can be made wrong. */
function giftWrap(
  rumor: object,
  opts: { sealSk?: Uint8Array; tamperSeal?: boolean } = {},
): NostrEvent {
  const sealSk = opts.sealSk ?? inviterSk;
  let seal = finalizeEvent(
    {
      kind: 13,
      content: nip44.encrypt(
        JSON.stringify(rumor),
        nip44.getConversationKey(sealSk, recipientPk),
      ),
      tags: [],
      created_at: 1_700_000_000,
    },
    sealSk,
  );
  if (opts.tamperSeal) {
    seal = { ...seal, sig: "00".repeat(64) };
  }
  const ephemeral = generateSecretKey();
  return finalizeEvent(
    {
      kind: KIND_WRAP,
      content: nip44.encrypt(
        JSON.stringify(seal),
        nip44.getConversationKey(ephemeral, recipientPk),
      ),
      tags: [
        ["p", recipientPk],
        ["k", String(KIND_DIRECT_INVITE)],
      ],
      created_at: 1_700_000_000,
    },
    ephemeral,
  );
}

describe("unwrapDirectInvite", () => {
  it("returns the rumor and its seal-proven sender", async () => {
    const out = await unwrapDirectInvite(giftWrap(rumorOf()), signer);
    expect(out?.sender).toBe(inviterPk);
    expect(out?.rumor.kind).toBe(KIND_DIRECT_INVITE);
    expect(out?.rumor.content).toBe(JSON.stringify({ name: "c" }));
  });

  it("recovers an Armada rumor sealed without an id", async () => {
    const { id: _id, ...idless } = rumorOf();
    const out = await unwrapDirectInvite(giftWrap(idless), signer);
    expect(out?.sender).toBe(inviterPk);
  });

  it("refuses a seal whose signature does not verify (NIP-59, CORD-05 §6)", async () => {
    // The NIP-44 MAC alone authenticated this before; a standard NIP-59 open
    // also checks the seal is a signed event.
    const wrap = giftWrap(rumorOf(), { tamperSeal: true });
    expect(await unwrapDirectInvite(wrap, signer)).toBeUndefined();
  });

  it("refuses a rumor whose id does not hash from its contents", async () => {
    const wrap = giftWrap({ ...rumorOf(), id: "ab".repeat(32) });
    expect(await unwrapDirectInvite(wrap, signer)).toBeUndefined();
  });

  it("refuses a rumor claiming an author other than the seal's", async () => {
    const other = getPublicKey(generateSecretKey());
    const wrap = giftWrap(rumorOf({ pubkey: other }));
    expect(await unwrapDirectInvite(wrap, signer)).toBeUndefined();
  });

  it("yields nothing for a wrap addressed to someone else", async () => {
    const stranger = generateSecretKey();
    const wrap = giftWrap(rumorOf());
    const strangerSigner = {
      nip44: {
        decrypt: async (pubkey: string, ciphertext: string) =>
          nip44.decrypt(ciphertext, nip44.getConversationKey(stranger, pubkey)),
      },
    };
    expect(await unwrapDirectInvite(wrap, strangerSigner)).toBeUndefined();
  });

  it("yields nothing for a signer that cannot decrypt", async () => {
    expect(await unwrapDirectInvite(giftWrap(rumorOf()), {})).toBeUndefined();
  });
});

describe("what opening a Direct Invite leaves behind", () => {
  // The bundle carries a `community_root`. Opening must not leave its
  // plaintext on the caller's wrap (an EventStore object that outlives the
  // account) or in applesauce's module-level gift-wrap memory, which no
  // logout can reach.
  it("caches nothing on the caller's wrap", async () => {
    const wrap = giftWrap(rumorOf({ content: '{"community_root":"SECRET"}' }));
    const before = Object.getOwnPropertySymbols(wrap).length;
    expect(await unwrapDirectInvite(wrap, signer)).toBeDefined();
    expect(Object.getOwnPropertySymbols(wrap)).toHaveLength(before);
  });

  it("leaves neither the seal nor the rumor in the gift-wrap memory", async () => {
    const rumor = rumorOf({ content: '{"community_root":"SECRET"}' });
    expect(await unwrapDirectInvite(giftWrap(rumor), signer)).toBeDefined();
    expect(internalGiftWrapEvents.getEvent(rumor.id!)).toBeUndefined();
    expect(
      internalGiftWrapEvents
        .getByFilters({ kinds: [13], authors: [inviterPk] })
        .some((e) => e.content.length > 0),
    ).toBe(false);
  });

  it("keeps the Armada id-less rumor out of it too", async () => {
    const { id, ...idless } = rumorOf({ content: '{"community_root":"S2"}' });
    expect(await unwrapDirectInvite(giftWrap(idless), signer)).toBeDefined();
    expect(internalGiftWrapEvents.getEvent(id!)).toBeUndefined();
  });
});
