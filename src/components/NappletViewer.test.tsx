// @vitest-environment happy-dom
// happy-dom 21 refuses to load any iframe page unless asked; the viewer mounts
// an about:blank shield and a srcdoc frame, so these tests need it on.
// @vitest-environment-options {"settings":{"enableIframePageLoading":true}}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const fixture = vi.hoisted(() => ({
  requires: ["theme", "unsupported-domain"],
  capabilities: { domains: ["shell", "theme"], services: [] },
  resolve: vi.fn(),
  consent: vi.fn(),
  prelude: vi.fn((html: string) => html),
  register: vi.fn<(...args: unknown[]) => void>(),
  observe: vi.fn<(...args: unknown[]) => () => void>(() => vi.fn()),
  attachHello: vi.fn<(...args: unknown[]) => () => void>(() => vi.fn()),
  revocationListeners: new Set<(r: unknown) => void>(),
  /** Swapped by the frame-policy test for a shield that lost its meta. */
  shieldDocument: null as string | null,
}));
vi.mock("@/services/kehto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/kehto")>();
  return {
    // The shield builds its document from Kehto's real policy helpers; only
    // the catalog id is stubbed.
    hasNappletFramePolicy: actual.hasNappletFramePolicy,
    renderNappletFramePolicyMeta: actual.renderNappletFramePolicyMeta,
    renderNappletReferrerPolicyMeta: actual.renderNappletReferrerPolicyMeta,
    NAPPLET_FRAME_POLICY: actual.NAPPLET_FRAME_POLICY,
    getNappletCatalogId: () => "catalog-id",
  };
});
vi.mock("@/services/napplet-library", () => ({
  setWindowCatalogId: vi.fn(),
  clearWindowCatalogId: vi.fn(),
  recordNappletRun: vi.fn(),
}));
vi.mock("@/lib/themes", () => ({ useTheme: () => ({ theme: {} }) }));
vi.mock("@/services/napplet-consent", () => ({
  registerNappletIdentity: vi.fn(),
  unregisterNappletIdentity: vi.fn(),
  startNappletConsent: vi.fn(),
  subscribeNappletReload: () => () => {},
  requestLaunchConsent: fixture.consent,
  grantLaunchCapabilities: vi.fn(),
}));
vi.mock("@/services/napplet-acl", () => ({
  getNappletDecisions: () => decisions,
  subscribeNappletDecisions: () => () => {},
  isRemoteMediaGranted: () => false,
}));
vi.mock("@/services/napplet-origins", () => ({ getGrantedOrigins: () => [] }));
vi.mock("@/lib/napplet-frame-shield", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/napplet-frame-shield")>();
  return {
    ...actual,
    // In the app the shield is a fetched file (public/napplet-shield.html,
    // held to buildShieldDocument() by napplet-frame-shield.test.ts); happy-dom
    // has no server to fetch it from, so the same document goes in as srcdoc.
    loadShield: (frame: HTMLIFrameElement) => {
      frame.srcdoc = fixture.shieldDocument ?? actual.buildShieldDocument();
    },
  };
});
vi.mock("@/components/NappletMessageDrawer", () => ({
  NappletMessageDrawer: () => null,
}));
vi.mock("@/services/napplet-host", () => ({
  fetchManifestEvent: async () => ({}),
  getNappletBridge: vi.fn(),
  getNappletEnvironment: () => ({ capabilities: fixture.capabilities }),
  injectCspMeta: (html: string) => html,
  injectNappletNamespacePrelude: fixture.prelude,
  denyNappletReferrer: (frame: HTMLIFrameElement) =>
    frame.setAttribute("referrerpolicy", "no-referrer"),
  destroyNappletWindow: vi.fn(),
  attachNappletHelloListener: fixture.attachHello,
  observeNappletFrame: fixture.observe,
  subscribeNappletRevocation: (listener: (r: unknown) => void) => {
    fixture.revocationListeners.add(listener);
    return () => fixture.revocationListeners.delete(listener);
  },
  originRegistry: {
    register: fixture.register,
    setEnvironment: vi.fn(),
    getWindowId: () => "test-window",
  },
  publishNappletTheme: vi.fn(),
  toNapTheme: () => ({}),
  resolveNappletFromEvent: fixture.resolve,
  NappletLookupError: class extends Error {},
  NappletResolutionError: class extends Error {},
}));

import { NappletViewer } from "./NappletViewer";

const decisions: [] = [];
const pointer = { kind: 35129, pubkey: "a".repeat(64), identifier: "test" };

/**
 * The napplet frame lives inside the shield frame, so it is two documents deep:
 * the shield's `contentDocument` holds the sandboxed frame.
 */
function nappletFrame(container: HTMLElement): HTMLIFrameElement | null {
  const shield = container.querySelector("iframe");
  return shield?.contentDocument?.querySelector("iframe") ?? null;
}

beforeEach(() => {
  vi.clearAllMocks();
  fixture.shieldDocument = null;
  fixture.revocationListeners.clear();
  fixture.requires = ["theme", "unsupported-domain"];
  fixture.resolve.mockImplementation(async () => ({
    identity: { dTag: "test", aggregateHash: "hash" },
    indexHtml: "<!doctype html><html><body>Napplet</body></html>",
    requires: fixture.requires,
    title: "Test napplet",
    manifestEvent: { pubkey: pointer.pubkey, kind: pointer.kind },
  }));
  fixture.consent.mockResolvedValue({ cancelled: false, granted: [] });
});
afterEach(cleanup);

describe("unsupported napplet requirements", () => {
  it("loads the iframe with a warning and the actual supported environment", async () => {
    const { container } = render(
      <NappletViewer pointer={pointer} windowId="test-window" />,
    );
    await waitFor(() =>
      expect(nappletFrame(container)?.srcdoc).toContain("Napplet"),
    );
    const warning = screen.getByRole("status");
    expect(warning.textContent).toContain("may not work correctly");
    expect(warning.textContent).toContain("unsupported-domain");
    expect(screen.queryByText("Could not open this napplet")).toBeNull();
    expect(fixture.prelude).toHaveBeenCalledWith(
      expect.any(String),
      fixture.capabilities,
    );
    expect(fixture.capabilities.domains).not.toContain("unsupported-domain");
  });

  it("loads without a warning when every required domain is supported", async () => {
    fixture.requires = ["theme"];
    const { container } = render(
      <NappletViewer pointer={pointer} windowId="test-window" />,
    );
    await waitFor(() => expect(nappletFrame(container)).not.toBeNull());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("still respects a cancelled launch", async () => {
    fixture.consent.mockResolvedValue({ cancelled: true, granted: [] });
    const { container } = render(
      <NappletViewer pointer={pointer} windowId="test-window" />,
    );
    await screen.findByText("You chose not to run this napplet.");
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

/**
 * NIP-5D port-bound identity. The frame is registered against its own Window
 * before any napplet code runs, watched for a second load, and sits inside a
 * shield document carrying `frame-src 'none'` so it cannot navigate itself out
 * of its CSP. None of this is decoration: each step closes a documented hole.
 */
describe("frame identity and policy", () => {
  it("registers the frame, observes it and listens on the shield before srcdoc", async () => {
    const { container } = render(
      <NappletViewer pointer={pointer} windowId="test-window" />,
    );
    await waitFor(() =>
      expect(nappletFrame(container)?.srcdoc).toContain("Napplet"),
    );
    const shield = container.querySelector("iframe")!;
    const frame = nappletFrame(container)!;

    // The shield is the embedding page and carries the policy.
    expect(
      shield.contentDocument
        ?.querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content"),
    ).toBe("frame-src 'none'");
    // The hello lands on the shield window, which is where the host listens.
    // Compared through the document: a Window is huge and self-referential, so
    // deep equality is hopeless, and happy-dom hands out a fresh proxy for
    // `contentWindow` on every read, so identity is too.
    const policyOf = (win: Window) =>
      win.document
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content");
    expect(fixture.attachHello).toHaveBeenCalledTimes(1);
    expect(policyOf(fixture.attachHello.mock.calls[0][0] as Window)).toBe(
      "frame-src 'none'",
    );
    // Identity is bound to this exact Window, from the verified view, and the
    // frame is watched for replacement — in that order, before srcdoc.
    expect(fixture.register).toHaveBeenCalledTimes(1);
    const [registeredWindow, registeredId, registeredIdentity] =
      fixture.register.mock.calls[0];
    // The registered Window is the napplet frame's, not the shield's: a blank
    // document with no policy meta of its own, matching the frame's.
    expect(registeredWindow).not.toBeNull();
    expect(policyOf(registeredWindow as Window)).toBeUndefined();
    expect(registeredId).toBe("test-window");
    expect(registeredIdentity).toEqual({ dTag: "test", aggregateHash: "hash" });
    expect(fixture.observe).toHaveBeenCalledTimes(1);
    expect(fixture.observe.mock.calls[0][0]).toBe(frame);
    expect(fixture.observe.mock.calls[0][1]).toBe("test-window");
    expect(fixture.register.mock.invocationCallOrder[0]).toBeLessThan(
      fixture.observe.mock.invocationCallOrder[0],
    );
    // Sandboxed, scripts only, referrer withheld.
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("refuses to run when the shield lost its frame policy", async () => {
    fixture.shieldDocument =
      "<!doctype html><html><head></head><body></body></html>";
    const { container } = render(
      <NappletViewer pointer={pointer} windowId="test-window" />,
    );
    await screen.findByText("Verification failed — nothing was rendered");
    expect(screen.getByText(/frame policy/)).toBeTruthy();
    expect(nappletFrame(container)).toBeNull();
    expect(fixture.register).not.toHaveBeenCalled();
    expect(fixture.attachHello).not.toHaveBeenCalled();
  });

  it("removes the frames and explains when the shell revokes the binding", async () => {
    const { container } = render(
      <NappletViewer pointer={pointer} windowId="test-window" />,
    );
    await waitFor(() =>
      expect(nappletFrame(container)?.srcdoc).toContain("Napplet"),
    );
    expect(fixture.revocationListeners.size).toBe(1);
    const [listener] = [...fixture.revocationListeners];
    // Another window's revocation is not ours.
    listener({ windowId: "other", reason: "second-load", detail: "" });
    expect(nappletFrame(container)).not.toBeNull();

    listener({ windowId: "test-window", reason: "second-load", detail: "x" });
    await screen.findByText("Verification failed — nothing was rendered");
    expect(screen.getByText(/replaced its own document/)).toBeTruthy();
    expect(container.querySelector("iframe")).toBeNull();
    // Integrity failures offer no Retry: the bytes were replaced on purpose.
    expect(screen.queryByText("Retry")).toBeNull();
  });
});
