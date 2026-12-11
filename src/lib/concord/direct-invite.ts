/**
 * Direct Invites — CORD-05 §6, RECEIVE HALF ONLY.
 *
 * When the invitee is a known npub the link machinery drops away: the §1 bundle
 * giftwraps straight to them as a STANDARD NIP-59 giftwrap — ephemeral wrap
 * author, the recipient in the `p` tag, a kind-13 seal signed by the inviter's
 * real key — not the reversed stream wrap of CORD-01.
 *
 *   wrap(1059, ephemeral author, ["p", recipient], ["k", "3313"])
 *     └ seal(13, signed by the inviter)
 *         └ rumor(3313, content = the CommunityInvite bundle as JSON)
 *
 * The outer `k` tag is what makes invites INDEXED — `{"kinds":[1059],
 * "#p":[me], "#k":["3313"]}` finds exactly the invites, instead of decrypting
 * everything ever p-tagged at this key. It is a hint and never authority: an
 * invite is whatever unwraps to a kind-3313 rumor, so an untagged one is
 * honored all the same and a wrap whose tag lies wastes only its own
 * indexability.
 *
 * Ported from armada `efcef385` (`src/concord-v2/lib/directInvite.ts`), sending
 * left out — grimoire never invites.
 */

import {
  readDirectInviteRumor,
  unlockDirectInvite,
} from "@applesauce/concord/helpers";
import {
  getGiftWrapSeal,
  internalGiftWrapEvents,
} from "applesauce-common/helpers/gift-wrap";
import type { NostrEvent } from "nostr-tools/pure";

import { KIND_DIRECT_INVITE, KIND_WRAP } from "@/lib/concord/kinds";
import { validateBundle, type InviteBundle } from "@/lib/concord/invite";

/** The standard NIP-59 seal kind — a classic giftwrap, not a CORD-01 seal. */
export const KIND_NIP59_SEAL = 13;

/** The signer surface receiving needs: NIP-44 decrypt, nothing more. */
export interface InviteDecryptor {
  nip44?: { decrypt(pubkey: string, ciphertext: string): Promise<string> };
}

/** The unsigned kind-3313 rumor: the bundle whole, claimed by the inviter. */
export interface DirectInviteRumor {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
  pubkey: string;
}

/** An unwrapped giftwrap: the inner rumor plus its seal-verified sender. */
export interface UnwrappedInvite {
  rumor: DirectInviteRumor;
  /** The seal's author — the proven inviter. */
  sender: string;
}

/**
 * Peel a giftwrap addressed to this key. Never throws: a foreign or malformed
 * wrap yields undefined, so a scan can skip it.
 *
 * The layers are peeled by `@applesauce/concord`'s `unlockDirectInvite`, with
 * the signer's own `nip44.decrypt` (NIP-07 and NIP-46 signers never expose a
 * raw secret key). That is the standard NIP-59 open CORD-05 §6 names, and it
 * is stricter than the hand-rolled one it replaced, which relied on the NIP-44
 * MAC alone: the kind-13 seal's signature is verified, the rumor's `id` must
 * hash from its contents (an Armada rumor with no `id` is recovered, a wrong
 * one refused), the rumor's author must equal the seal's — NIP-59's
 * anti-spoofing check, and the only thing that makes `sender` mean anything —
 * and each decrypted layer is held to the CORD-02 Appendix B plaintext cap.
 *
 * Only the rumor is taken from it. The bundle inside is validated by
 * {@link parseDirectInviteRumor}, exactly as a fetched one.
 */
export async function unwrapDirectInvite(
  giftWrap: NostrEvent,
  signer: InviteDecryptor,
): Promise<UnwrappedInvite | undefined> {
  const nip44 = signer.nip44;
  if (giftWrap.kind !== KIND_WRAP || !nip44) return undefined;
  // A throwaway copy, never the caller's object: applesauce caches each layer's
  // plaintext on the wrap it opened (and the wraps come from the shared
  // EventStore, which outlives the account), and the bundle inside carries a
  // `community_root`. The copy's caches die with it.
  const wrap: NostrEvent = { ...giftWrap };
  try {
    await unlockDirectInvite(wrap, {
      nip44: {
        // Receiving never encrypts; the signer surface here is decrypt-only.
        encrypt: () => Promise.reject(new Error("decrypt-only signer")),
        decrypt: (pubkey, ciphertext) => nip44.decrypt(pubkey, ciphertext),
      },
    });
    const rumor = readDirectInviteRumor(wrap);
    if (!rumor) return undefined;
    return {
      rumor: {
        kind: rumor.kind,
        content: rumor.content,
        tags: rumor.tags,
        created_at: rumor.created_at,
        pubkey: rumor.pubkey,
      },
      sender: rumor.pubkey,
    };
  } catch {
    return undefined;
  } finally {
    forgetOpenedLayers(wrap);
  }
}

/**
 * Evict what opening a wrap left in applesauce's module-level
 * `internalGiftWrapEvents`: an unbounded memory a logout cannot reach, holding
 * the seal and the rumor in cleartext (`dm-inbox.ts` `discardPlaintext` does
 * the same for direct messages). The rumor goes by id, since evicting the seal
 * does not reach it. Never throws.
 */
function forgetOpenedLayers(wrap: NostrEvent): void {
  try {
    const seal = getGiftWrapSeal(wrap);
    if (!seal) return;
    const rumorId = readDirectInviteRumor(wrap)?.id;
    if (rumorId) internalGiftWrapEvents.remove(rumorId);
    internalGiftWrapEvents.remove(seal);
  } catch {
    // Nothing opened, so nothing was kept.
  }
}

/**
 * Parse an unwrapped rumor as an invite bundle. The rumor's kind is the
 * authority (the outer `k` tag was only ever a hint), and the bundle validates
 * exactly as a fetched one — bounds, and the self-certifying owner.
 *
 * Expiry is NOT enforced here: a parked invite still renders past `expires_at`,
 * and only joining refuses.
 */
export function parseDirectInviteRumor(
  kind: number,
  content: string,
): InviteBundle | undefined {
  if (kind !== KIND_DIRECT_INVITE) return undefined;
  try {
    const bundle = JSON.parse(content) as InviteBundle;
    if (
      typeof bundle.community_id !== "string" ||
      typeof bundle.name !== "string"
    ) {
      return undefined;
    }
    return validateBundle(bundle);
  } catch {
    return undefined;
  }
}
