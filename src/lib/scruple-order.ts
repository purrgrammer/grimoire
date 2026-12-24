import { getOrComputeCachedValue } from "applesauce-core/helpers";

import { P2P_ORDER_KIND } from "@/constants/kinds";
import { GRAINS_PER_XSL } from "@/lib/scruple-tip";
import type { NostrEvent } from "@/types/nostr";

/**
 * Scruple P2P orders: kind 38383 with Scruple's own tag schema.
 *
 * NIP-69 owns kind 38383 (`k`, `f`, `s`, `amt`, `fa`, …). Scruple Talk
 * publishes its XSL/BTC orderbook on the same kind with different tags,
 * from `buildTradeOrderTemplate` in scruple-talk
 * `packages/shared/src/trade.ts`:
 *
 *   ["-"]                          NIP-70 protected; ignored here
 *   ["d", "<order id>"]            ^[a-zA-Z0-9._:-]{1,128}$
 *   ["side", "buy" | "sell"]
 *   ["status", "open" | "paused" | "filled" | "cancelled"]
 *   ["min_grains", "<int>"], ["max_grains", "<int>"]   max >= min
 *   ["sats_per_xsl", "<int>"]      satoshis per 1 XSL (1e8 grains)
 *   ["btc_rail", "btc-onchain" | "btc-lightning"]      one or more
 *   ["xsl_rail", "xsl-l1" | "xsl-ecash"]               one or more
 *   ["expires_at", "<unix s>"]     optional
 *   ["client", "scruple-talk"]
 *   content                        free-text notes
 *
 * Our reading, not the spec's words: `side` is the maker's side of XSL, so
 * `buy` means the maker buys XSL and pays BTC.
 *
 * Validation is lax, like the tips: an order is `valid` when side, status,
 * the grain bounds and the rate parse. The order id regex and the rails are
 * not required to render. Unknown statuses and rails are kept as inert text
 * for display, flagged as unknown, and never acted on. Amounts are BigInt,
 * numbers are bounded before they are parsed, and nothing here throws.
 */

export const SCRUPLE_ORDER_SIDES = ["buy", "sell"] as const;
export type ScrupleOrderSide = (typeof SCRUPLE_ORDER_SIDES)[number];

export const SCRUPLE_ORDER_STATUSES = [
  "open",
  "paused",
  "filled",
  "cancelled",
] as const;
export type KnownScrupleOrderStatus = (typeof SCRUPLE_ORDER_STATUSES)[number];

export const BTC_RAILS = ["btc-onchain", "btc-lightning"] as const;
export const XSL_RAILS = ["xsl-l1", "xsl-ecash"] as const;

/** Longest decimal integer accepted (u64 fits in 20 digits). */
export const MAX_DIGITS = 20;
/** Most rails of one kind kept. (Ours, not the spec's.) */
export const MAX_RAILS = 8;
/** Longest untrusted short string kept (status, rail, client, id). */
export const MAX_TAG_TEXT = 128;
export const ORDER_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

const DECIMAL_RE = /^[0-9]{1,20}$/;

export interface ScrupleRail {
  /** The tag value as published, clipped. Display as inert text. */
  value: string;
  /** True when it is one of the rails Scruple Talk defines. */
  known: boolean;
}

export interface ValidScrupleOrder {
  status: "valid";
  side: ScrupleOrderSide;
  /** The maker's published status. `known` is false for an unlisted one. */
  orderStatus: string;
  orderStatusKnown: boolean;
  minGrains: bigint;
  maxGrains: bigint;
  satsPerXsl: bigint;
  /** Total sats for `minGrains` and `maxGrains`, rounded half up. */
  minSats: bigint;
  maxSats: bigint;
  btcRails: ScrupleRail[];
  xslRails: ScrupleRail[];
  /** The `d` tag, clipped; `orderIdValid` says whether it matches the regex. */
  orderId?: string;
  orderIdValid: boolean;
  expiresAt?: number;
  client?: string;
  notes: string;
}

export interface InvalidScrupleOrder {
  status: "invalid";
  reason: string;
}

export type ScrupleOrder = ValidScrupleOrder | InvalidScrupleOrder;

export function tagsOf(event: NostrEvent): unknown[] {
  return Array.isArray(event?.tags) ? event.tags : [];
}

export function isStringTag(tag: unknown): tag is string[] {
  return (
    Array.isArray(tag) &&
    typeof tag[0] === "string" &&
    typeof tag[1] === "string"
  );
}

/** The first tag with this name and a string value. Duplicates are ignored. */
export function first(event: NostrEvent, name: string): string | undefined {
  for (const tag of tagsOf(event)) {
    if (isStringTag(tag) && tag[0] === name) return tag[1];
  }
  return undefined;
}

export function hasTag(event: NostrEvent, name: string): boolean {
  return tagsOf(event).some((tag) => Array.isArray(tag) && tag[0] === name);
}

/**
 * True for a kind-38383 event in Scruple's schema: a `side` and a
 * `sats_per_xsl` tag and no NIP-69 `k` tag. Decided by tags, never by the
 * `client` tag. Everything else stays on the NIP-69 path.
 */
export function isScrupleOrder(event: NostrEvent): boolean {
  try {
    return (
      event?.kind === P2P_ORDER_KIND &&
      hasTag(event, "side") &&
      hasTag(event, "sats_per_xsl") &&
      !hasTag(event, "k")
    );
  } catch {
    return false;
  }
}

/** A decimal string with at most 20 digits, as BigInt. No sign, no exponent. */
export function parseUint(value: string | undefined): bigint | undefined {
  if (value === undefined || !DECIMAL_RE.test(value)) return undefined;
  return BigInt(value);
}

export function clip(value: string): string {
  return value.length > MAX_TAG_TEXT ? value.slice(0, MAX_TAG_TEXT) : value;
}

function rails(
  event: NostrEvent,
  name: string,
  known: readonly string[],
): ScrupleRail[] {
  const out: ScrupleRail[] = [];
  const seen = new Set<string>();
  for (const tag of tagsOf(event)) {
    if (out.length >= MAX_RAILS) break;
    if (!isStringTag(tag) || tag[0] !== name) continue;
    const value = clip(tag[1]);
    if (value.length === 0 || seen.has(value)) continue;
    seen.add(value);
    out.push({ value, known: known.includes(value) });
  }
  return out;
}

/**
 * Total sats for `grains` at `satsPerXsl`: grains * rate / 1e8, rounded half
 * up. BigInt throughout, as scruple-talk does it.
 */
export function grainsToSats(grains: bigint, satsPerXsl: bigint): bigint {
  return (grains * satsPerXsl + GRAINS_PER_XSL / 2n) / GRAINS_PER_XSL;
}

const invalid = (reason: string): InvalidScrupleOrder => ({
  status: "invalid",
  reason,
});

/**
 * Parse a Scruple order. Pure and uncached; renderers use
 * {@link getScrupleOrder}. Never throws.
 */
export function parseScrupleOrder(event: NostrEvent): ScrupleOrder {
  try {
    if (!isScrupleOrder(event)) return invalid("not a Scruple order");

    const side = first(event, "side");
    if (!SCRUPLE_ORDER_SIDES.includes(side as ScrupleOrderSide))
      return invalid("unknown side");

    const rawStatus = first(event, "status");
    if (!rawStatus) return invalid("missing status");

    const minGrains = parseUint(first(event, "min_grains"));
    if (minGrains === undefined || minGrains <= 0n)
      return invalid("bad min_grains");
    const maxGrains = parseUint(first(event, "max_grains"));
    if (maxGrains === undefined || maxGrains <= 0n)
      return invalid("bad max_grains");
    if (maxGrains < minGrains) return invalid("max_grains below min_grains");

    const satsPerXsl = parseUint(first(event, "sats_per_xsl"));
    if (satsPerXsl === undefined || satsPerXsl <= 0n)
      return invalid("bad sats_per_xsl");

    const rawId = first(event, "d");
    const expires = parseUint(first(event, "expires_at"));
    const client = first(event, "client");
    const orderStatus = clip(rawStatus);

    return {
      status: "valid",
      side: side as ScrupleOrderSide,
      orderStatus,
      orderStatusKnown: SCRUPLE_ORDER_STATUSES.includes(
        orderStatus as KnownScrupleOrderStatus,
      ),
      minGrains,
      maxGrains,
      satsPerXsl,
      minSats: grainsToSats(minGrains, satsPerXsl),
      maxSats: grainsToSats(maxGrains, satsPerXsl),
      btcRails: rails(event, "btc_rail", BTC_RAILS),
      xslRails: rails(event, "xsl_rail", XSL_RAILS),
      orderId: rawId === undefined ? undefined : clip(rawId),
      orderIdValid: rawId !== undefined && ORDER_ID_RE.test(rawId),
      // Unix seconds past 2^53 are not a date anyone means.
      expiresAt:
        expires !== undefined && expires <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(expires)
          : undefined,
      client: client ? clip(client) : undefined,
      notes: typeof event.content === "string" ? event.content : "",
    };
  } catch {
    return invalid("malformed order event");
  }
}

const ScrupleOrderSymbol = Symbol("scrupleOrder");

/**
 * {@link parseScrupleOrder}, computed once per event object with applesauce's
 * per-event cache. An object the cache cannot be written to is parsed every
 * time instead of throwing.
 */
export function getScrupleOrder(event: NostrEvent): ScrupleOrder {
  if (
    typeof event !== "object" ||
    event === null ||
    !Object.isExtensible(event)
  )
    return parseScrupleOrder(event);
  return getOrComputeCachedValue(event, ScrupleOrderSymbol, () =>
    parseScrupleOrder(event),
  );
}

/** Plain labels for the rails Scruple Talk defines. */
export const RAIL_LABELS: Record<string, string> = {
  "btc-onchain": "On-chain",
  "btc-lightning": "Lightning",
  "xsl-l1": "L1",
  "xsl-ecash": "eCash",
};

/** True when `expiresAt` is at or before `nowSeconds`. */
export function isOrderExpired(
  order: ValidScrupleOrder,
  nowSeconds: number,
): boolean {
  return order.expiresAt !== undefined && order.expiresAt <= nowSeconds;
}
