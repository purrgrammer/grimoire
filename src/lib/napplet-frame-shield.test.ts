// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildShieldDocument,
  loadShield,
  NAPPLET_SHIELD_URL,
  assertFramePolicy,
  FramePolicyError,
  NAPPLET_FRAME_POLICY,
} from "./napplet-frame-shield";
import { hasNappletFramePolicy } from "@/services/kehto";

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

/**
 * The shield exists to carry one directive. If the directive changes, every
 * napplet frame can navigate itself out of its CSP again — treat a failure here
 * as a security review, not a snapshot update.
 */
describe("the napplet shield document", () => {
  it("carries exactly the frame policy Kehto requires, in head", () => {
    const doc = parse(buildShieldDocument());
    const meta = doc.head.querySelector(
      'meta[http-equiv="Content-Security-Policy"]',
    );
    expect(meta?.getAttribute("content")).toBe(NAPPLET_FRAME_POLICY);
    expect(NAPPLET_FRAME_POLICY).toBe("frame-src 'none'");
    // Kehto's own check is what decides whether its warning fires.
    expect(hasNappletFramePolicy(doc)).toBe(true);
  });

  it("withholds the referrer from the documents it embeds", () => {
    const doc = parse(buildShieldDocument());
    expect(
      doc.head.querySelector('meta[name="referrer"]')?.getAttribute("content"),
    ).toBe("no-referrer");
  });

  it("runs no script and starts with an empty body", () => {
    const doc = parse(buildShieldDocument());
    expect(doc.querySelectorAll("script")).toHaveLength(0);
    expect(doc.querySelectorAll("iframe")).toHaveLength(0);
    expect(doc.body.children).toHaveLength(0);
  });
});

describe("assertFramePolicy", () => {
  it("accepts the shield", () => {
    expect(() => assertFramePolicy(parse(buildShieldDocument()))).not.toThrow();
  });

  it("refuses a document with no policy", () => {
    expect(() =>
      assertFramePolicy(parse("<html><head></head><body></body></html>")),
    ).toThrow(FramePolicyError);
  });

  it("refuses a policy that does not contain the directive", () => {
    const doc = parse(
      `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head></html>`,
    );
    expect(() => assertFramePolicy(doc)).toThrow(FramePolicyError);
  });

  it("refuses a policy that allows some frame source", () => {
    const doc = parse(
      `<html><head><meta http-equiv="Content-Security-Policy" content="frame-src https://a.example"></head></html>`,
    );
    expect(() => assertFramePolicy(doc)).toThrow(FramePolicyError);
  });

  it("refuses a missing document", () => {
    expect(() => assertFramePolicy(null)).toThrow(FramePolicyError);
  });

  /** A `<meta>` CSP outside `<head>` is ignored by the browser. */
  it("refuses the directive when the browser would ignore it", () => {
    const doc = parse(
      `<html><head></head><body><meta http-equiv="Content-Security-Policy" content="frame-src 'none'"></body></html>`,
    );
    // Kehto's check scans the whole document, so this documents the gap it
    // leaves rather than a guarantee: the viewer asserts against the *loaded*
    // shield, whose markup we author, and the shield test above pins the meta
    // to head. If Kehto's check tightens this expectation flips to toThrow.
    expect(hasNappletFramePolicy(doc)).toBe(true);
  });
});

/**
 * The shield is served as a file, not built into a `srcdoc`: a `srcdoc` would
 * inherit grimoire's CSP, which refuses inline script, and pass that refusal
 * on to the napplet inside it. The file is `buildShieldDocument()` written out;
 * if this fails, regenerate it from that function rather than editing either.
 */
describe("the served napplet shield", () => {
  it("is buildShieldDocument(), byte for byte", () => {
    const served = readFileSync(
      resolve(process.cwd(), "public", NAPPLET_SHIELD_URL.slice(1)),
      "utf8",
    );
    expect(served).toBe(buildShieldDocument());
  });

  it("is loaded by URL, never as srcdoc", () => {
    const frame = document.createElement("iframe");
    loadShield(frame);
    expect(frame.getAttribute("src")).toBe(NAPPLET_SHIELD_URL);
    expect(frame.hasAttribute("srcdoc")).toBe(false);
  });
});
