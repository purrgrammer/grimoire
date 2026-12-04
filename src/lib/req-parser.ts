import { nip19 } from "nostr-tools";
import type { NostrFilter } from "@/types/nostr";
import { isValidHexEventId, normalizeHex } from "./nostr-validation";
import {
  addPubkeys,
  checkTagLetter,
  fail,
  isRelayArg,
  makeValueReader,
  normalizeRelayHints,
  parseKinds,
  parseRelayArg,
  parseTimeFlag,
  splitList,
  unexpectedArgument,
} from "./filter-arg-parser";

/**
 * A command the parser refuses to guess at.
 *
 * The parser used to skip whatever it could not read — an unknown flag, a
 * value of the wrong shape, a stray word — and build a filter from the rest.
 * Dropping a constraint only ever *broadens* a filter, so the result was a
 * query that looked valid and asked for something else (#107). Every such
 * case now throws; the command palette shows the message in its footer.
 *
 * The class lives in `filter-arg-parser.ts` as `FilterParseError`, because
 * `count` fails the same way for the same input; this is the name `req`
 * callers have always imported.
 */
export { FilterParseError as ReqParseError } from "./filter-arg-parser";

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
  const valueOf = makeValueReader(args, () => i, KNOWN_FLAGS);

  while (i < args.length) {
    const arg = args[i];

    if (!arg.startsWith("-")) {
      // Positional arguments are relays: wss://…, ws://…, or a bare domain.
      if (isRelayArg(arg)) {
        relays.push(parseRelayArg(arg));
        i++;
        continue;
      }
      unexpectedArgument(arg);
    }

    const flag = arg;

    switch (flag) {
      case "-k":
      case "--kind": {
        // Support comma-separated kinds: -k 1,3,7
        for (const kind of parseKinds(flag, valueOf(flag, "a kind number"))) {
          kinds.add(kind);
        }
        i += 2;
        break;
      }

      case "-a":
      case "--author": {
        // -a npub1...,npub2...,user@domain.com,@domain.com,$me,$contacts
        addPubkeys(flag, valueOf(flag, "an author"), {
          keys: authors,
          nip05: nip05Authors,
          domains: domainAuthors,
          relays,
        });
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
        addPubkeys(flag, valueOf(flag, "a pubkey"), {
          keys: tagSet("p"),
          nip05: nip05PTags,
          domains: domainPTags,
          relays,
        });
        i += 2;
        break;
      }

      case "-P": {
        // Uppercase P tag (e.g., zap sender in kind 9735)
        addPubkeys(flag, valueOf(flag, "a pubkey"), {
          keys: tagSet("P"),
          nip05: nip05PTagsUppercase,
          domains: domainPTagsUppercase,
          relays,
        });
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
        const timestamp = parseTimeFlag(flag, valueOf(flag, "a time"));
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
        checkTagLetter(flag, letter);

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
          relays: normalizeRelayHints(decoded.data.relays),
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
          relays: normalizeRelayHints(decoded.data.relays),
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
          relays: normalizeRelayHints(decoded.data.relays),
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
