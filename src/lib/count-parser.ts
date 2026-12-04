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

export interface ParsedCountCommand {
  filter: NostrFilter;
  relays: string[]; // Required - at least one relay
  nip05Authors?: string[];
  nip05PTags?: string[];
  nip05PTagsUppercase?: string[];
  domainAuthors?: string[];
  domainPTags?: string[];
  domainPTagsUppercase?: string[];
  needsAccount?: boolean;
}

/** Every flag `count` understands — a flag is never read as another's value. */
const KNOWN_FLAGS = new Set([
  "-k",
  "--kind",
  "-a",
  "--author",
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
]);

/**
 * Parse COUNT command arguments into a Nostr filter
 * Similar to REQ but:
 * - Requires at least one relay
 * - No --limit flag (COUNT returns total, not a subset)
 * - No --close-on-eose flag (COUNT is inherently one-shot)
 * - No --view flag (COUNT doesn't render events)
 *
 * Supports:
 * - Filters: -k (kinds), -a (authors), -e (events), -p (#p), -P (#P), -t (#t), -d (#d), --tag/-T (any #tag)
 * - Time: --since, --until
 * - Search: --search
 * - Relays: wss://relay.com or relay.com (required, at least one)
 *
 * @throws FilterParseError on an unknown flag, a missing or malformed value, or
 * a positional argument that is not a relay. Nothing is skipped silently: a
 * dropped constraint would count a broader set than the one asked for.
 */
export function parseCountCommand(args: string[]): ParsedCountCommand {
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
  const ids = new Set<string>(); // nevent via -e counts that event itself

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

  let i = 0;
  const valueOf = makeValueReader(args, () => i, KNOWN_FLAGS);

  while (i < args.length) {
    const arg = args[i];

    if (!arg.startsWith("-")) {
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
        for (const kind of parseKinds(flag, valueOf(flag, "a kind number"))) {
          kinds.add(kind);
        }
        i += 2;
        break;
      }

      case "-a":
      case "--author": {
        addPubkeys(flag, valueOf(flag, "an author"), {
          keys: authors,
          nip05: nip05Authors,
          domains: domainAuthors,
          relays,
        });
        i += 2;
        break;
      }

      case "-e": {
        // nevent → ids (count the event itself); naddr and a raw coordinate →
        // #a; note1 and hex → #e
        for (const item of splitList(flag, valueOf(flag, "an event"))) {
          const parsed = parseEventIdentifier(item);
          if (!parsed) {
            fail(
              `Invalid event reference "${item}" for ${flag}: expected note1, nevent1, naddr1, a 64-character hex id or a kind:pubkey:d-tag coordinate`,
            );
          }
          if (parsed.type === "direct-event") ids.add(parsed.value);
          else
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

      case "-T":
      case "--tag": {
        // Generic tag filter: --tag <letter> <value>, comma-separated values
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
        fail(
          `Unknown flag "${flag}". Run "man count" for the supported flags.`,
        );
    }
  }

  // Validate that at least one relay is specified
  if (relays.length === 0) {
    throw new Error("At least one relay is required for COUNT");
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
    relays: [...new Set(relays)],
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
  type: "direct-event" | "direct-address" | "tag-event";
  value: string;
  relays?: string[];
}

/**
 * Parse event identifier - supports note, nevent, naddr, hex event ID and a
 * raw kind:pubkey:d-tag coordinate (the form a published spell's #a tag
 * reconstructs to)
 */
function parseEventIdentifier(value: string): ParsedEventIdentifier | null {
  if (!value) return null;

  if (value.startsWith("nevent")) {
    try {
      const decoded = nip19.decode(value);
      if (decoded.type === "nevent") {
        return {
          type: "direct-event",
          value: decoded.data.id,
          relays: normalizeRelayHints(decoded.data.relays),
        };
      }
    } catch {
      // Not valid nevent
    }
  }

  if (value.startsWith("naddr")) {
    try {
      const decoded = nip19.decode(value);
      if (decoded.type === "naddr") {
        const coordinate = `${decoded.data.kind}:${decoded.data.pubkey}:${decoded.data.identifier}`;
        return {
          type: "direct-address",
          value: coordinate,
          relays: normalizeRelayHints(decoded.data.relays),
        };
      }
    } catch {
      // Not valid naddr
    }
  }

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
      // Not valid note
    }
  }

  if (isValidHexEventId(value)) {
    return {
      type: "tag-event",
      value: normalizeHex(value),
    };
  }

  const coordinateMatch = value.match(/^(\d+):([a-fA-F0-9]{64}):(.*)$/);
  if (coordinateMatch) {
    const [, kind, pubkey, identifier] = coordinateMatch;
    return {
      type: "direct-address",
      value: `${Number(kind)}:${pubkey.toLowerCase()}:${identifier}`,
    };
  }

  return null;
}
