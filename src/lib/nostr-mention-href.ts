import { nip19 } from "nostr-tools";
import type { AddressPointer, EventPointer } from "nostr-tools/nip19";

/**
 * What a `nostr:` link in markdown points at, decided before rendering so the
 * renderer never builds JSX inside a `try` (which cannot catch render errors
 * of the children it returns).
 */
export type NostrMentionHref =
  /** Not a NIP-19 identifier: render the href as a plain link */
  | { type: "link" }
  /** Looked like a NIP-19 identifier but failed to decode */
  | { type: "invalid"; error: unknown }
  | { type: "profile"; pubkey: string }
  | { type: "event"; pointer: EventPointer }
  | { type: "address"; pointer: AddressPointer }
  /** Decoded to a type we do not render: show the bare identifier */
  | { type: "unknown"; identifier: string };

export function parseNostrMentionHref(href: string): NostrMentionHref {
  // Remove nostr: prefix and any trailing characters
  const identifier = href.replace(/^nostr:/, "").trim();

  if (!identifier.match(/^(npub|nprofile|note|nevent|naddr)/)) {
    return { type: "link" };
  }

  let parsed: nip19.DecodedResult;
  try {
    parsed = nip19.decode(identifier);
  } catch (error) {
    return { type: "invalid", error };
  }

  switch (parsed.type) {
    case "npub":
      return { type: "profile", pubkey: parsed.data };
    case "nprofile":
      return { type: "profile", pubkey: parsed.data.pubkey };
    case "note":
      // note is just an event ID, wrap in EventPointer
      return { type: "event", pointer: { id: parsed.data } };
    case "nevent":
      return { type: "event", pointer: parsed.data };
    case "naddr":
      return { type: "address", pointer: parsed.data };
    default:
      return { type: "unknown", identifier };
  }
}
