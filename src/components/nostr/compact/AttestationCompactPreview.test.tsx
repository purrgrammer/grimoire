// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { compactRenderers } from "./index";
import { AttestationCompactPreview } from "./AttestationCompactPreview";
import {
  ASSERTION_ID,
  attestation,
  revokedAttestation,
  validAttestation,
} from "@/test/attestation-fixtures";

vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" } }),
  useAddWindow: () => vi.fn(),
}));

afterEach(cleanup);

const LONG = "Very long attestation notes ".repeat(30).trim();

describe("AttestationCompactPreview", () => {
  it("is registered for kind 31871", () => {
    expect(compactRenderers[31871]).toBe(AttestationCompactPreview);
  });

  it("says status and notes", () => {
    const { container } = render(
      <AttestationCompactPreview event={validAttestation()} />,
    );
    expect(container.textContent).toBe("ValidSafety inspection valid");
  });

  it("names the target when there are no notes", () => {
    const { container } = render(
      <AttestationCompactPreview
        event={attestation([
          ["s", "verifying"],
          ["e", ASSERTION_ID],
        ])}
      />,
    );
    expect(container.textContent).toBe("VerifyingAttests an event");
  });

  it("drops links and nostr references from the notes", () => {
    const { container } = render(
      <AttestationCompactPreview
        event={attestation([["s", "valid"]], {
          content: `Checked with nostr:npub1${"q".repeat(58)} see https://example.com/x done`,
        })}
      />,
    );
    expect(container.textContent).toBe("ValidChecked with see done");
  });

  it("shows a revocation", () => {
    const { container } = render(
      <AttestationCompactPreview event={revokedAttestation()} />,
    );
    expect(container.textContent).toBe(
      "RevokedRetracted due to new safety concerns",
    );
  });

  it("colours only spec statuses", () => {
    const valid = render(
      <AttestationCompactPreview event={validAttestation()} />,
    );
    expect(valid.container.querySelector(".text-success")).not.toBeNull();
    cleanup();
    const other = render(
      <AttestationCompactPreview event={attestation([["s", "trusted"]])} />,
    );
    expect(other.container.querySelector(".text-success")).toBeNull();
    expect(other.container.textContent).toBe("trustedAttestation");
  });

  it("stays on one line: no wrapping, every part can shrink or truncate", () => {
    const { container } = render(
      <AttestationCompactPreview
        event={attestation([["s", LONG]], {
          content: "line one\n\nline two " + LONG,
        })}
      />,
    );
    const row = container.firstElementChild as HTMLElement;
    expect(row.className).toContain("whitespace-nowrap");
    expect(row.className).toContain("overflow-hidden");
    expect(row.className).not.toMatch(/flex-wrap|line-clamp-[2-9]/);
    for (const part of Array.from(row.children)) {
      expect(part.className).toContain("truncate");
      if (part.className.includes("shrink-0")) {
        expect(part.className).toMatch(/max-w-\[\d+%\]/);
      }
    }
    expect(row.querySelectorAll("br, p, div")).toHaveLength(0);
    expect(row.textContent).not.toContain("\n");
  });

  it("renders hostile values as text, never as markup", () => {
    const { container } = render(
      <AttestationCompactPreview
        event={attestation([["s", '<img src=x onerror="alert(1)">']], {
          content: "<script>alert(1)</script>",
        })}
      />,
    );
    expect(container.querySelector("img, script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });
});
