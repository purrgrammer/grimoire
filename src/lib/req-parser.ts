import { nip19 } from "nostr-tools";
import type { NostrFilter } from "@/types/nostr";
import { isNip05, isDomain } from "./nip05";
import {
  isValidHexPubkey,
  isValidHexEventId,
  normalizeHex,
} from "./nostr-validation";
import { normalizeRelayURL } from "./relay-url";

export type ViewMode = "list" | "compact";

export interface ParsedReqCommand {
  filter: NostrFilter;
  relays?: string[];
  closeOnEose?: boolean;
  view?: ViewMode; // Display mode for results
  follow?: boolean; // Auto-refresh mode (like tail -f)
  followInterval?: number; // Seconds between follow-mode refreshes (-s); viewer default 1
  nip05Authors?: string[]; // NIP-05 identifiers that need async resolution
  nip05PTags?: string[]; // NIP-05 identifiers for #p tags that need async resolution
  nip05PTagsUppercase?: string[]; // NIP-05 identifiers for #P tags that need async resolution
  domainAuthors?: string[]; // @domain aliases for authors that need async resolution
  domainPTags?: string[]; // @domain aliases for #p tags that need async resolution
  domainPTagsUppercase?: string[]; // @domain aliases for #P tags that need async resolution
  needsAccount?: boolean; // True if filter contains $me or $contacts aliases
}

/**
 * A command the parser refuses to guess at.
 *
 * The parser used to skip whatever it could not read — an unknown flag, a
 * value of the wrong shape, a stray word — and build a filter from the rest.
 * Dropping a constraint only ever *broadens* a filter, so the result was a
 * query that looked valid and asked for something else (#107). Every such
 * case now throws; the command palette shows the message in its footer.
 */
export class ReqParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReqParseError";
  }
}

function fail(message: string): never {
  throw new ReqParseError(message);
}

/** Every flag `req` understands — a flag is never read as another's value. */
const KNOWN_FLAGS = new Set([
  "-k",
  "--kind",
  "-a",
  "--author",
  "-l",
  "--limit",
  "-i",
  "--id",
  "-e",
  "-p",
  "-P",
  "-t",
  "-d",
  "-T",
  "--tag",
  "--since",
  "--until",
  "--search",
  "--close-on-eose",
  "-v",
  "--view",
  "-f",
  "--follow",
  "-s",
  "--sleep-interval",
]);

/** Upper bound for `-s`, in seconds. */
const MAX_FOLLOW_INTERVAL = 3600;

/** Follow-mode refresh interval when `-s` is not given, in seconds. */
export const DEFAULT_FOLLOW_INTERVAL = 1;

const PUBKEY_FORMS =
  "npub, nprofile, hex pubkey, NIP-05 (user@domain.com or domain.com), @domain, $me or $contacts";

const TIME_FORMS =
  'a 10-digit unix timestamp, a relative time (30s, 15m, 2h, 7d, 2w, 3mo, 1y), "now" or "today"';

/** Split `a,b,c`, dropping empty items; a list with nothing in it is an error. */
function splitList(flag: string, value: string): string[] {
  const items = value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (items.length === 0) fail(`${flag} requires a value, got "${value}"`);
  return items;
}

function parseRelayArg(arg: string): string {
  try {
    return normalizeRelayURL(arg);
  } catch {
    fail(`Invalid relay URL "${arg}"`);
  }
}

/**
 * Parse REQ command arguments into a Nostr filter
 * Supports:
 * - Filters: -k (kinds), -a (authors: hex/npub/nprofile/NIP-05), -l (limit), -i/--id (direct event lookup), -e (tag filtering: #e/#a), -p (#p: hex/npub/nprofile/NIP-05), -P (#P: hex/npub/nprofile/NIP-05), -t (#t), -d (#d), --tag/-T (any single-letter #tag)
 * - Time: --since, --until
 * - Search: --search
 * - Relays: wss://relay.com or relay.com (auto-adds wss://), relay hints from nprofile/nevent/naddr are automatically extracted
 * - Options: --close-on-eose (close stream after EOSE, default: stream stays open), -f (follow), -s <seconds> (follow refresh interval)
 *
 * @throws ReqParseError on an unknown flag, a missing or malformed value, or a
 * positional argument that is not a relay. Nothing is skipped silently.
 */
export function parseReqCommand(args: string[]): ParsedReqCommand {
  const filter: NostrFilter = {};
  const relays: string[] = [];
  const nip05Authors = new Set<string>();
  const nip05PTags = new Set<string>();
  const nip05PTagsUppercase = new Set<string>();
  const domainAuthors = new Set<string>();
  const domainPTags = new Set<string>();
  const domainPTagsUppercase = new Set<string>();

  // Use sets for deduplication during accumulation
  const kinds = new Set<number>();
  const authors = new Set<string>();
  const ids = new Set<string>(); // For filter.ids (direct event lookup)

  // Tag filters, letter -> values. One map for the dedicated flags (-e, -p,
  // -t, …) and for --tag, so `-p X --tag p Y` asks for both instead of the
  // second overwriting the first.
  const tags = new Map<string, Set<string>>();
  const tagSet = (letter: string): Set<string> => {
    let set = tags.get(letter);
    if (!set) {
      set = new Set<string>();
      tags.set(letter, set);
    }
    return set;
  };

  let closeOnEose = false;
  let view: ViewMode | undefined;
  let follow = false;
  let followInterval: number | undefined;

  let i = 0;

  /** The value after the flag at `i`, or a parse error naming what is missing. */
  const valueOf = (flag: string, what: string, offset = 1): string => {
    const value = args[i + offset];
    if (value === undefined || value === "" || KNOWN_FLAGS.has(value)) {
      fail(`${flag} requires ${what}`);
    }
    return value;
  };

  /** -a / -p / -P: every item must be a pubkey form we can name. */
  const addPubkeys = (
    flag: string,
    value: string,
    keys: Set<string>,
    nip05: Set<string>,
    domains: Set<string>,
  ) => {
    for (const item of splitList(flag, value)) {
      const alias = item.toLowerCase();
      if (alias === "$me" || alias === "$contacts") {
        keys.add(alias);
      } else if (item.startsWith("@")) {
        const domain = item.slice(1);
        if (!isDomain(domain)) {
          fail(`Invalid domain "${item}" for ${flag}: expected @domain.com`);
        }
        domains.add(domain);
      } else if (isNip05(item)) {
        nip05.add(item);
      } else {
        const result = parseNpubOrHex(item);
        if (!result.pubkey) {
          fail(
            `Invalid pubkey "${item}" for ${flag}: expected ${PUBKEY_FORMS}`,
          );
        }
        keys.add(result.pubkey);
        // Add relay hints from nprofile (normalized)
        if (result.relays) {
          relays.push(...result.relays.map(normalizeRelayURL));
        }
      }
    }
  };

  while (i < args.length) {
    const arg = args[i];

    if (!arg.startsWith("-")) {
      // Positional arguments are relays: wss://…, ws://…, or a bare domain.
      if (
        arg.startsWith("wss://") ||
        arg.startsWith("ws://") ||
        isRelayDomain(arg)
      ) {
        relays.push(parseRelayArg(arg));
        i++;
        continue;
      }
      fail(
        `Unexpected argument "${arg}": not a flag and not a relay (wss://relay.example.com or relay.example.com). Quote values that contain spaces.`,
      );
    }

    const flag = arg;

    switch (flag) {
      case "-k":
      case "--kind": {
        // Support comma-separated kinds: -k 1,3,7
        for (const item of splitList(flag, valueOf(flag, "a kind number"))) {
          const kind = /^\d+$/.test(item) ? Number(item) : NaN;
          if (!(kind >= 0 && kind <= 65535)) {
            fail(
              `Invalid kind "${item}" for ${flag}: expected an integer from 0 to 65535`,
            );
          }
          kinds.add(kind);
        }
        i += 2;
        break;
      }

      case "-a":
      case "--author": {
        // -a npub1...,npub2...,user@domain.com,@domain.com,$me,$contacts
        addPubkeys(
          flag,
          valueOf(flag, "an author"),
          authors,
          nip05Authors,
          domainAuthors,
        );
        i += 2;
        break;
      }

      case "-l":
      case "--limit": {
        const value = valueOf(flag, "a number");
        if (!/^\d+$/.test(value)) {
          fail(`Invalid limit "${value}" for ${flag}: expected a whole number`);
        }
        filter.limit = Number(value);
        i += 2;
        break;
      }

      case "-i":
      case "--id": {
        // Direct event lookup via filter.ids: -i note1...,nevent1...,hex
        for (const item of splitList(flag, valueOf(flag, "an event id"))) {
          const parsed = parseIdIdentifier(item);
          if (!parsed) {
            fail(
              `Invalid event id "${item}" for ${flag}: expected note1, nevent1 or a 64-character hex id`,
            );
          }
          ids.add(parsed.id);
          // Collect relay hints from nevent
          if (parsed.relays) relays.push(...parsed.relays);
        }
        i += 2;
        break;
      }

      case "-e": {
        // Tag-based filtering: -e note1...,nevent1...,naddr1...,hex
        // Events go to #e tag, addresses go to #a tag
        for (const item of splitList(flag, valueOf(flag, "an event"))) {
          const parsed = parseEventIdentifier(item);
          if (!parsed) {
            fail(
              `Invalid event reference "${item}" for ${flag}: expected note1, nevent1, naddr1, a 64-character hex id or a kind:pubkey:d-tag coordinate`,
            );
          }
          tagSet(parsed.type === "tag-event" ? "e" : "a").add(parsed.value);
          if (parsed.relays) relays.push(...parsed.relays);
        }
        i += 2;
        break;
      }

      case "-p": {
        addPubkeys(
          flag,
          valueOf(flag, "a pubkey"),
          tagSet("p"),
          nip05PTags,
          domainPTags,
        );
        i += 2;
        break;
      }

      case "-P": {
        // Uppercase P tag (e.g., zap sender in kind 9735)
        addPubkeys(
          flag,
          valueOf(flag, "a pubkey"),
          tagSet("P"),
          nip05PTagsUppercase,
          domainPTagsUppercase,
        );
        i += 2;
        break;
      }

      case "-t":
      case "-d": {
        // Comma-separated hashtags / d-tags: -t nostr,bitcoin  -d article1,article2
        const what = flag === "-t" ? "a hashtag" : "an identifier";
        const set = tagSet(flag === "-t" ? "t" : "d");
        for (const item of splitList(flag, valueOf(flag, what))) set.add(item);
        i += 2;
        break;
      }

      case "--since":
      case "--until": {
        const value = valueOf(flag, "a time");
        const timestamp = parseTimestamp(value);
        if (timestamp === null) {
          fail(`Invalid time "${value}" for ${flag}: expected ${TIME_FORMS}`);
        }
        if (flag === "--since") filter.since = timestamp;
        else filter.until = timestamp;
        i += 2;
        break;
      }

      case "--search": {
        filter.search = valueOf(flag, "search text");
        i += 2;
        break;
      }

      case "--close-on-eose": {
        closeOnEose = true;
        i++;
        break;
      }

      case "--view":
      case "-v": {
        const value = valueOf(flag, '"list" or "compact"');
        if (value !== "list" && value !== "compact") {
          fail(
            `Invalid view "${value}" for ${flag}: expected "list" or "compact"`,
          );
        }
        view = value;
        i += 2;
        break;
      }

      case "-f":
      case "--follow": {
        follow = true;
        i++;
        break;
      }

      case "-s":
      case "--sleep-interval": {
        // Seconds between refreshes in follow mode, as in `tail -f -s N`.
        const value = valueOf(flag, "a number of seconds");
        const seconds = /^(\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : NaN;
        if (!(seconds >= 0 && seconds <= MAX_FOLLOW_INTERVAL)) {
          fail(
            `Invalid interval "${value}" for ${flag}: expected a number of seconds from 0 to ${MAX_FOLLOW_INTERVAL}`,
          );
        }
        followInterval = seconds;
        i += 2;
        break;
      }

      case "-T":
      case "--tag": {
        // Generic tag filter: --tag <letter> <value>
        // Supports comma-separated values: --tag a val1,val2
        const usage = `a tag letter and a value: ${flag} <letter> <value>`;
        const letter = valueOf(flag, usage);

        // NIP-01: a filter's tag keys are `#<single-letter (a-zA-Z)>`, and
        // relays index only single-letter tags. A longer name would be sent as
        // a key no relay matches on, so it is refused with the reason instead
        // of being dropped (which silently widened the query).
        if (!/^[a-zA-Z]$/.test(letter)) {
          fail(
            `${flag} takes a single-letter tag name (a-z, A-Z), got "${letter}". Relays only index single-letter tags (NIP-01), so "#${letter}" cannot be used as a filter.`,
          );
        }

        const set = tagSet(letter);
        const value = valueOf(`${flag} ${letter}`, "a value", 2);
        for (const item of splitList(`${flag} ${letter}`, value)) set.add(item);
        i += 3;
        break;
      }

      default:
        fail(`Unknown flag "${flag}". Run "man req" for the supported flags.`);
    }
  }

  // An interval with nothing to pace is a mistake, not a no-op: without -f the
  // feed buffers new events behind a button and never refreshes on a timer.
  if (followInterval !== undefined && !follow) {
    fail("-s sets the refresh interval of follow mode and requires -f");
  }

  // Convert accumulated sets to filter arrays (with deduplication)
  if (kinds.size > 0) filter.kinds = Array.from(kinds);
  if (authors.size > 0) filter.authors = Array.from(authors);
  if (ids.size > 0) filter.ids = Array.from(ids);
  for (const [letter, set] of tags) {
    if (set.size > 0) filter[`#${letter}`] = Array.from(set);
  }

  // Check if filter contains $me or $contacts aliases
  const needsAccount =
    filter.authors?.some((a) => a === "$me" || a === "$contacts") ||
    filter["#p"]?.some((p) => p === "$me" || p === "$contacts") ||
    filter["#P"]?.some((p) => p === "$me" || p === "$contacts") ||
    false;

  return {
    filter,
    relays: relays.length > 0 ? relays : undefined,
    closeOnEose,
    view,
    follow,
    followInterval,
    nip05Authors: nip05Authors.size > 0 ? Array.from(nip05Authors) : undefined,
    nip05PTags: nip05PTags.size > 0 ? Array.from(nip05PTags) : undefined,
    nip05PTagsUppercase:
      nip05PTagsUppercase.size > 0
        ? Array.from(nip05PTagsUppercase)
        : undefined,
    domainAuthors:
      domainAuthors.size > 0 ? Array.from(domainAuthors) : undefined,
    domainPTags: domainPTags.size > 0 ? Array.from(domainPTags) : undefined,
    domainPTagsUppercase:
      domainPTagsUppercase.size > 0
        ? Array.from(domainPTagsUppercase)
        : undefined,
    needsAccount,
  };
}

/**
 * Check if a string looks like a relay domain
 * Must contain a dot and not be a flag
 */
function isRelayDomain(value: string): boolean {
  if (!value || value.startsWith("-")) return false;
  // Must contain at least one dot and look like a domain
  return /^[a-zA-Z0-9][\w.-]+\.[a-zA-Z]{2,}(:\d+)?(\/.*)?$/.test(value);
}

/**
 * Parse timestamp - supports unix timestamp, relative time (1s, 30m, 2h, 7d, 2w, 3mo, 1y), or "now"
 */
function parseTimestamp(value: string): number | null {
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
function parseNpubOrHex(value: string): {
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

interface ParsedEventIdentifier {
  type: "tag-event" | "tag-address";
  value: string;
  relays?: string[];
}

/**
 * Parse event identifier for -e flag (tag filtering)
 * All event IDs go to #e, addresses go to #a
 * Supports: note, nevent, naddr, and hex event ID
 */
function parseEventIdentifier(value: string): ParsedEventIdentifier | null {
  if (!value) return null;

  // nevent: decode and route to #e tag
  if (value.startsWith("nevent")) {
    try {
      const decoded = nip19.decode(value);
      if (decoded.type === "nevent") {
        return {
          type: "tag-event",
          value: decoded.data.id,
          relays: decoded.data.relays
            ?.map((url) => {
              try {
                return normalizeRelayURL(url);
              } catch {
                return null;
              }
            })
            .filter((url): url is string => url !== null),
        };
      }
    } catch {
      // Not valid nevent, continue
    }
  }

  // naddr: coordinate-based lookup with relay hints → #a tag
  if (value.startsWith("naddr")) {
    try {
      const decoded = nip19.decode(value);
      if (decoded.type === "naddr") {
        const coordinate = `${decoded.data.kind}:${decoded.data.pubkey}:${decoded.data.identifier}`;
        return {
          type: "tag-address",
          value: coordinate,
          relays: decoded.data.relays
            ?.map((url) => {
              try {
                return normalizeRelayURL(url);
              } catch {
                return null;
              }
            })
            .filter((url): url is string => url !== null),
        };
      }
    } catch {
      // Not valid naddr, continue
    }
  }

  // note1: decode to event ID → #e tag
  if (value.startsWith("note")) {
    try {
      const decoded = nip19.decode(value);
      if (decoded.type === "note") {
        return {
          type: "tag-event",
          value: decoded.data,
        };
      }
    } catch {
      // Not valid note, continue
    }
  }

  // Hex: → #e tag
  if (isValidHexEventId(value)) {
    return {
      type: "tag-event",
      value: normalizeHex(value),
    };
  }

  // Raw coordinate: kind:pubkey:identifier → #a tag
  // Format: <kind>:<pubkey>:<d-tag> (e.g., 30023:abc123...:article-name)
  const coordinateMatch = value.match(/^(\d+):([a-fA-F0-9]{64}):(.*)$/);
  if (coordinateMatch) {
    const [, kindStr, pubkey, identifier] = coordinateMatch;
    const kind = parseInt(kindStr, 10);
    if (!isNaN(kind)) {
      return {
        type: "tag-address",
        value: `${kind}:${pubkey.toLowerCase()}:${identifier}`,
      };
    }
  }

  return null;
}

interface ParsedIdIdentifier {
  id: string;
  relays?: string[];
}

/**
 * Parse event identifier for -i/--id flag (direct ID lookup via filter.ids)
 * Supports: note, nevent, and hex event ID
 */
function parseIdIdentifier(value: string): ParsedIdIdentifier | null {
  if (!value) return null;

  // nevent: decode and extract event ID
  if (value.startsWith("nevent")) {
    try {
      const decoded = nip19.decode(value);
      if (decoded.type === "nevent") {
        return {
          id: decoded.data.id,
          relays: decoded.data.relays
            ?.map((url) => {
              try {
                return normalizeRelayURL(url);
              } catch {
                return null;
              }
            })
            .filter((url): url is string => url !== null),
        };
      }
    } catch {
      // Not valid nevent, continue
    }
  }

  // note1: decode to event ID
  if (value.startsWith("note")) {
    try {
      const decoded = nip19.decode(value);
      if (decoded.type === "note") {
        return {
          id: decoded.data,
        };
      }
    } catch {
      // Not valid note, continue
    }
  }

  // Hex event ID
  if (isValidHexEventId(value)) {
    return {
      id: normalizeHex(value),
    };
  }

  return null;
}
