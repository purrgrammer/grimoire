import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RelayLoadNotice } from "./RelayLoadNotice";
import type { RelayLoadState } from "@/lib/relay-subscription";

describe("RelayLoadNotice", () => {
  it("explains auth-required without offering to sign a nonexistent challenge", () => {
    const html = renderToStaticMarkup(
      <RelayLoadNotice
        state={{
          status: "partial",
          relays: { "wss://auth.example/": "auth-required" },
        }}
      />,
    );
    expect(html).toContain('role="status"');
    // Collapsed by default: one line, the detail opens on demand
    // (RelayNoticeDisclosure.test.tsx expands it).
    expect(html).toContain("History may be incomplete · 1 relay needs auth");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(">Authenticate<");
    expect(html).not.toContain("No messages yet");
  });

  it("distinguishes timeouts from auth failures", () => {
    const html = renderToStaticMarkup(
      <RelayLoadNotice
        state={{
          status: "partial",
          relays: { "wss://silent.example/": "timeout" },
        }}
      />,
    );
    expect(html).toContain("1 relay did not finish");
    expect(html).not.toContain("needs auth");
  });

  it("disappears when the same read recovers", () => {
    const state: RelayLoadState = {
      status: "complete",
      relays: { "wss://auth.example/": "eose" },
    };
    expect(renderToStaticMarkup(<RelayLoadNotice state={state} />)).toBe("");
    expect(renderToStaticMarkup(<RelayLoadNotice />)).toBe("");
  });
});
