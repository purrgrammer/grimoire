import { describe, expect, it } from "vitest";
import {
  attestationStatusClasses,
  attestationStatusLabel,
  parseAttestation,
  parseUnixSeconds,
} from "./attestation-helpers";
import {
  ASSERTER,
  ASSERTION_ID,
  attestation,
  revokedAttestation,
  validAttestation,
} from "@/test/attestation-fixtures";

describe("parseAttestation", () => {
  it("reads every tag of the spec's example", () => {
    expect(parseAttestation(validAttestation())).toEqual({
      identifier: "safety-verification-2025",
      status: { type: "valid" },
      target: {
        type: "address",
        pointer: {
          kind: 30023,
          pubkey: ASSERTER,
          identifier: "central-park-safety-assertion",
        },
      },
      ambiguousTarget: false,
      validFrom: 1760227200,
      validTo: 1760486400,
      expiration: 1792000000,
      request: {
        kind: 31872,
        pubkey: ASSERTER,
        identifier: "inspection-request",
      },
      requestRaw: undefined,
    });
  });

  it("reads a revocation that names no target", () => {
    const a = parseAttestation(revokedAttestation());
    expect(a.status).toEqual({ type: "revoked" });
    expect(a.target).toBeUndefined();
    expect(a.ambiguousTarget).toBe(false);
  });

  it("takes an `e` tag as an event target", () => {
    const a = parseAttestation(attestation([["e", ASSERTION_ID]]));
    expect(a.target).toEqual({ type: "event", id: ASSERTION_ID });
  });

  it("prefers `e` over `a` and flags both being present", () => {
    const a = parseAttestation(
      attestation([
        ["a", `30023:${ASSERTER}:x`],
        ["e", ASSERTION_ID],
      ]),
    );
    expect(a.target).toEqual({ type: "event", id: ASSERTION_ID });
    expect(a.ambiguousTarget).toBe(true);
  });

  it("drops a malformed `e` or `a` instead of guessing", () => {
    expect(parseAttestation(attestation([["e", "not-an-id"]])).target).toBe(
      undefined,
    );
    expect(
      parseAttestation(attestation([["a", "30023:nothex:x"]])).target,
    ).toBe(undefined);
    expect(parseAttestation(attestation([["a", "garbage"]])).target).toBe(
      undefined,
    );
  });

  it("keeps an unknown status verbatim as `other` and has no status without `s`", () => {
    expect(
      parseAttestation(attestation([["s", "Pending Review"]])).status,
    ).toEqual({
      type: "other",
      value: "Pending Review",
    });
    expect(parseAttestation(attestation([["s", "VALID"]])).status).toEqual({
      type: "valid",
    });
    expect(parseAttestation(attestation([])).status).toBeUndefined();
    expect(parseAttestation(attestation([["s", "  "]])).status).toBeUndefined();
  });

  it("keeps a zero timestamp and drops non-numeric ones", () => {
    const a = parseAttestation(
      attestation([
        ["valid_from", "0"],
        ["valid_to", "soon"],
        ["expiration", "1e9"],
      ]),
    );
    expect(a.validFrom).toBe(0);
    expect(a.validTo).toBeUndefined();
    expect(a.expiration).toBeUndefined();
  });

  it("keeps a `request` that is not an address as text", () => {
    const a = parseAttestation(
      attestation([["request", "request-event-id-123"]]),
    );
    expect(a.request).toBeUndefined();
    expect(a.requestRaw).toBe("request-event-id-123");
  });

  it("never throws on tags with missing values", () => {
    const a = parseAttestation(
      attestation([["s"], ["e"], ["a"], ["valid_from"], ["d"], ["request"]]),
    );
    expect(a).toMatchObject({
      identifier: "",
      status: undefined,
      target: undefined,
      validFrom: undefined,
    });
  });
});

describe("parseUnixSeconds", () => {
  it("accepts decimal integers only", () => {
    expect(parseUnixSeconds("1760227200")).toBe(1760227200);
    expect(parseUnixSeconds("0")).toBe(0);
    expect(parseUnixSeconds(" 1 ")).toBeUndefined();
    expect(parseUnixSeconds("-5")).toBeUndefined();
    expect(parseUnixSeconds("12abc")).toBeUndefined();
    expect(parseUnixSeconds("1.5")).toBeUndefined();
    expect(parseUnixSeconds("9".repeat(13))).toBeUndefined();
    expect(parseUnixSeconds(undefined)).toBeUndefined();
  });
});

describe("status presentation", () => {
  it("labels the four spec values and echoes anything else", () => {
    expect(attestationStatusLabel({ type: "valid" })).toBe("Valid");
    expect(attestationStatusLabel({ type: "other", value: "weird" })).toBe(
      "weird",
    );
  });

  it("colours only the spec values with theme tokens", () => {
    expect(attestationStatusClasses({ type: "valid" }).text).toBe(
      "text-success",
    );
    expect(attestationStatusClasses({ type: "verifying" }).text).toBe(
      "text-warning",
    );
    expect(attestationStatusClasses({ type: "invalid" }).text).toBe(
      "text-destructive",
    );
    expect(attestationStatusClasses({ type: "revoked" }).text).toBe(
      "text-muted-foreground",
    );
    expect(
      attestationStatusClasses({ type: "other", value: "valid!" }).text,
    ).toBe("text-muted-foreground");
  });
});
