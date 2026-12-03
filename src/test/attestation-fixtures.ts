import type { NostrEvent } from "@/types/nostr";

/**
 * Kind-31871 fixtures. Unsigned and shaped like events: parsers and
 * renderers never verify, and nothing here is ever published. The keys are
 * placeholders, not anyone's.
 */
export const ATTESTOR = "a".repeat(64);
export const ASSERTER = "b".repeat(64);
export const ASSERTION_ID = "e".repeat(64);

let counter = 0;

export function attestation(
  tags: string[][],
  overrides: Partial<NostrEvent> = {},
): NostrEvent {
  counter += 1;
  return {
    id: counter.toString(16).padStart(64, "0"),
    kind: 31871,
    pubkey: ATTESTOR,
    created_at: 1_764_000_000,
    content: "",
    sig: "0".repeat(128),
    tags,
    ...overrides,
  } as NostrEvent;
}

/** A complete attestation, modelled on the spec's example. */
export const validAttestation = () =>
  attestation(
    [
      ["d", "safety-verification-2025"],
      ["a", `30023:${ASSERTER}:central-park-safety-assertion`],
      ["s", "valid"],
      ["valid_from", "1760227200"],
      ["valid_to", "1760486400"],
      ["expiration", "1792000000"],
      ["request", `31872:${ASSERTER}:inspection-request`],
    ],
    { content: "Safety inspection valid" },
  );

/** The spec's revocation example: same `d`, status flipped, no target. */
export const revokedAttestation = () =>
  attestation(
    [
      ["d", "safety-verification-2025"],
      ["s", "revoked"],
    ],
    { content: "Retracted due to new safety concerns" },
  );
