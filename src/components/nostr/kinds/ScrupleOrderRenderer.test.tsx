/**
 * Kind 38383 in its two schemas: NIP-69 and Scruple Talk's orderbook.
 *
 * A Scruple order's feed row is zap-like: side, range, rate, status, notes.
 * Its compact row is one line. Rails, order id, client, expiry and the
 * "listing only" caveat live in the detail view, as inert text. A NIP-69
 * order keeps its own path.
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
import { P2pOrderRenderer } from "./P2pOrderRenderer";
import { P2pOrderDetailRenderer } from "./P2pOrderDetailRenderer";
import { P2pOrderCompactPreview } from "../compact/P2pOrderCompactPreview";
import { compactRenderers } from "../compact";
import eventStore from "@/services/event-store";
import { P2P_ORDER_KIND } from "@/constants/kinds";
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
const compact = (e: NostrEvent) =>
  inStore(<P2pOrderCompactPreview event={e} />);
const detail = (e: NostrEvent) => inStore(<DetailKindRenderer event={e} />);

/** The owner's example's tags, re-signed with a throwaway key. */
const OWNER_TAGS = [
  ["-"],
  ["d", "ord_mxw4lpz1_a783b5360323"],
  ["side", "buy"],
  ["status", "open"],
  ["min_grains", "100000000"],
  ["max_grains", "500000000"],
  ["sats_per_xsl", "9999"],
  ["btc_rail", "btc-lightning"],
  ["xsl_rail", "xsl-l1"],
  ["client", "scruple-talk"],
];

function sign(tags: string[][], content = ""): NostrEvent {
  return finalizeEvent(
    { kind: P2P_ORDER_KIND, created_at: 1_798_042_163, content, tags },
    generateSecretKey(),
  ) as NostrEvent;
}

function scruple(over: string[][] = [], content = ""): NostrEvent {
  const names = new Set(over.map((t) => t[0]));
  return sign(
    [...OWNER_TAGS.filter((t) => !names.has(t[0])), ...over],
    content,
  );
}

const nip69 = (tags: string[][]) => sign([["d", "nip69-order"], ...tags]);

const HOSTILE =
  '<script>alert(1)</script><img src=x onerror="alert(2)"> <a href="javascript:alert(4)">y</a>';

/** The feed row's body, between the shared header and footer. */
function body(html: string): string {
  const start = html.indexOf('<div class="flex flex-col gap-2">');
  const end = html.indexOf('<div class="pt-1">');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

/** The root element's class list. */
function rootClass(html: string): string[] {
  return (html.match(/^<[a-z]+ class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
}

describe("registration for kind 38383", () => {
  it("has a feed renderer, a compact preview and a detail renderer", () => {
    expect(kindRenderers[P2P_ORDER_KIND]).toBe(P2pOrderRenderer);
    expect(detailRenderers[P2P_ORDER_KIND]).toBe(P2pOrderDetailRenderer);
    expect(compactRenderers[P2P_ORDER_KIND]).toBe(P2pOrderCompactPreview);
  });
});

describe("Scruple order: feed row", () => {
  it("shows side, range, rate and status for the owner's event", () => {
    const html = feed(scruple());
    expect(html).toContain("BUY");
    expect(html).toContain("1 XSL");
    expect(html).toContain("5 XSL");
    expect(html).toContain("9,999 sats/XSL");
    expect(html).toContain("open");
    expect(html).toContain("℈");
    expect(html).toMatch(/class="[^"]*text-zap/);
  });

  it("shows no rails, order id or client in the order body", () => {
    // The shared event footer prints a client tag for every kind; the order
    // body itself does not.
    const html = body(feed(scruple()));
    expect(html).toContain("9,999 sats/XSL");
    expect(html).not.toMatch(/lightning|on-chain|ecash|\bL1\b/i);
    expect(html).not.toContain("ord_mxw4lpz1");
    expect(html).not.toContain("scruple-talk");
    expect(html).not.toMatch(/listing/i);
  });

  it("shows notes", () => {
    expect(feed(scruple([], "fast trades only"))).toContain("fast trades only");
  });

  it("sell side", () => {
    expect(feed(scruple([["side", "sell"]]))).toContain("SELL");
  });

  it("an invalid order shows why and no amount", () => {
    const html = feed(scruple([["max_grains", "1e9"]]));
    expect(html).toContain("Invalid Scruple order");
    expect(html).toContain("bad max_grains");
    expect(html).not.toMatch(/XSL|℈|sats/);
  });
});

describe("Scruple order: compact row is one line", () => {
  it("is a single truncating flex row", () => {
    const html = compact(scruple([], "a long note ".repeat(40)));
    const cls = rootClass(html);
    expect(cls).toEqual(
      expect.arrayContaining(["flex", "items-center", "truncate"]),
    );
    expect(cls).not.toContain("flex-wrap");
    expect(cls).not.toContain("whitespace-normal");
    expect(html).not.toContain("flex-wrap");
    expect(html).toContain("BUY");
    expect(html).toContain("9,999 sats/XSL");
    expect(html).toContain("open");
    expect(html).not.toMatch(/lightning|ord_mxw4lpz1|scruple-talk/i);
  });
});

describe("Scruple order: detail view", () => {
  it("shows id, side, status, range, rate, sats, rails, client and the caveat", () => {
    const html = detail(scruple());
    expect(html).toContain("ord_mxw4lpz1_a783b5360323");
    expect(html).toContain("BUY");
    expect(html).toContain("open");
    expect(html).toContain("100,000,000 grains");
    expect(html).toContain("500,000,000 grains");
    expect(html).toContain("9,999 sats/XSL");
    expect(html).toContain("9,999 sats");
    expect(html).toContain("49,995 sats");
    expect(html).toContain("Lightning");
    expect(html).toContain("L1");
    expect(html).toContain("scruple-talk");
    expect(html).toMatch(/cannot take the order/i);
  });

  it("labels eCash and on-chain rails", () => {
    const html = detail(
      scruple([
        ["btc_rail", "btc-onchain"],
        ["xsl_rail", "xsl-ecash"],
      ]),
    );
    expect(html).toContain("On-chain");
    expect(html).toContain("eCash");
  });

  it("a past expires_at shows as expired, with the maker's status kept", () => {
    const html = detail(scruple([["expires_at", "1700000000"]]));
    expect(html).toMatch(/expired/i);
    expect(html).toMatch(/maker published/i);
    expect(html).toContain("open");
  });
});

describe("Scruple order: untrusted strings render inert", () => {
  const event = scruple(
    [
      ["btc_rail", '<a href="https://evil.example">x</a>'],
      ["xsl_rail", "https://evil.example/rail"],
      ["client", '<img src=x onerror="alert(1)">'],
      ["status", "<script>alert(2)</script>"],
      ["d", '"><script>alert(3)</script>'],
    ],
    HOSTILE,
  );

  it.each([
    ["feed", feed],
    ["compact", compact],
    ["detail", detail],
  ] as const)("%s", (_name, render) => {
    const html = render(event);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img[^>]*onerror/i);
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).not.toContain("evil.example/rail</a>");
    expect(html).not.toMatch(/<a [^>]*href="https:\/\/evil/i);
  });

  it("rails and client are never links in the detail view", () => {
    const html = detail(event);
    expect(html).toContain("https://evil.example/rail");
    expect(html).not.toMatch(/href="[^"]*evil/);
  });
});

describe("NIP-69 order", () => {
  const order = nip69([
    ["k", "sell"],
    ["f", "USD"],
    ["s", "pending"],
    ["amt", "50000"],
    ["fa", "100"],
    ["premium", "1"],
  ]);

  it("keeps its feed row", () => {
    const html = feed(order);
    expect(html).toContain("SELL 100 USD (50000 sats)");
    expect(html).not.toMatch(/XSL|℈/);
  });

  it("has a one-line compact preview", () => {
    const html = compact(order);
    expect(html).toContain("SELL");
    expect(html).toContain("100 USD");
    expect(html).toContain("50,000 sats");
    expect(html).toContain("pending");
    const cls = rootClass(html);
    expect(cls).toEqual(
      expect.arrayContaining(["flex", "items-center", "truncate"]),
    );
    expect(cls).not.toContain("flex-wrap");
  });

  it("never prints undefined when parts are missing", () => {
    for (const tags of [
      [
        ["k", "buy"],
        ["amt", "1000"],
      ],
      [["k", "buy"]],
      [
        ["k", "buy"],
        ["fa", "10"],
      ],
    ]) {
      const e = nip69(tags);
      for (const html of [feed(e), detail(e), compact(e)]) {
        expect(html).not.toContain("undefined");
      }
    }
  });
});
