/**
 * The zap request a receipt vouches for, checked against the receipt (NIP-57).
 *
 * A kind 9735 carries the sender's kind 9734 as JSON in its `description`
 * tag. That JSON is the only part of a receipt the SENDER signed: the comment
 * is its `content`, and the sender is its `pubkey`. Everything else on the
 * receipt — including the optional `P` tag naming a sender — was written by
 * whoever signed the receipt.
 *
 * So the sender and comment are read from the request, never from the
 * receipt's own tags, and only when:
 *
 *  - the request is a well-formed kind 9734 whose signature verifies
 *    (applesauce's `getZapRequest`, which caches its result on the receipt —
 *    no second verifier here), and
 *  - it names the same recipient the receipt does. A request is public once
 *    its receipt is, so without this a genuine request for one recipient can
 *    be replayed inside a receipt for another.
 *
 * What this does NOT establish is that any money moved. That needs the
 * receipt to be signed by the recipient's LNURL provider (`nostrPubkey`),
 * which is a lookup this module does not do.
 */

import { getTagValue } from "applesauce-core/helpers";
import { getZapRequest } from "applesauce-common/helpers/zap";
import type { NostrEvent } from "nostr-tools";

export function getVerifiedZapRequest(
  receipt: NostrEvent,
): NostrEvent | undefined {
  const request = getZapRequest(receipt);
  if (!request) return undefined;

  const recipient = getTagValue(receipt, "p");
  if (!recipient || getTagValue(request, "p") !== recipient) return undefined;

  return request;
}

/** Who sent the zap, per the request they signed. */
export function getVerifiedZapSender(receipt: NostrEvent): string | undefined {
  return getVerifiedZapRequest(receipt)?.pubkey;
}

/** The sender's comment, per the request they signed; empty if none. */
export function getVerifiedZapComment(receipt: NostrEvent): string {
  return getVerifiedZapRequest(receipt)?.content ?? "";
}
