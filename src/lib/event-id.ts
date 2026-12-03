import { nip19 } from "nostr-tools";
import { getSeenRelays, getTagValue } from "applesauce-core/helpers";
import type { NostrEvent } from "@/types/nostr";
import { isAddressableKind } from "./nostr-kinds";

/**
 * The shareable id of an event: an `naddr` for an addressable event, else an
 * `nevent` carrying kind and author, with the relays it was seen on as hints.
 * The same thing an event's "Copy ID" menu entry copies.
 */
export function encodeEventId(event: NostrEvent): string {
  const seen = getSeenRelays(event);
  const relays = seen ? Array.from(seen) : [];

  if (isAddressableKind(event.kind)) {
    return nip19.naddrEncode({
      kind: event.kind,
      pubkey: event.pubkey,
      identifier: getTagValue(event, "d") || "",
      relays,
    });
  }
  return nip19.neventEncode({
    id: event.id,
    author: event.pubkey,
    kind: event.kind,
    relays,
  });
}
