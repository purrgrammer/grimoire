import { getOrComputeCachedValue } from "applesauce-core/helpers";

import {
  SCRUPLE_TRADE_RECEIPT_KIND,
  SCRUPLE_TRADE_REVIEW_KIND,
} from "@/constants/kinds";
import {
  ORDER_ID_RE,
  clip,
  first,
  hasTag,
  isStringTag,
  parseUint,
  tagsOf,
} from "@/lib/scruple-order";
import type { NostrEvent } from "@/types/nostr";

/**
 * Scruple Talk trade receipts (kind 38384) and reviews/disputes (kind 38385),
 * from `buildTradeReceiptTemplate` and `buildTradeReviewTemplate` in
 * scruple-talk `packages/shared/src/trade.ts`. Both are NIP-70 protected and
 * addressable.
 *
 * Receipt, 38384. The author is one party of the trade; `p` is the other.
 * It never carries amounts, sat totals, addresses or txids.
 *
 *   ["-"]                          ignored
 *   ["d", "<trade id>"]            ^[a-zA-Z0-9._:-]{1,128}$
 *   ["p", "<counterparty hex>"]
 *   ["order", "<order id>"]        the `d` of a kind-38383 order
 *   ["rate", "<int>"]              sats per 1 XSL, positive
 *   ["outcome", "completed"]       the only outcome defined
 *   ["client", "scruple-talk"]
 *   content ""
 *
 * Review or dispute, 38385.
 *
 *   ["-"], ["d", "<trade id>"]
 *   ["p", "<target hex>"]          the person reviewed
 *   ["rating", "positive" | "neutral" | "negative"]
 *   ["kind_type", "review" | "dispute"]   absent means review
 *   ["t", "<tag>"]*                ^[a-z0-9][a-z0-9_-]{0,31}$
 *   ["client", "scruple-talk"]
 *   content                        free-text comment, untrusted
 *
 * THE KIND COLLISION. Mostro uses 38384 for a user rating (`d` = pubkey,
 * `total_reviews`, `total_rating`, …, `y`=mostro, `z`=rating) and 38385 for
 * instance info (`mostro_version`, `fee`, …, `z`=info). We decide by tags,
 * never by `client`:
 *
 *   38384 is a Scruple receipt iff it has `order`, `rate` and `outcome`
 *   tags and no `z` tag.
 *   38385 is a Scruple review iff it has a `rating` tag, and either a
 *   `kind_type` tag or a rating of positive/neutral/negative, and no `z`
 *   or `mostro_version` tag.
 *
 * Anything else is not ours and renders exactly as before (the unknown-kind
 * fallback).
 *
 * Validation is lax: well-formed enough to show, no trust claims. A
 * recognized event is `valid` when `p` is 64 hex and, for a receipt, the
 * rate parses. Unknown outcome, rating and kind_type values are kept as
 * clipped inert text with `known: false`. The first tag of a name wins.
 * Nothing here throws.
 */

export const RECEIPT_OUTCOMES = ["completed"] as const;
export const REVIEW_RATINGS = ["positive", "neutral", "negative"] as const;
export type KnownReviewRating = (typeof REVIEW_RATINGS)[number];
export const REVIEW_TYPES = ["review", "dispute"] as const;

/** Most `t` tags kept on a review. (Ours, not the spec's.) */
export const MAX_REVIEW_TAGS = 8;
/** Longest comment kept, in UTF-16 units. (Ours.) */
export const MAX_COMMENT = 4096;

const HEX64_RE = /^[0-9a-f]{64}$/i;
const REVIEW_TAG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export interface ValidScrupleReceipt {
  status: "valid";
  /** The other party, lowercase hex. */
  counterparty: string;
  tradeId?: string;
  tradeIdValid: boolean;
  orderId: string;
  orderIdValid: boolean;
  /** Sats per 1 XSL. */
  rate: bigint;
  outcome: string;
  outcomeKnown: boolean;
  client?: string;
}

export interface ValidScrupleReview {
  status: "valid";
  /** The person reviewed, lowercase hex. */
  target: string;
  tradeId?: string;
  tradeIdValid: boolean;
  rating: string;
  ratingKnown: boolean;
  /** "review", "dispute", or an unknown value as text. */
  reviewType: string;
  reviewTypeKnown: boolean;
  /** Lowercased, regex-filtered, deduplicated, at most 8. */
  tags: string[];
  comment: string;
  client?: string;
}

export interface InvalidScrupleTrade {
  status: "invalid";
  reason: string;
}

export type ScrupleReceipt = ValidScrupleReceipt | InvalidScrupleTrade;
export type ScrupleReview = ValidScrupleReview | InvalidScrupleTrade;

const invalid = (reason: string): InvalidScrupleTrade => ({
  status: "invalid",
  reason,
});

/** See the module header for the rule. */
export function isScrupleReceipt(event: NostrEvent): boolean {
  try {
    return (
      event?.kind === SCRUPLE_TRADE_RECEIPT_KIND &&
      hasTag(event, "order") &&
      hasTag(event, "rate") &&
      hasTag(event, "outcome") &&
      !hasTag(event, "z")
    );
  } catch {
    return false;
  }
}

/** See the module header for the rule. */
export function isScrupleReview(event: NostrEvent): boolean {
  try {
    if (event?.kind !== SCRUPLE_TRADE_REVIEW_KIND) return false;
    if (hasTag(event, "z") || hasTag(event, "mostro_version")) return false;
    if (!hasTag(event, "rating")) return false;
    const rating = first(event, "rating");
    return (
      hasTag(event, "kind_type") ||
      REVIEW_RATINGS.includes(rating as KnownReviewRating)
    );
  } catch {
    return false;
  }
}

function pubkey(event: NostrEvent): string | undefined {
  const p = first(event, "p");
  return p !== undefined && HEX64_RE.test(p) ? p.toLowerCase() : undefined;
}

function tradeId(event: NostrEvent) {
  const raw = first(event, "d");
  return {
    tradeId: raw === undefined ? undefined : clip(raw),
    tradeIdValid: raw !== undefined && ORDER_ID_RE.test(raw),
  };
}

function client(event: NostrEvent): string | undefined {
  const c = first(event, "client");
  return c ? clip(c) : undefined;
}

function reviewTags(event: NostrEvent): string[] {
  const out: string[] = [];
  for (const tag of tagsOf(event)) {
    if (out.length >= MAX_REVIEW_TAGS) break;
    if (!isStringTag(tag) || tag[0] !== "t") continue;
    // Length-check before lowercasing so a huge value costs nothing.
    if (tag[1].length > 32) continue;
    const value = tag[1].toLowerCase();
    if (!REVIEW_TAG_RE.test(value) || out.includes(value)) continue;
    out.push(value);
  }
  return out;
}

/** Pure and uncached; renderers use {@link getScrupleReceipt}. Never throws. */
export function parseScrupleReceipt(event: NostrEvent): ScrupleReceipt {
  try {
    if (!isScrupleReceipt(event)) return invalid("not a Scruple receipt");
    const counterparty = pubkey(event);
    if (!counterparty) return invalid("missing counterparty");
    const rate = parseUint(first(event, "rate"));
    if (rate === undefined || rate <= 0n) return invalid("bad rate");
    const rawOrder = first(event, "order") ?? "";
    const rawOutcome = first(event, "outcome") ?? "";
    if (!rawOutcome) return invalid("missing outcome");
    const outcome = clip(rawOutcome);
    return {
      status: "valid",
      counterparty,
      ...tradeId(event),
      orderId: clip(rawOrder),
      orderIdValid: ORDER_ID_RE.test(rawOrder),
      rate,
      outcome,
      outcomeKnown: (RECEIPT_OUTCOMES as readonly string[]).includes(outcome),
      client: client(event),
    };
  } catch {
    return invalid("malformed receipt event");
  }
}

/** Pure and uncached; renderers use {@link getScrupleReview}. Never throws. */
export function parseScrupleReview(event: NostrEvent): ScrupleReview {
  try {
    if (!isScrupleReview(event)) return invalid("not a Scruple review");
    const target = pubkey(event);
    if (!target) return invalid("missing target");
    const rawRating = first(event, "rating");
    if (!rawRating) return invalid("missing rating");
    const rating = clip(rawRating);
    const reviewType = clip(first(event, "kind_type") || "review");
    const content = typeof event.content === "string" ? event.content : "";
    return {
      status: "valid",
      target,
      ...tradeId(event),
      rating,
      ratingKnown: REVIEW_RATINGS.includes(rating as KnownReviewRating),
      reviewType,
      reviewTypeKnown: (REVIEW_TYPES as readonly string[]).includes(reviewType),
      tags: reviewTags(event),
      comment:
        content.length > MAX_COMMENT ? content.slice(0, MAX_COMMENT) : content,
      client: client(event),
    };
  } catch {
    return invalid("malformed review event");
  }
}

const ScrupleReceiptSymbol = Symbol("scrupleReceipt");
const ScrupleReviewSymbol = Symbol("scrupleReview");

function cacheable(event: NostrEvent): boolean {
  return (
    typeof event === "object" && event !== null && Object.isExtensible(event)
  );
}

/** {@link parseScrupleReceipt}, once per event object (applesauce cache). */
export function getScrupleReceipt(event: NostrEvent): ScrupleReceipt {
  if (!cacheable(event)) return parseScrupleReceipt(event);
  return getOrComputeCachedValue(event, ScrupleReceiptSymbol, () =>
    parseScrupleReceipt(event),
  );
}

/** {@link parseScrupleReview}, once per event object (applesauce cache). */
export function getScrupleReview(event: NostrEvent): ScrupleReview {
  if (!cacheable(event)) return parseScrupleReview(event);
  return getOrComputeCachedValue(event, ScrupleReviewSymbol, () =>
    parseScrupleReview(event),
  );
}
