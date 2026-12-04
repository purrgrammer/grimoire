import { nip19 } from "nostr-tools";
import { isNip05, isDomain } from "./nip05";
import { isValidHexPubkey, normalizeHex } from "./nostr-validation";
import { normalizeRelayURL } from "./relay-url";

/**
 * What `req` and `count` share when turning argv into a Nostr filter.
 *
 * Both commands take the same filter flags (-k, -a, -e, -p, -P, -t, -d, -T,
 * --since, --until, --search) and the same relay positionals, and both must
 * refuse anything they cannot read: dropping a constraint only ever *broadens*
 * a filter, so a lenient parser answers a different question than the one
 * typed (#107, #399). Keeping the value parsers and the error phrasing here
 * means the two commands fail the same way for the same input, and the
 * command palette footer reads the same whichever verb was used.
 */

/**
 * A command the parser refuses to guess at.
 *
 * Thrown for an unknown flag, a value of the wrong shape, a stray word — every
 * case where the old parsers skipped the argument and built a filter from the
 * rest. The command palette shows the message in its footer.
 */
export class FilterParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FilterParseError";
  }
}

export function fail(message: string): never {
  throw new FilterParseError(message);
}

export const PUBKEY_FORMS =
  "npub, nprofile, hex pubkey, NIP-05 (user@domain.com or domain.com), @domain, $me or $contacts";

export const TIME_FORMS =
  'a 10-digit unix timestamp, a relative time (30s, 15m, 2h, 7d, 2w, 3mo, 1y), "now" or "today"';

/** Split `a,b,c`, dropping empty items; a list with nothing in it is an error. */
export function splitList(flag: string, value: string): string[] {
  const items = value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (items.length === 0) fail(`${flag} requires a value, got "${value}"`);
  return items;
}

export function parseRelayArg(arg: string): string {
  try {
    return normalizeRelayURL(arg);
  } catch {
    fail(`Invalid relay URL "${arg}"`);
  }
}

/**
 * Build the `valueOf` reader for one argv: the value `offset` tokens after the
 * flag at `index()`, or a parse error naming what is missing. A token that is
 * itself one of `knownFlags` is never read as a value, so `-k -a $me` reports
 * the missing kind rather than swallowing `-a`.
 */
export function makeValueReader(
  args: string[],
  index: () => number,
  knownFlags: ReadonlySet<string>,
) {
  return (flag: string, what: string, offset = 1): string => {
    const value = args[index() + offset];
    if (value === undefined || value === "" || knownFlags.has(value)) {
      fail(`${flag} requires ${what}`);
    }
    return value;
  };
}

/**
 * Read the kinds of a `-k` value: integers from 0 to 65535, comma-separated.
 */
export function parseKinds(flag: string, value: string): number[] {
  return splitList(flag, value).map((item) => {
    const kind = /^\d+$/.test(item) ? Number(item) : NaN;
    if (!(kind >= 0 && kind <= 65535)) {
      fail(
        `Invalid kind "${item}" for ${flag}: expected an integer from 0 to 65535`,
      );
    }
    return kind;
  });
}

/** Where the items of a `-a` / `-p` / `-P` value go. */
export interface PubkeyTargets {
  /** Hex pubkeys and the `$me` / `$contacts` aliases, straight into the filter. */
  keys: Set<string>;
  /** NIP-05 identifiers, resolved asynchronously by the caller. */
  nip05: Set<string>;
  /** `@domain` directories, resolved asynchronously by the caller. */
  domains: Set<string>;
  /** Relay hints carried by an nprofile. */
  relays: string[];
}

/**
 * Read a `-a` / `-p` / `-P` value into its targets. Every item must be a
 * pubkey form we can name; the first that is not fails the command.
 */
export function addPubkeys(
  flag: string,
  value: string,
  targets: PubkeyTargets,
): void {
  for (const item of splitList(flag, value)) {
    const alias = item.toLowerCase();
    if (alias === "$me" || alias === "$contacts") {
      targets.keys.add(alias);
    } else if (item.startsWith("@")) {
      const domain = item.slice(1);
      if (!isDomain(domain)) {
        fail(`Invalid domain "${item}" for ${flag}: expected @domain.com`);
      }
      targets.domains.add(domain);
    } else if (isNip05(item)) {
      targets.nip05.add(item);
    } else {
      const result = parseNpubOrHex(item);
      if (!result.pubkey) {
        fail(`Invalid pubkey "${item}" for ${flag}: expected ${PUBKEY_FORMS}`);
      }
      targets.keys.add(result.pubkey);
      if (result.relays) {
        targets.relays.push(...result.relays.map(normalizeRelayURL));
      }
    }
  }
}

/** Read a `--since` / `--until` value, or fail naming the accepted forms. */
export function parseTimeFlag(flag: string, value: string): number {
  const timestamp = parseTimestamp(value);
  if (timestamp === null) {
    fail(`Invalid time "${value}" for ${flag}: expected ${TIME_FORMS}`);
  }
  return timestamp;
}

/**
 * Check the tag name of `-T` / `--tag`.
 *
 * NIP-01: a filter's tag keys are `#<single-letter (a-zA-Z)>`, and relays
 * index only single-letter tags. A longer name would be sent as a key no relay
 * matches on, so it is refused with the reason instead of being dropped (which
 * silently widened the query).
 */
export function checkTagLetter(flag: string, letter: string): void {
  if (!/^[a-zA-Z]$/.test(letter)) {
    fail(
      `${flag} takes a single-letter tag name (a-z, A-Z), got "${letter}". Relays only index single-letter tags (NIP-01), so "#${letter}" cannot be used as a filter.`,
    );
  }
}

/**
 * Check if a string looks like a relay domain
 * Must contain a dot and not be a flag
 */
export function isRelayDomain(value: string): boolean {
  if (!value || value.startsWith("-")) return false;
  // Must contain at least one dot and look like a domain
  return /^[a-zA-Z0-9][\w.-]+\.[a-zA-Z]{2,}(:\d+)?(\/.*)?$/.test(value);
}

/** A positional argument is a relay: `wss://…`, `ws://…`, or a bare domain. */
export function isRelayArg(arg: string): boolean {
  return (
    arg.startsWith("wss://") || arg.startsWith("ws://") || isRelayDomain(arg)
  );
}

export function unexpectedArgument(arg: string): never {
  fail(
    `Unexpected argument "${arg}": not a flag and not a relay (wss://relay.example.com or relay.example.com). Quote values that contain spaces.`,
  );
}

/**
 * Parse timestamp - supports unix timestamp, relative time (1s, 30m, 2h, 7d, 2w, 3mo, 1y), "now" or "today"
 */
export function parseTimestamp(value: string): number | null {
  if (!value) return null;

  // Special keyword: "now" - current timestamp
  if (value.toLowerCase() === "now") {
    return Math.floor(Date.now() / 1000);
  }

  if (value.toLowerCase() === "today") {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.floor(today.getTime() / 1000);
  }

  // Unix timestamp (10 digits)
  if (/^\d{10}$/.test(value)) {
    return parseInt(value, 10);
  }

  // Relative time: 30s, 1m, 2h, 7d, 2w, 3mo, 1y
  // Note: Using alternation to support multi-character units like "mo"
  const relativeMatch = value.match(/^(\d+)(s|m|h|d|w|mo|y)$/);
  if (relativeMatch) {
    const amount = parseInt(relativeMatch[1], 10);
    const unit = relativeMatch[2];
    const now = Math.floor(Date.now() / 1000);

    const multipliers: Record<string, number> = {
      s: 1,
      m: 60,
      h: 3600,
      d: 86400,
      w: 604800,
      mo: 2592000, // 30 days (approximate month)
      y: 31536000, // 365 days (approximate year)
    };

    return now - amount * multipliers[unit];
  }

  return null;
}

/**
 * Parse npub, nprofile, or hex pubkey
 * Returns pubkey and optional relay hints from nprofile
 */
export function parseNpubOrHex(value: string): {
  pubkey: string | null;
  relays?: string[];
} {
  if (!value) return { pubkey: null };

  // Try to decode npub or nprofile
  if (value.startsWith("npub") || value.startsWith("nprofile")) {
    try {
      const decoded = nip19.decode(value);
      if (decoded.type === "npub") {
        return { pubkey: decoded.data };
      }
      if (decoded.type === "nprofile") {
        return {
          pubkey: decoded.data.pubkey,
          relays: decoded.data.relays,
        };
      }
    } catch {
      // Not valid npub/nprofile, continue
    }
  }

  // Check if it's hex pubkey
  if (isValidHexPubkey(value)) {
    return { pubkey: normalizeHex(value) };
  }

  return { pubkey: null };
}

/** Normalize the relay hints of an nevent/naddr, dropping any that will not parse. */
export function normalizeRelayHints(
  relays: string[] | undefined,
): string[] | undefined {
  return relays
    ?.map((url) => {
      try {
        return normalizeRelayURL(url);
      } catch {
        return null;
      }
    })
    .filter((url): url is string => url !== null);
}
