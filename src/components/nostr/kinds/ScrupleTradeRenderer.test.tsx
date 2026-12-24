/**
 * Kinds 38384 and 38385: Scruple Talk trade receipts and reviews/disputes.
 *
 * The feed row is minimal and zap-like, the compact row is one line, and
 * ids, tags, client and caveats live in the detail view. Mostro uses the
 * same kinds with other tags; those events must render exactly as the
 * unknown-kind fallback did before this change.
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
import { DefaultKindRenderer } from "./DefaultKindRenderer";
import {
  ScrupleTradeReceiptDetailRenderer,
  ScrupleTradeReceiptRenderer,
} from "./ScrupleTradeReceiptRenderer";
import {
  ScrupleTradeReviewDetailRenderer,
  ScrupleTradeReviewRenderer,
} from "./ScrupleTradeReviewRenderer";
import {
  ScrupleTradeReceiptCompactPreview,
  ScrupleTradeReviewCompactPreview,
} from "../compact/ScrupleTradeCompactPreviews";
import { DefaultCompactPreview, compactRenderers } from "../compact";
import eventStore from "@/services/event-store";
import {
  SCRUPLE_TRADE_RECEIPT_KIND,
  SCRUPLE_TRADE_REVIEW_KIND,
} from "@/constants/kinds";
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

const BOB = "b".repeat(64);
const TRADE_ID = "trd_mxw4lpz1_abc123";
const ORDER_ID = "ord_mxw4lpz1_a783b5360323";

const RECEIPT_TAGS = [
  ["-"],
  ["d", TRADE_ID],
  ["p", BOB],
  ["order", ORDER_ID],
  ["rate", "9999"],
  ["outcome", "completed"],
  ["client", "scruple-talk"],
];

const REVIEW_TAGS = [
  ["-"],
  ["d", TRADE_ID],
  ["p", BOB],
  ["rating", "positive"],
  ["kind_type", "review"],
  ["t", "fast"],
  ["t", "smooth"],
  ["client", "scruple-talk"],
];

function sign(kind: number, tags: string[][], content = ""): NostrEvent {
  return finalizeEvent(
    { kind, created_at: 1_798_042_163, content, tags },
    generateSecretKey(),
  ) as NostrEvent;
}

function override(base: string[][], over: string[][]): string[][] {
  const names = new Set(over.map((t) => t[0]));
  return [...base.filter((t) => !names.has(t[0])), ...over];
}

const receipt = (over: string[][] = []) =>
  sign(SCRUPLE_TRADE_RECEIPT_KIND, override(RECEIPT_TAGS, over));
const review = (over: string[][] = [], content = "smooth trade") =>
  sign(SCRUPLE_TRADE_REVIEW_KIND, override(REVIEW_TAGS, over), content);

/** Mostro user rating (SEPARATE_EVENT_KINDS_SPEC.md), kind 38384. */
const mostroRating = () =>
  sign(SCRUPLE_TRADE_RECEIPT_KIND, [
    ["d", BOB],
    ["total_reviews", "12"],
    ["total_rating", "4.5"],
    ["last_rating", "5"],
    ["min_rating", "3"],
    ["max_rating", "5"],
    ["days", "120"],
    ["y", "mostro"],
    ["z", "rating"],
  ]);

/** Mostro instance info, kind 38385. */
const mostroInfo = () =>
  sign(SCRUPLE_TRADE_REVIEW_KIND, [
    ["d", "a".repeat(64)],
    ["mostro_version", "0.12.8"],
    ["fee", "0.006"],
    ["max_order_amount", "1000000"],
    ["min_order_amount", "100"],
    ["y", "mostro"],
    ["z", "info"],
  ]);

const HOSTILE =
  '<script>alert(1)</script><img src=x onerror="alert(2)"> <a href="javascript:alert(4)">y</a>';

/** The feed row up to the shared footer, which prints `client` for every kind. */
function body(html: string): string {
  const end = html.indexOf('<div class="pt-1">');
  expect(end).toBeGreaterThan(-1);
  return html.slice(0, end);
}

/** The root element's class list. */
function rootClass(html: string): string[] {
  return (html.match(/^<[a-z]+ class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
}

function expectOneLine(html: string) {
  const cls = rootClass(html);
  expect(cls).toEqual(
    expect.arrayContaining(["flex", "items-center", "truncate"]),
  );
  expect(cls).not.toContain("flex-wrap");
  expect(cls).not.toContain("whitespace-normal");
  expect(html).not.toContain("flex-wrap");
}

function expectInert(html: string) {
  expect(html).not.toMatch(/<script/i);
  expect(html).not.toMatch(/<img[^>]*onerror/i);
  expect(html).not.toMatch(/<a [^>]*href=/i);
}

describe("registration", () => {
  it("38384 and 38385 have feed, detail and compact renderers", () => {
    expect(kindRenderers[SCRUPLE_TRADE_RECEIPT_KIND]).toBe(
      ScrupleTradeReceiptRenderer,
    );
    expect(detailRenderers[SCRUPLE_TRADE_RECEIPT_KIND]).toBe(
      ScrupleTradeReceiptDetailRenderer,
    );
    expect(compactRenderers[SCRUPLE_TRADE_RECEIPT_KIND]).toBe(
      ScrupleTradeReceiptCompactPreview,
    );
    expect(kindRenderers[SCRUPLE_TRADE_REVIEW_KIND]).toBe(
      ScrupleTradeReviewRenderer,
    );
    expect(detailRenderers[SCRUPLE_TRADE_REVIEW_KIND]).toBe(
      ScrupleTradeReviewDetailRenderer,
    );
    expect(compactRenderers[SCRUPLE_TRADE_REVIEW_KIND]).toBe(
      ScrupleTradeReviewCompactPreview,
    );
  });
});

describe("Mostro events render as before (unknown-kind fallback)", () => {
  it.each([
    ["rating (38384)", mostroRating, "Trade Receipt / Rating"],
    ["info (38385)", mostroInfo, "Trade Review / Instance Info"],
  ] as const)("%s", (_name, make, label) => {
    const e = make();
    // A label true for Scruple and Mostro alike, never a Scruple-only name.
    expect(feed(e)).toContain(`>${label}<`);
    expect(feed(e)).not.toMatch(/>Scruple Trade (Receipt|Review)</);
    const fallback = inStore(<DefaultKindRenderer event={e} depth={0} />);
    expect(feed(e)).toBe(fallback);
    expect(detail(e)).toBe(fallback);
    expect(compact(e)).toBe(inStore(<DefaultCompactPreview event={e} />));
    for (const html of [feed(e), detail(e), compact(e)]) {
      // The footer names the kind from EVENT_KINDS with a label true for
      // both users of the number; the body is the plain fallback.
      expect(html).not.toMatch(
        /Trade completed|(Positive|Neutral|Negative) review|Dispute|Invalid Scruple|sats\/XSL/,
      );
    }
  });
});

describe("receipt", () => {
  it("feed row: check, Trade completed, counterparty, rate; no ids or client", () => {
    const html = body(feed(receipt()));
    expect(html).toContain("lucide-check");
    expect(html).toContain("Trade completed");
    expect(html).toContain("@ 9,999 sats/XSL");
    expect(html).not.toContain(ORDER_ID);
    expect(html).not.toContain(TRADE_ID);
    expect(html).not.toContain("scruple-talk");
    expect(html).not.toMatch(/reported by/i);
  });

  it("an unknown outcome shows as inert text", () => {
    const html = feed(receipt([["outcome", "refunded"]]));
    expect(html).toContain("refunded");
    expect(html).not.toContain("Trade completed");
  });

  it("compact row is one line with outcome and rate", () => {
    const html = compact(receipt());
    expectOneLine(html);
    expect(html).toContain("Trade completed");
    expect(html).toContain("@ 9,999 sats/XSL");
    expect(html).not.toContain(ORDER_ID);
  });

  it("detail: ids, rate, outcome, client and both caveats", () => {
    const html = detail(receipt());
    expect(html).toContain("Reported by");
    expect(html).toContain("Counterparty");
    expect(html).toContain(TRADE_ID);
    expect(html).toContain(ORDER_ID);
    expect(html).toContain("9,999 sats/XSL");
    expect(html).toContain("completed");
    expect(html).toContain("scruple-talk");
    expect(html).toContain("Reported by one party.");
    expect(html).toContain("does not check either side or contact anyone");
    expect(html).toContain("Receipts carry no amounts, only the rate.");
  });

  it("a receipt without p is invalid, with no rate shown", () => {
    const e = sign(
      SCRUPLE_TRADE_RECEIPT_KIND,
      RECEIPT_TAGS.filter((t) => t[0] !== "p"),
    );
    const html = feed(e);
    expect(html).toContain("Invalid Scruple receipt");
    expect(html).not.toContain("sats/XSL");
  });
});

describe("review", () => {
  it.each([
    ["positive", "Positive review", "lucide-thumbs-up", "text-success"],
    ["neutral", "Neutral review", "lucide-minus", "text-muted-foreground"],
    ["negative", "Negative review", "lucide-thumbs-down", "text-destructive"],
  ])("%s: mark, word and comment", (rating, word, icon, color) => {
    const html = body(feed(review([["rating", rating]])));
    expect(html).toContain(word);
    expect(html).toContain(icon);
    expect(html).toContain(color);
    expect(html).toContain("smooth trade");
  });

  it("a dispute is marked distinctly", () => {
    const html = feed(
      review(
        [
          ["rating", "negative"],
          ["kind_type", "dispute"],
        ],
        "never paid",
      ),
    );
    expect(html).toContain("Dispute");
    expect(html).toContain("lucide-triangle-alert");
    expect(html).toContain("never paid");
    expect(html).not.toContain("Negative review");
  });

  it("t tags appear only in the detail view", () => {
    for (const html of [body(feed(review())), compact(review())]) {
      expect(html).not.toMatch(/>fast<|>smooth</);
    }
    const d = detail(review());
    expect(d).toMatch(/>fast</);
    expect(d).toMatch(/>smooth</);
  });

  it("t tags are inert labels, never links", () => {
    const d = detail(review());
    // Nothing in the detail view is an anchor; a tag wrapped in one fails.
    expect(d).not.toMatch(/<a[\s>]/);
    expect(d).not.toMatch(/href="[^"]*(fast|smooth)/);
  });

  it("compact row is one line", () => {
    const html = compact(review([], "a long comment ".repeat(40)));
    expectOneLine(html);
    expect(html).toContain("Review");
    expect(compact(review([["kind_type", "dispute"]]))).toContain("Dispute");
  });

  it("detail: reviewer, target, trade id, rating, type, client, caveat", () => {
    const html = detail(review());
    expect(html).toContain("Reviewer");
    expect(html).toContain(TRADE_ID);
    expect(html).toContain("positive");
    expect(html).toContain("review");
    expect(html).toContain("scruple-talk");
    expect(html).toContain(
      "Anyone can publish a review about anyone. Grimoire does not check that a trade took place, so this is not a reputation score.",
    );
  });

  it("makes no trust claims anywhere", () => {
    for (const e of [review(), review([["kind_type", "dispute"]]), receipt()])
      for (const html of [feed(e), compact(e), detail(e)])
        // The caveat says "not a reputation score"; nothing else may.
        expect(html.replace("not a reputation score", "")).not.toMatch(
          /verified|score|stars?\b|trust|reputation/i,
        );
  });

  it("unknown rating and type render as inert text", () => {
    const html = feed(
      review([
        ["rating", "stellar"],
        ["kind_type", "appeal"],
      ]),
    );
    expect(html).toContain("stellar appeal");
    expect(html).toContain("lucide-circle-question-mark");
  });
});

describe("hostile strings render inert", () => {
  const hostileReview = review(
    [
      ["d", '"><script>alert(3)</script>'],
      ["client", '<img src=x onerror="alert(1)">'],
      ["rating", "<script>alert(5)</script>"],
      ["kind_type", '<a href="https://evil.example">x</a>'],
      ["t", '<a href="https://evil.example">t</a>'],
    ],
    HOSTILE,
  );
  const hostileReceipt = receipt([
    ["d", '"><script>alert(3)</script>'],
    ["outcome", '<img src=x onerror="alert(6)">'],
    ["client", '<a href="https://evil.example">c</a>'],
    ["order", "<script>alert(7)</script>"],
  ]);

  it.each([
    ["review feed", () => feed(hostileReview)],
    ["review compact", () => compact(hostileReview)],
    ["review detail", () => detail(hostileReview)],
    ["receipt feed", () => feed(hostileReceipt)],
    ["receipt compact", () => compact(hostileReceipt)],
    ["receipt detail", () => detail(hostileReceipt)],
  ])("%s", (_name, render) => {
    expectInert(render());
  });
});
