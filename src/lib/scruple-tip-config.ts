import { getOrComputeCachedValue } from "applesauce-core/helpers";

import { SCRUPLE_TIP_CONFIG_KIND } from "@/constants/kinds";
import { isValidRelayURL, normalizeRelayURL } from "@/lib/relay-url";
import type { NostrEvent } from "@/types/nostr";

/**
 * Kind 10022: Scruple Tip Configuration (draft NIP, nostr-protocol/nips#2579,
 * Appendix A). A NIP-01 replaceable event with empty content:
 *
 *   ["pubkey", "<166 hex>"]                 exactly one; the ACTIVE 83-byte
 *                                           SQIsign key new tips lock to. Not
 *                                           the account's Nostr key.
 *   ["pubkey_prev", "<166 hex>"]            zero or more retired keys, kept so
 *                                           old tips still validate
 *   ["mint", "<64 hex fed id>", "<url>"]    one or more accepted federations;
 *                                           the gateway is https or .onion
 *   ["relay", "<wss://…>"]                  zero or more relays watched for
 *                                           kind 9322 tips
 *
 * Validation is lax: a config is `valid` when the first `pubkey` tag holds
 * 166 hex characters and at least one `mint` tag holds a 64-hex federation
 * id. Anything else unusable is skipped, never fatal. Nothing here checks a
 * key, contacts a federation or connects to a relay, and nothing throws.
 */

export const ACTIVE_KEY_HEX_LENGTH = 166;
export const FED_ID_HEX_LENGTH = 64;

/** Caps, ours and not the spec's: bound the work a hostile event can cause. */
export const MAX_PREV_KEYS = 16;
export const MAX_MINTS = 16;
export const MAX_RELAYS = 16;
/** Longest untrusted string kept, clipped before any other use. */
export const MAX_CONFIG_TEXT = 256;

const KEY_RE = /^[0-9a-fA-F]{166}$/;
const FED_ID_RE = /^[0-9a-fA-F]{64}$/;

export interface ScrupleTipMint {
  /** Lowercase 64-hex federation id. */
  fedId: string;
  /** The gateway as published, clipped. Untrusted: link only via safeHttpUrl. */
  gatewayUrl?: string;
}

export interface ValidScrupleTipConfig {
  status: "valid";
  /** Lowercase 166-hex active SQIsign key. */
  pubkey: string;
  /** Lowercase retired keys, deduped, never equal to `pubkey`. */
  prevKeys: string[];
  mints: ScrupleTipMint[];
  /** Normalized ws(s) URLs, deduped. Display only, never dialled. */
  relays: string[];
  /** True when more than one `pubkey` tag was listed; the first one wins. */
  extraActiveKeys: boolean;
}

export interface InvalidScrupleTipConfig {
  status: "invalid";
  reason: string;
}

export type ScrupleTipConfig = ValidScrupleTipConfig | InvalidScrupleTipConfig;

export function isScrupleTipConfig(event: NostrEvent): boolean {
  return event?.kind === SCRUPLE_TIP_CONFIG_KIND;
}

function clip(value: string): string {
  return value.length > MAX_CONFIG_TEXT
    ? value.slice(0, MAX_CONFIG_TEXT)
    : value;
}

/** Tags that are arrays of strings, with every string clipped. */
function stringTags(event: NostrEvent): string[][] {
  const tags: unknown = event?.tags;
  if (!Array.isArray(tags)) return [];
  const out: string[][] = [];
  for (const tag of tags) {
    if (
      Array.isArray(tag) &&
      tag.length >= 2 &&
      tag.every((v) => typeof v === "string")
    )
      out.push((tag as string[]).map(clip));
  }
  return out;
}

/**
 * A ws(s) relay URL, normalized, or undefined. Grimoire's relay-url helpers
 * wrap applesauce's `isSafeRelayURL` (what the NIP-65 renderer relies on)
 * with a URL-parser fallback, so IP hosts and TLDs longer than six letters
 * (`.example`, `.network`) are not dropped.
 */
function relayUrl(value: string): string | undefined {
  if (!isValidRelayURL(value)) return undefined;
  try {
    return normalizeRelayURL(value);
  } catch {
    return undefined;
  }
}

const invalid = (reason: string): InvalidScrupleTipConfig => ({
  status: "invalid",
  reason,
});

/**
 * Parse a kind-10022 config. Pure and uncached; renderers use
 * {@link getScrupleTipConfig}. Never throws.
 */
export function parseScrupleTipConfig(event: NostrEvent): ScrupleTipConfig {
  try {
    const tags = stringTags(event);

    const activeTags = tags.filter((t) => t[0] === "pubkey");
    const active = activeTags[0]?.[1];
    if (active === undefined || !KEY_RE.test(active))
      return invalid("no active pubkey");
    const pubkey = active.toLowerCase();

    const mints: ScrupleTipMint[] = [];
    const prev = new Set<string>();
    const relays = new Set<string>();
    const fedIds = new Set<string>();

    for (const [name, value, extra] of tags) {
      if (name === "mint") {
        if (mints.length >= MAX_MINTS || !FED_ID_RE.test(value)) continue;
        const fedId = value.toLowerCase();
        if (fedIds.has(fedId)) continue;
        fedIds.add(fedId);
        const gateway = extra?.trim();
        mints.push(gateway ? { fedId, gatewayUrl: gateway } : { fedId });
      } else if (name === "pubkey_prev") {
        if (prev.size >= MAX_PREV_KEYS || !KEY_RE.test(value)) continue;
        const key = value.toLowerCase();
        if (key !== pubkey) prev.add(key);
      } else if (name === "relay") {
        if (relays.size >= MAX_RELAYS) continue;
        const url = relayUrl(value);
        if (url) relays.add(url);
      }
    }

    if (mints.length === 0) return invalid("no federation listed");

    return {
      status: "valid",
      pubkey,
      prevKeys: [...prev],
      mints,
      relays: [...relays],
      extraActiveKeys: activeTags.length > 1,
    };
  } catch {
    return invalid("malformed config event");
  }
}

const ScrupleTipConfigSymbol = Symbol("scrupleTipConfig");

/**
 * {@link parseScrupleTipConfig}, computed once per event object with
 * applesauce's per-event cache. An object the cache cannot be written to is
 * parsed every time instead of throwing.
 */
export function getScrupleTipConfig(event: NostrEvent): ScrupleTipConfig {
  if (
    typeof event !== "object" ||
    event === null ||
    !Object.isExtensible(event)
  )
    return parseScrupleTipConfig(event);
  return getOrComputeCachedValue(event, ScrupleTipConfigSymbol, () =>
    parseScrupleTipConfig(event),
  );
}

/** First 8 hex characters and an ellipsis, for one-line views. */
export function keyFingerprint(pubkey: string): string {
  return `${pubkey.slice(0, 8)}…`;
}
