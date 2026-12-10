// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

import type { NostrEvent } from "@/types/nostr";
// Static rather than per-test: see OnchainZapAmount.test.tsx.
import {
  BlossomServerListDetailRenderer,
  BlossomServerListRenderer,
} from "./BlossomServerListRenderer";
import { NsiteRootDetailRenderer } from "./NsiteDetailRenderer";
import { NappletRootDetailRenderer } from "./NappletDetailRenderer";

/**
 * A `server` tag is written by whoever signed the event. The external-link
 * icon next to it calls `window.open`, which React does not guard the way it
 * guards `href`: a non-http(s) scheme there would run in grimoire's origin.
 * Clicking every button these renderers draw must only ever open http(s),
 * without an opener.
 */

vi.mock("@/core/state", () => ({ useAddWindow: () => vi.fn() }));
vi.mock("@/hooks/useNsiteMetadata", () => ({
  useNsiteMetadata: () => ({}),
}));
vi.mock("@/hooks/useRunNapplet", () => ({ useRunNapplet: () => vi.fn() }));
vi.mock("../RelayLink", () => ({ RelayLink: () => <span>relay</span> }));
vi.mock("../UserName", () => ({ UserName: () => <span>author</span> }));
vi.mock("./BaseEventRenderer", () => ({
  BaseEventContainer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

const SAFE = "https://blossom.example/";
const UNSAFE = [
  "javascript:void(0)",
  "JaVaScRiPt:void(0)",
  " javascript:void(0)",
  "java\tscript:void(0)",
  "java\nscript:void(0)",
  "data:text/html,<p>x</p>",
  "vbscript:msgbox(1)",
  "file:///etc/passwd",
];

function event(kind: number, extra: string[][] = []): NostrEvent {
  return {
    id: "ab".repeat(32),
    pubkey: "cd".repeat(32),
    created_at: 1_700_000_000,
    kind,
    tags: [...extra, ...UNSAFE.map((u) => ["server", u]), ["server", SAFE]],
    content: "",
    sig: "ef".repeat(64),
  };
}

const PATH = ["path", "/index.html", "12".repeat(32)];

const CASES: Array<[string, () => React.ReactElement]> = [
  [
    "kind 10063 feed",
    () => <BlossomServerListRenderer event={event(10063)} depth={0} />,
  ],
  [
    "kind 10063 detail",
    () => <BlossomServerListDetailRenderer event={event(10063)} />,
  ],
  [
    "nsite detail",
    () => <NsiteRootDetailRenderer event={event(15128, [PATH])} />,
  ],
  [
    "napplet detail",
    () => <NappletRootDetailRenderer event={event(15129, [PATH])} />,
  ],
];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("external-link buttons on event-supplied server URLs", () => {
  it.each(CASES)("%s opens only http(s), with noopener", (_label, ui) => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { container } = render(ui());

    for (const button of container.querySelectorAll("button")) {
      fireEvent.click(button);
    }

    const opened = open.mock.calls.map((c) => String(c[0]));
    for (const url of opened) {
      expect(new URL(url).protocol).toMatch(/^https?:$/);
    }
    // The legitimate server still opens, isolated from this window.
    expect(open).toHaveBeenCalledWith(SAFE, "_blank", "noopener,noreferrer");
    for (const call of open.mock.calls) {
      expect(call[2]).toBe("noopener,noreferrer");
    }
  });
});
