/**
 * Kind 10022: Scruple Tip Configuration (draft NIP, nips#2579).
 *
 * The feed row is minimal (symbol, "Accepts Scruple tips", federation count,
 * key fingerprint), the compact row is one line, and full keys, federations,
 * gateways, relays and the caveat live in the detail view. Every string from
 * the event is inert; only a clean http(s) gateway becomes a link.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EventStoreProvider } from "applesauce-react/providers";
import { finalizeEvent, generateSecretKey } from "nostr-tools/pure";

// Static rather than per-test: the registry pulls every renderer through.
import {
  DetailKindRenderer,
  KindRenderer,
  detailRenderers,
  kindRenderers,
} from "./index";
import {
  ScrupleTipConfigCompactPreview,
  ScrupleTipConfigDetailRenderer,
  ScrupleTipConfigRenderer,
} from "./ScrupleTipConfigRenderer";
import { DefaultCompactPreview, compactRenderers } from "../compact";
import eventStore from "@/services/event-store";
import { SCRUPLE_TIP_CONFIG_KIND } from "@/constants/kinds";
import type { NostrEvent } from "@/types/nostr";

vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" }, state: {} }),
  useAddWindow: () => vi.fn(),
}));

function inStore(node: ReactNode) {
  return renderToStaticMarkup(
    <EventStoreProvider eventStore={eventStore}>{node}</EventStoreProvider>,
  );
}

const feed = (e: NostrEvent) => inStore(<KindRenderer event={e} />);
const detail = (e: NostrEvent) => inStore(<DetailKindRenderer event={e} />);
const compact = (e: NostrEvent) => {
  const Preview = compactRenderers[e.kind] ?? DefaultCompactPreview;
  return inStore(<Preview event={e} />);
};

const KEY = "0123456789abcdef".repeat(10) + "012345";
const PREV = "fedcba9876543210".repeat(10) + "fedcba";
const FED = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const GATEWAY = "https://mint.example.com";
const RELAYS = ["wss://relay.damus.io", "wss://nos.lol"];

const CANONICAL = [
  ["pubkey", KEY],
  ["pubkey_prev", PREV],
  ["mint", FED, GATEWAY],
  ...RELAYS.map((r) => ["relay", r]),
];

function sign(tags: string[][]): NostrEvent {
  return finalizeEvent(
    {
      kind: SCRUPLE_TIP_CONFIG_KIND,
      created_at: 1_798_042_163,
      content: "",
      tags,
    },
    generateSecretKey(),
  ) as NostrEvent;
}

/** The feed row up to the shared footer. */
function body(html: string): string {
  const end = html.indexOf('<div class="pt-1">');
  expect(end).toBeGreaterThan(-1);
  return html.slice(0, end);
}

function rootClass(html: string): string[] {
  return (html.match(/^<[a-z]+ class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
}

function expectNoTrustWording(html: string) {
  expect(html).not.toMatch(/verified|trusted|working|active federation/i);
}

function anchors(html: string): string[] {
  return html.match(/<a [^>]*href="[^"]*"/gi) ?? [];
}

/** Every anchor element, with or without an href. */
function anchorTags(html: string): string[] {
  return html.match(/<a[\s>][^>]*>/gi) ?? [];
}

const HOSTILE_GATEWAYS = [
  "javascript:alert(1)",
  "<img src=x onerror=alert(1)>",
  'https://evil.example/"onmouseover=alert(1)',
];

describe("registration", () => {
  it("10022 has feed, detail and compact renderers", () => {
    expect(kindRenderers[SCRUPLE_TIP_CONFIG_KIND]).toBe(
      ScrupleTipConfigRenderer,
    );
    expect(detailRenderers[SCRUPLE_TIP_CONFIG_KIND]).toBe(
      ScrupleTipConfigDetailRenderer,
    );
    expect(compactRenderers[SCRUPLE_TIP_CONFIG_KIND]).toBe(
      ScrupleTipConfigCompactPreview,
    );
  });
});

describe("feed row", () => {
  it("is minimal: no full key, relay or gateway", () => {
    const html = body(feed(sign(CANONICAL)));
    expect(html).toContain("Accepts Scruple tips");
    expect(html).toContain("on 1 federation<");
    expect(html).toContain("key 01234567…");
    expect(html).not.toContain(KEY);
    expect(html).not.toContain(PREV.slice(0, 16));
    expect(html).not.toContain(FED);
    expect(html).not.toContain("mint.example.com");
    for (const r of RELAYS) expect(html).not.toContain(r.slice(6));
    expect(anchorTags(html)).toEqual([]);
    expectNoTrustWording(html);
  });

  it("pluralizes federations", () => {
    const html = body(
      feed(sign([...CANONICAL, ["mint", "b".repeat(64), GATEWAY]])),
    );
    expect(html).toContain("on 2 federations");
  });

  it.each([
    ["no pubkey", [["mint", FED, GATEWAY]], "no active pubkey"],
    ["no mint", [["pubkey", KEY]], "no federation listed"],
  ])("invalid (%s) is one muted line", (_l, tags, reason) => {
    const html = body(feed(sign(tags)));
    expect(html).toContain(`Invalid Scruple tip config: ${reason}`);
    expect(html).not.toContain("Accepts Scruple tips");
  });
});

describe("compact row", () => {
  it("is one line", () => {
    const html = compact(sign(CANONICAL));
    const cls = rootClass(html);
    expect(cls).toEqual(
      expect.arrayContaining(["flex", "items-center", "truncate"]),
    );
    expect(html).not.toContain("flex-wrap");
    expect(html).not.toContain("whitespace-normal");
    expect(html).toContain("Scruple tips");
    expect(html).toContain("· 1 federation · ");
    expect(html).toContain("key 01234567…");
    expect(html).not.toContain(KEY);
    expect(html).not.toContain("mint.example.com");
    expect(anchors(html)).toEqual([]);
    expectNoTrustWording(html);
  });

  it("invalid stays one truncated line", () => {
    const html = compact(sign([["pubkey", KEY]]));
    expect(rootClass(html)).toContain("truncate");
    expect(html).toContain("Invalid Scruple tip config: no federation listed");
  });
});

describe("detail view", () => {
  it("shows the full keys, federations, relays and the caveat", () => {
    const html = detail(sign(CANONICAL));
    expect(html).toContain("Scruple Tip Configuration");
    expect(html).toContain(KEY);
    expect(html).toContain("It is not the Nostr key.");
    expect(html).toContain(PREV);
    expect(html).toContain("Retired. Kept so old tips still validate.");
    expect(html).toContain(FED);
    for (const r of RELAYS) expect(html).toContain(`${r}/`);
    expect(html).toContain("Grimoire does not check the key");
    expect(html).not.toContain("More than one active key");
    // Exactly one link: the clean https gateway. Relays are never links.
    expect(anchors(html)).toEqual([
      expect.stringContaining('href="https://mint.example.com/"'),
    ]);
    expect(anchorTags(html)).toHaveLength(1);
    expectNoTrustWording(html);
  });

  it("says when there are no prev keys or relays", () => {
    const html = detail(
      sign([
        ["pubkey", KEY],
        ["mint", FED, GATEWAY],
      ]),
    );
    expect(html).toContain(">none<");
    expect(html).toContain(
      "none listed: tip senders fall back to the owner&#x27;s NIP-65 read relays",
    );
  });

  it("flags a second active key", () => {
    const html = detail(sign([...CANONICAL, ["pubkey", PREV]]));
    expect(html).toContain(
      "More than one active key listed; showing the first.",
    );
  });

  it("follows the safeHttpUrl rule for .onion gateways", () => {
    // An http(s) .onion URL passes safeHttpUrl like any other http URL, the
    // same as a tip's gateway; one without a scheme stays inert text.
    const onion = "http://abcdefghijklmnopqrstuvwxyz234567.onion";
    const html = detail(
      sign([
        ["pubkey", KEY],
        ["mint", FED, onion],
      ]),
    );
    expect(html).toContain("abcdefghijklmnopqrstuvwxyz234567.onion");
    expect(anchors(html)).toHaveLength(1);
    const bare = detail(
      sign([
        ["pubkey", KEY],
        ["mint", FED, "abcdefghijklmnop.onion"],
      ]),
    );
    expect(bare).toContain("abcdefghijklmnop.onion");
    expect(anchorTags(bare)).toEqual([]);
  });

  it("invalid shows the title and the reason", () => {
    const html = detail(sign([["mint", FED, GATEWAY]]));
    expect(html).toContain("Scruple Tip Configuration");
    expect(html).toContain("Invalid Scruple tip config: no active pubkey");
  });
});

describe("hostile strings", () => {
  it.each(HOSTILE_GATEWAYS)("gateway %s is not a link", (gateway) => {
    const e = sign([
      ["pubkey", KEY],
      ["mint", FED, gateway],
      ["relay", "javascript:alert(1)"],
      ["relay", "wss://x.example/<script>alert(1)</script>"],
      ["pubkey_prev", "<img src=x onerror=alert(1)>"],
      ["mint", "<script>alert(1)</script>", GATEWAY],
    ]);
    for (const html of [body(feed(e)), compact(e), detail(e)]) {
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/<img[^>]*onerror/i);
      // As an attribute; the cleaned URL may show it as link text.
      expect(html).not.toMatch(/<[^>]*\sonmouseover=/i);
      expectNoTrustWording(html);
    }
    const d = detail(e);
    if (gateway.startsWith("https://evil")) {
      // A parseable https URL is cleaned by safeHttpUrl: the quote is
      // percent-encoded, so the anchor carries no attribute injection.
      expect(anchorTags(d)).toHaveLength(1);
      expect(anchors(d)[0]).toContain('href="https://evil.example/%22');
    } else {
      // No anchor element at all, not even one whose href was stripped.
      expect(anchorTags(d)).toEqual([]);
    }
  });
});
