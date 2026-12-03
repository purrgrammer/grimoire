/**
 * Whether an event is what it claims to be: well-formed, hashing to its `id`,
 * and signed by its `pubkey` (NIP-01).
 *
 * The singleton `EventStore` already refuses events that fail `verifyEvent`,
 * so anything read back OUT of the store is verified. This is for the code
 * that holds a relay's copy directly — the REQ timeline subscribes per relay
 * and keeps its own list — where "the store returned null" is not enough: it
 * also returns null for expired and deleted events, and it cannot say WHY.
 *
 * Paid once per event object. The verdict is cached on the event, and the
 * Schnorr check itself is the one nostr-tools memoizes on the same object, so
 * an event the store already verified costs a structural check here and
 * nothing else.
 */

import { getOrComputeCachedValue } from "applesauce-core/helpers";
import {
  getEventHash,
  validateEvent,
  verifyEvent,
  type NostrEvent,
} from "nostr-tools/pure";

/**
 * - `malformed`: a field is missing or ill-typed, so the id cannot even be
 *   recomputed
 * - `id`: the content does not hash to the claimed id — the event was altered,
 *   or the id belongs to a different event
 * - `signature`: the id is right but `pubkey` did not sign it
 */
export type EventInvalidReason = "malformed" | "id" | "signature";

export type EventValidity =
  { valid: true } | { valid: false; reason: EventInvalidReason };

const VALID: EventValidity = { valid: true };
const EventValiditySymbol = Symbol("eventValidity");

const HEX_64 = /^[a-f0-9]{64}$/;
const HEX_128 = /^[a-f0-9]{128}$/;

function computeValidity(event: NostrEvent): EventValidity {
  // `validateEvent` covers the fields that are hashed; `id` and `sig` are not
  // among them, and a non-string there would otherwise surface as a throw
  // inside the verifier rather than as a verdict.
  if (
    !validateEvent(event) ||
    typeof event.id !== "string" ||
    typeof event.sig !== "string" ||
    !HEX_64.test(event.id) ||
    !HEX_128.test(event.sig)
  ) {
    return { valid: false, reason: "malformed" };
  }

  if (verifyEvent(event)) return VALID;

  // Only now, on the failure path, work out which half failed.
  let hash: string;
  try {
    hash = getEventHash(event);
  } catch {
    return { valid: false, reason: "malformed" };
  }
  return { valid: false, reason: hash === event.id ? "signature" : "id" };
}

/** The verdict for `event`, computed once and cached on the event object. */
export function getEventValidity(event: NostrEvent): EventValidity {
  return getOrComputeCachedValue(event, EventValiditySymbol, () =>
    computeValidity(event),
  );
}

export function isEventValid(event: NostrEvent): boolean {
  return getEventValidity(event).valid;
}

/** One-line, human-readable form of a failed verdict. */
export function describeInvalidReason(reason: EventInvalidReason): string {
  switch (reason) {
    case "malformed":
      return "malformed event";
    case "id":
      return "id does not match content";
    case "signature":
      return "bad signature";
  }
}
