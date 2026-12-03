import type { NostrEvent } from "@/types/nostr";
import type { AddressPointer } from "nostr-tools/nip19";
import { getOrComputeCachedValue } from "applesauce-core/helpers";
import { parseReplaceableAddress } from "applesauce-core/helpers/pointers";

/**
 * Attestr attestations (kind 31871).
 *
 * Not a NIP. The spec is the author's own draft, mirrored at
 * https://github.com/dadofsambonzuki/attestr/blob/main/docs/attestation-nip.md
 * (canonical home: https://gitworkshop.dev/nathan@day.ag/attestr). An
 * attestation is an addressable event signed by an "attestor" that vouches
 * for, or retracts its vouching for, another event (the "assertion"):
 *
 * - `d`         required  identifier of the attestation
 * - `e` | `a`   required  the assertion; exactly one of the two
 * - `s`         required  `verifying` | `valid` | `invalid` | `revoked`
 * - `valid_from`, `valid_to`, `expiration`  optional unix seconds
 * - `request`   optional  the kind-31872 request this answers
 * - `content`   optional human-readable notes
 *
 * Every value here is an untrusted tag. The parser never throws, keeps the
 * first usable value of each tag, and returns `undefined` for anything it
 * cannot read rather than guessing — a status outside the four the spec
 * allows is kept verbatim as `other` so the UI can show what the author
 * wrote without colouring it. Nothing it returns is markup.
 */

export const ATTESTATION_KIND = 31871;
export const ATTESTATION_REQUEST_KIND = 31872;

export const ATTESTATION_STATUSES = [
  "verifying",
  "valid",
  "invalid",
  "revoked",
] as const;

export type AttestationStatusValue = (typeof ATTESTATION_STATUSES)[number];

export type AttestationStatus =
  { type: AttestationStatusValue } | { type: "other"; value: string };

export type AttestationTarget =
  { type: "event"; id: string } | { type: "address"; pointer: AddressPointer };

export interface Attestation {
  identifier: string;
  status?: AttestationStatus;
  /** The assertion this attestation is about, when the tag is well formed. */
  target?: AttestationTarget;
  /** True when both `e` and `a` are present; the spec allows exactly one. */
  ambiguousTarget: boolean;
  validFrom?: number;
  validTo?: number;
  expiration?: number;
  /** The `request` tag as an address when it parses as one. */
  request?: AddressPointer;
  /** The `request` tag as written, when present but not an address. */
  requestRaw?: string;
}

/** Longest single-value tag we keep; a status word is not a novel. */
const MAX_TEXT = 500;

const HEX_64 = /^[0-9a-f]{64}$/;

function firstText(event: NostrEvent, name: string): string | undefined {
  for (const tag of event.tags) {
    if (tag[0] !== name || typeof tag[1] !== "string") continue;
    const value = tag[1].trim();
    if (value) return value.slice(0, MAX_TEXT);
  }
  return undefined;
}

/**
 * A unix timestamp in seconds, or `undefined`. Only non-negative integers
 * written in decimal count: `0` is a real (if odd) instant and is kept, where
 * a truthiness check would drop it; `NaN`, `1e9`, `12abc` and `-5` are not.
 */
export function parseUnixSeconds(
  value: string | undefined,
): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,12}$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}

function parseStatus(value: string | undefined): AttestationStatus | undefined {
  if (!value) return undefined;
  const lower = value.toLowerCase();
  if ((ATTESTATION_STATUSES as readonly string[]).includes(lower)) {
    return { type: lower as AttestationStatusValue };
  }
  return { type: "other", value };
}

export function isAttestationStatusValue(
  value: string,
): value is AttestationStatusValue {
  return (ATTESTATION_STATUSES as readonly string[]).includes(value);
}

const AttestationSymbol = Symbol.for("grimoire-attestation");

export function parseAttestation(event: NostrEvent): Attestation {
  return getOrComputeCachedValue(event, AttestationSymbol, () => {
    const eTag = firstText(event, "e");
    const aTag = firstText(event, "a");
    const eventId = eTag && HEX_64.test(eTag) ? eTag : undefined;
    const address = aTag ? parseReplaceableAddress(aTag) : null;

    let target: AttestationTarget | undefined;
    if (eventId) target = { type: "event", id: eventId };
    else if (address) target = { type: "address", pointer: address };

    const requestTag = firstText(event, "request");
    const request = requestTag ? parseReplaceableAddress(requestTag) : null;

    return {
      identifier: firstText(event, "d") ?? "",
      status: parseStatus(firstText(event, "s")),
      target,
      ambiguousTarget: Boolean(eTag && aTag),
      validFrom: parseUnixSeconds(firstText(event, "valid_from")),
      validTo: parseUnixSeconds(firstText(event, "valid_to")),
      expiration: parseUnixSeconds(firstText(event, "expiration")),
      request: request ?? undefined,
      requestRaw: requestTag && !request ? requestTag : undefined,
    };
  });
}

export const ATTESTATION_STATUS_LABELS: Record<AttestationStatusValue, string> =
  {
    verifying: "Verifying",
    valid: "Valid",
    invalid: "Invalid",
    revoked: "Revoked",
  };

/** The word shown for a status: the spec's label, or what the author wrote. */
export function attestationStatusLabel(status: AttestationStatus): string {
  return status.type === "other"
    ? status.value
    : ATTESTATION_STATUS_LABELS[status.type];
}

/**
 * Theme tokens for a status. Only the four spec values get a colour; an
 * unknown status is rendered muted so a relay cannot paint a row green by
 * inventing one.
 */
export function attestationStatusClasses(status: AttestationStatus): {
  text: string;
  border: string;
} {
  switch (status.type) {
    case "valid":
      return { text: "text-success", border: "border-success/60" };
    case "verifying":
      return { text: "text-warning", border: "border-warning/60" };
    case "invalid":
      return { text: "text-destructive", border: "border-destructive/60" };
    case "revoked":
    case "other":
      return { text: "text-muted-foreground", border: "border-muted" };
  }
}
