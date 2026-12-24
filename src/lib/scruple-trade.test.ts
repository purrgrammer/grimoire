import { describe, expect, it, vi } from "vitest";

import {
  MAX_REVIEW_TAGS,
  getScrupleReceipt,
  getScrupleReview,
  isScrupleReceipt,
  isScrupleReview,
  parseScrupleReceipt,
  parseScrupleReview,
  type ScrupleReceipt,
  type ScrupleReview,
  type ValidScrupleReceipt,
  type ValidScrupleReview,
} from "./scruple-trade";
import type { NostrEvent } from "@/types/nostr";

const ALICE = "a".repeat(64);
const BOB = "b".repeat(64);

/** Tags in the shape `buildTradeReceiptTemplate` produces. */
const RECEIPT_TAGS = [
  ["-"],
  ["d", "trd_mxw4lpz1_abc123"],
  ["p", BOB],
  ["order", "ord_mxw4lpz1_a783b5360323"],
  ["rate", "9999"],
  ["outcome", "completed"],
  ["client", "scruple-talk"],
];

/** Tags in the shape `buildTradeReviewTemplate` produces. */
const REVIEW_TAGS = [
  ["-"],
  ["d", "trd_mxw4lpz1_abc123"],
  ["p", BOB],
  ["rating", "positive"],
  ["kind_type", "review"],
  ["t", "fast"],
  ["t", "smooth"],
  ["client", "scruple-talk"],
];

function ev(kind: number, tags: unknown[], content = ""): NostrEvent {
  return {
    id: "0".repeat(64),
    pubkey: ALICE,
    created_at: 1_798_042_163,
    kind,
    tags: tags as string[][],
    content,
    sig: "0".repeat(128),
  };
}

/** Base tags with overrides by name; `null` drops the tag. */
function withTags(
  base: string[][],
  over: Record<string, string | null>,
  extra: string[][] = [],
): string[][] {
  const out = base
    .filter((t) => !(t[0] in over) || over[t[0]] !== null)
    .map((t) => (t[0] in over ? [t[0], over[t[0]] as string] : t));
  return [...out, ...extra];
}

const receipt = (over: Record<string, string | null> = {}, extra = []) =>
  ev(38384, withTags(RECEIPT_TAGS, over, extra));
const review = (
  over: Record<string, string | null> = {},
  extra: string[][] = [],
  content = "smooth trade",
) => ev(38385, withTags(REVIEW_TAGS, over, extra), content);

/** Mostro user rating, kind 38384 (SEPARATE_EVENT_KINDS_SPEC.md). */
const MOSTRO_RATING: NostrEvent = ev(38384, [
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
const MOSTRO_INFO: NostrEvent = ev(38385, [
  ["d", ALICE],
  ["mostro_version", "0.12.8"],
  ["mostro_commit_hash", "1a2b3c"],
  ["max_order_amount", "1000000"],
  ["min_order_amount", "100"],
  ["expiration_hours", "24"],
  ["expiration_seconds", "900"],
  ["fee", "0.006"],
  ["pow", "0"],
  ["hold_invoice_expiration_window", "120"],
  ["hold_invoice_cltv_delta", "144"],
  ["invoice_expiration_window", "120"],
  ["y", "mostro"],
  ["z", "info"],
]);

function validReceipt(r: ScrupleReceipt): ValidScrupleReceipt {
  if (r.status !== "valid") throw new Error(`expected valid: ${r.reason}`);
  return r;
}
function validReview(r: ScrupleReview): ValidScrupleReview {
  if (r.status !== "valid") throw new Error(`expected valid: ${r.reason}`);
  return r;
}

describe("discriminators", () => {
  it("a Scruple receipt and review are recognized", () => {
    expect(isScrupleReceipt(receipt())).toBe(true);
    expect(isScrupleReview(review())).toBe(true);
  });

  it("Mostro's rating (38384) and info (38385) are not Scruple events", () => {
    expect(isScrupleReceipt(MOSTRO_RATING)).toBe(false);
    expect(isScrupleReview(MOSTRO_INFO)).toBe(false);
    expect(parseScrupleReceipt(MOSTRO_RATING).status).toBe("invalid");
    expect(parseScrupleReview(MOSTRO_INFO).status).toBe("invalid");
  });

  it("a receipt needs order, rate and outcome, and no z tag", () => {
    expect(isScrupleReceipt(receipt({ order: null }))).toBe(false);
    expect(isScrupleReceipt(receipt({ rate: null }))).toBe(false);
    expect(isScrupleReceipt(receipt({ outcome: null }))).toBe(false);
    expect(isScrupleReceipt(receipt({}, [["z", "rating"]] as never))).toBe(
      false,
    );
  });

  it("a review needs rating with a known value or kind_type, and no Mostro tag", () => {
    expect(isScrupleReview(review({ rating: null }))).toBe(false);
    expect(isScrupleReview(review({ kind_type: null }))).toBe(true);
    expect(isScrupleReview(review({ rating: "great", kind_type: null }))).toBe(
      false,
    );
    expect(isScrupleReview(review({ rating: "great" }))).toBe(true);
    expect(isScrupleReview(review({}, [["z", "info"]]))).toBe(false);
    expect(isScrupleReview(review({}, [["mostro_version", "1"]]))).toBe(false);
  });

  it("the kinds must match", () => {
    expect(isScrupleReceipt({ ...receipt(), kind: 38385 })).toBe(false);
    expect(isScrupleReview({ ...review(), kind: 38384 })).toBe(false);
  });
});

describe("parseScrupleReceipt", () => {
  it("parses the template-shaped receipt", () => {
    const r = validReceipt(parseScrupleReceipt(receipt()));
    expect(r.counterparty).toBe(BOB);
    expect(r.tradeId).toBe("trd_mxw4lpz1_abc123");
    expect(r.tradeIdValid).toBe(true);
    expect(r.orderId).toBe("ord_mxw4lpz1_a783b5360323");
    expect(r.orderIdValid).toBe(true);
    expect(r.rate).toBe(9999n);
    expect(r.outcome).toBe("completed");
    expect(r.outcomeKnown).toBe(true);
    expect(r.client).toBe("scruple-talk");
  });

  it("a missing or malformed p is invalid", () => {
    expect(parseScrupleReceipt(receipt({ p: null }))).toEqual({
      status: "invalid",
      reason: "missing counterparty",
    });
    expect(parseScrupleReceipt(receipt({ p: "xyz" })).status).toBe("invalid");
  });

  it.each(["abc", "1e9", "-5", "9".repeat(40), "0", "", " 5", "5.0"])(
    "rate %j is invalid",
    (rate) => {
      expect(parseScrupleReceipt(receipt({ rate }))).toEqual({
        status: "invalid",
        reason: "bad rate",
      });
    },
  );

  it("keeps a rate beyond 2^53 exactly as BigInt", () => {
    const big = "18014398509481985"; // 2^54 + 1
    expect(validReceipt(parseScrupleReceipt(receipt({ rate: big }))).rate).toBe(
      18014398509481985n,
    );
  });

  it("an unknown outcome is kept as text, flagged unknown", () => {
    const r = validReceipt(
      parseScrupleReceipt(receipt({ outcome: "refunded" })),
    );
    expect(r.outcome).toBe("refunded");
    expect(r.outcomeKnown).toBe(false);
  });

  it("first tag wins on duplicates", () => {
    const r = validReceipt(
      parseScrupleReceipt(
        receipt({}, [
          ["rate", "1"],
          ["p", ALICE],
          ["outcome", "x"],
        ] as never),
      ),
    );
    expect(r.rate).toBe(9999n);
    expect(r.counterparty).toBe(BOB);
    expect(r.outcome).toBe("completed");
  });

  it("clips long ids and strings and flags a bad id", () => {
    const long = "x".repeat(500);
    const r = validReceipt(
      parseScrupleReceipt(
        receipt({ d: long, order: "<b>", client: long, outcome: long }),
      ),
    );
    expect(r.tradeId).toHaveLength(128);
    expect(r.tradeIdValid).toBe(false);
    expect(r.orderId).toBe("<b>");
    expect(r.orderIdValid).toBe(false);
    expect(r.client!.length).toBeLessThanOrEqual(128);
    expect(r.outcome.length).toBeLessThanOrEqual(128);
  });
});

describe("parseScrupleReview", () => {
  it("parses a positive review with tags and comment", () => {
    const r = validReview(parseScrupleReview(review()));
    expect(r.target).toBe(BOB);
    expect(r.tradeId).toBe("trd_mxw4lpz1_abc123");
    expect(r.rating).toBe("positive");
    expect(r.ratingKnown).toBe(true);
    expect(r.reviewType).toBe("review");
    expect(r.reviewTypeKnown).toBe(true);
    expect(r.tags).toEqual(["fast", "smooth"]);
    expect(r.comment).toBe("smooth trade");
    expect(r.client).toBe("scruple-talk");
  });

  it("parses a dispute with a negative rating", () => {
    const r = validReview(
      parseScrupleReview(
        review({ rating: "negative", kind_type: "dispute" }, [], "never paid"),
      ),
    );
    expect(r.rating).toBe("negative");
    expect(r.reviewType).toBe("dispute");
    expect(r.comment).toBe("never paid");
  });

  it("kind_type defaults to review", () => {
    const r = validReview(parseScrupleReview(review({ kind_type: null })));
    expect(r.reviewType).toBe("review");
    expect(r.reviewTypeKnown).toBe(true);
  });

  it("unknown rating and kind_type are kept as text, flagged unknown", () => {
    const r = validReview(
      parseScrupleReview(review({ rating: "stellar", kind_type: "appeal" })),
    );
    expect(r.rating).toBe("stellar");
    expect(r.ratingKnown).toBe(false);
    expect(r.reviewType).toBe("appeal");
    expect(r.reviewTypeKnown).toBe(false);
  });

  it("a missing p is invalid", () => {
    expect(parseScrupleReview(review({ p: null }))).toEqual({
      status: "invalid",
      reason: "missing target",
    });
  });

  it("t tags are lowercased, filtered, deduplicated and capped", () => {
    const extra = [
      ["t", "FAST"],
      ["t", "Clear"],
      ["t", "has space"],
      ["t", "-leading"],
      ["t", "<script>"],
      ["t", "a".repeat(33)],
      ["t", "a".repeat(32)],
      ...Array.from({ length: 20 }, (_, i) => ["t", `tag${i}`]),
    ];
    const r = validReview(parseScrupleReview(review({}, extra)));
    expect(r.tags).toHaveLength(MAX_REVIEW_TAGS);
    expect(r.tags.slice(0, 4)).toEqual([
      "fast",
      "smooth",
      "clear",
      "a".repeat(32),
    ]);
    for (const t of r.tags) expect(t).toMatch(/^[a-z0-9][a-z0-9_-]{0,31}$/);
  });

  it("first tag wins on duplicates", () => {
    const r = validReview(
      parseScrupleReview(
        review({}, [
          ["rating", "negative"],
          ["kind_type", "dispute"],
          ["p", ALICE],
        ]),
      ),
    );
    expect(r.rating).toBe("positive");
    expect(r.reviewType).toBe("review");
    expect(r.target).toBe(BOB);
  });

  it("clips a huge comment", () => {
    const r = validReview(
      parseScrupleReview(review({}, [], "x".repeat(50_000))),
    );
    expect(r.comment.length).toBeLessThanOrEqual(4096);
  });
});

describe("never throws", () => {
  it("on malformed shapes", () => {
    const shapes = [
      null,
      undefined,
      {},
      { kind: 38384 },
      { kind: 38385, tags: "nope" },
      { kind: 38384, tags: [null, 5, ["order"], ["rate", 7], ["outcome"]] },
      { kind: 38385, tags: [["rating", {}], ["kind_type"]] },
    ];
    for (const s of shapes) {
      const e = s as unknown as NostrEvent;
      expect(() => parseScrupleReceipt(e)).not.toThrow();
      expect(() => parseScrupleReview(e)).not.toThrow();
      expect(() => getScrupleReceipt(e)).not.toThrow();
      expect(() => getScrupleReview(e)).not.toThrow();
      expect(() => isScrupleReceipt(e)).not.toThrow();
      expect(() => isScrupleReview(e)).not.toThrow();
    }
  });

  it("on random tags (seeded fuzz)", () => {
    let seed = 0x38384;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    const names = [
      "d",
      "p",
      "order",
      "rate",
      "outcome",
      "rating",
      "kind_type",
      "t",
      "z",
      "mostro_version",
      "client",
    ];
    const values = [
      BOB,
      "completed",
      "positive",
      "neutral",
      "negative",
      "dispute",
      "1",
      "0",
      "-1",
      "1e9",
      "9".repeat(40),
      "",
      "\u0000",
      "<script>",
      "FAST",
    ];
    for (let i = 0; i < 5_000; i++) {
      const tags: string[][] = [];
      const n = rand() % 14;
      for (let j = 0; j < n; j++)
        tags.push([
          names[rand() % names.length],
          values[rand() % values.length],
        ]);
      const content = values[rand() % values.length];
      const a = parseScrupleReceipt(ev(38384, tags, content));
      const b = parseScrupleReview(ev(38385, tags, content));
      expect(["valid", "invalid"]).toContain(a.status);
      expect(["valid", "invalid"]).toContain(b.status);
      if (a.status === "valid") expect(a.rate > 0n).toBe(true);
      if (b.status === "valid") {
        expect(b.tags.length).toBeLessThanOrEqual(MAX_REVIEW_TAGS);
        expect(b.target).toMatch(/^[0-9a-f]{64}$/);
      }
    }
  }, 30_000);
});

describe("per-event cache", () => {
  function tracked(e: NostrEvent) {
    const spy = vi.fn(() => e.tags);
    const obj = Object.defineProperty({ ...e }, "tags", {
      get: spy,
      enumerable: true,
    }) as NostrEvent;
    return { obj, spy };
  }

  it.each([
    ["receipt", receipt(), getScrupleReceipt],
    ["review", review(), getScrupleReview],
  ] as const)("%s: same object, parsed once", (_n, e, get) => {
    const { obj, spy } = tracked(e);
    const a = get(obj);
    const reads = spy.mock.calls.length;
    expect(reads).toBeGreaterThan(0);
    expect(get(obj)).toBe(a);
    expect(spy.mock.calls.length).toBe(reads);
  });

  it("a frozen event is parsed without throwing", () => {
    expect(getScrupleReceipt(Object.freeze(receipt())).status).toBe("valid");
    expect(getScrupleReview(Object.freeze(review())).status).toBe("valid");
  });
});
