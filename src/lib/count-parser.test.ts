import { describe, it, expect } from "vitest";
import { nip19 } from "nostr-tools";
import { parseCountCommand } from "./count-parser";
import { FilterParseError } from "./filter-arg-parser";
import { decodeSpell } from "./spell-conversion";
import { parseCommandInput } from "./command-parser";
import { manPages } from "@/types/man";
import type { SpellEvent } from "@/types/spell";

const hex = "a".repeat(64);
const hex2 = "b".repeat(64);
const RELAY = "wss://relay.damus.io/";

/** Split on whitespace, as the strict-parsing tests in req-parser.test.ts do. */
const parse = (cmd: string) => parseCountCommand(cmd.split(/\s+/));

describe("parseCountCommand", () => {
  // Every form the parser accepted before it became strict. None of these may
  // start failing: a count that used to run must keep running unchanged.
  describe("accepted commands", () => {
    it("parses every example in the count man page", () => {
      const npub = nip19.npubEncode(hex);
      for (const example of manPages.count.examples ?? []) {
        const command = example
          .split(/\s{2,}|\t/)[0]
          .replace(/^count\s*/, "")
          .replace(/npub1\.\.\./g, npub);
        expect(() => parse(command), example).not.toThrow();
      }
    });

    it("requires at least one relay", () => {
      expect(() => parse("-k 1")).toThrow(/At least one relay is required/);
    });

    it("accepts relays in any position, in every form, and deduplicates them", () => {
      const result = parse(
        "relay.damus.io -k 1 wss://nos.lol ws://localhost:7777 relay.example.com:4848/path wss://relay.damus.io",
      );
      expect(result.relays).toEqual([
        RELAY,
        "wss://nos.lol/",
        "ws://localhost:7777/",
        "wss://relay.example.com:4848/path",
      ]);
      expect(result.filter.kinds).toEqual([1]);
    });

    it("parses -k / --kind with comma lists and deduplicates", () => {
      expect(parse("nos.lol -k 1").filter.kinds).toEqual([1]);
      expect(parse("nos.lol --kind 1,3,7").filter.kinds).toEqual([1, 3, 7]);
      expect(
        parseCountCommand(["nos.lol", "-k", "1, 3, 1"]).filter.kinds,
      ).toEqual([1, 3]);
      expect(parse("nos.lol -k 1 -k 3 -k 1").filter.kinds).toEqual([1, 3]);
      expect(parse("nos.lol -k 0,65535").filter.kinds).toEqual([0, 65535]);
    });

    it("parses -a / --author as hex, npub and nprofile, merging relay hints", () => {
      const npub = nip19.npubEncode(hex);
      const nprofile = nip19.nprofileEncode({
        pubkey: hex2,
        relays: ["wss://hint.example.com"],
      });
      const result = parse(
        `nos.lol -a ${hex.toUpperCase()},${npub} --author ${nprofile}`,
      );
      expect(result.filter.authors).toEqual([hex, hex2]);
      expect(result.relays).toEqual([
        "wss://nos.lol/",
        "wss://hint.example.com/",
      ]);
      expect(result.needsAccount).toBe(false);
    });

    it("parses $me and $contacts for -a, -p and -P and flags needsAccount", () => {
      expect(parse("nos.lol -a $me").filter.authors).toEqual(["$me"]);
      expect(parse("nos.lol -a $ME,$Contacts").filter.authors).toEqual([
        "$me",
        "$contacts",
      ]);
      expect(parse("nos.lol -a $me").needsAccount).toBe(true);
      expect(parse("nos.lol -p $contacts").needsAccount).toBe(true);
      expect(parse("nos.lol -P $me").needsAccount).toBe(true);
      expect(parse("nos.lol -k 1").needsAccount).toBe(false);
    });

    it("collects NIP-05 and @domain identifiers for async resolution", () => {
      const result = parse(
        "nos.lol -a fiatjaf.com,bob@example.com -p @habla.news -P alice@example.org",
      );
      expect(result.nip05Authors).toEqual(["fiatjaf.com", "bob@example.com"]);
      expect(result.domainPTags).toEqual(["habla.news"]);
      expect(result.nip05PTagsUppercase).toEqual(["alice@example.org"]);
      expect(result.filter.authors).toBeUndefined();
      expect(result.domainAuthors).toBeUndefined();
      expect(result.nip05PTags).toBeUndefined();
      expect(result.domainPTagsUppercase).toBeUndefined();
    });

    it("parses -p and -P pubkeys with nprofile relay hints", () => {
      const nprofile = nip19.nprofileEncode({
        pubkey: hex,
        relays: ["wss://p.example.com"],
      });
      const result = parse(`nos.lol -p ${nprofile} -P ${hex2}`);
      expect(result.filter["#p"]).toEqual([hex]);
      expect(result.filter["#P"]).toEqual([hex2]);
      expect(result.relays).toContain("wss://p.example.com/");
    });

    it("routes -e: nevent to ids, naddr to #a, note and hex to #e, with relay hints", () => {
      const nevent = nip19.neventEncode({
        id: hex,
        kind: 1,
        relays: ["wss://e.example.com"],
      });
      const naddr = nip19.naddrEncode({
        kind: 30023,
        pubkey: hex2,
        identifier: "article",
        relays: ["wss://a.example.com"],
      });
      const note = nip19.noteEncode(hex2);
      const result = parse(
        `nos.lol -e ${nevent},${naddr} -e ${note},${hex.toUpperCase()}`,
      );
      expect(result.filter.ids).toEqual([hex]);
      expect(result.filter["#a"]).toEqual([`30023:${hex2}:article`]);
      expect(result.filter["#e"]).toEqual([hex2, hex]);
      expect(result.relays).toEqual([
        "wss://nos.lol/",
        "wss://e.example.com/",
        "wss://a.example.com/",
      ]);
    });

    it("parses -t and -d comma lists", () => {
      const result = parse(
        "nos.lol -t nostr,bitcoin -d article1,article2 -t nostr",
      );
      expect(result.filter["#t"]).toEqual(["nostr", "bitcoin"]);
      expect(result.filter["#d"]).toEqual(["article1", "article2"]);
    });

    it("parses -T / --tag <letter> <value> with comma lists", () => {
      const result = parse(
        "nos.lol -T r https://a.example,https://b.example --tag L com.example",
      );
      expect(result.filter["#r"]).toEqual([
        "https://a.example",
        "https://b.example",
      ]);
      expect(result.filter["#L"]).toEqual(["com.example"]);
    });

    it("parses --since and --until in every time form", () => {
      const forms = [
        "1700000000",
        "30s",
        "15m",
        "2h",
        "7d",
        "2w",
        "3mo",
        "1y",
        "now",
        "today",
      ];
      for (const form of forms) {
        const since = parse(`nos.lol --since ${form}`).filter.since;
        const until = parse(`nos.lol --until ${form}`).filter.until;
        expect(since, form).toBeTypeOf("number");
        expect(until, form).toBeTypeOf("number");
      }
      expect(parse("nos.lol --since 1700000000").filter.since).toBe(1700000000);
      expect(parse("nos.lol --since 30d").filter.since).toBeLessThan(
        Math.floor(Date.now() / 1000),
      );
    });

    it("parses --search, including a multi-word value once it is one token", () => {
      expect(parse("nos.lol --search hello").filter.search).toBe("hello");
      expect(
        parseCountCommand(["nos.lol", "--search", "hello world"]).filter.search,
      ).toBe("hello world");
    });

    it("accepts a value that merely starts with a dash", () => {
      expect(
        parseCountCommand(["nos.lol", "--search", "-not this"]).filter.search,
      ).toBe("-not this");
      expect(
        parseCountCommand(["nos.lol", "-d", "-draft"]).filter["#d"],
      ).toEqual(["-draft"]);
    });

    it("parses a decoded COUNT spell, including one published with limit and close-on-eose tags", () => {
      // encodeSpell runs COUNT commands through the req parser, so a published
      // COUNT spell can carry tags count has no flag for. reconstructCommand
      // leaves them out: a COUNT has no limit and is one-shot already.
      const { command } = decodeSpell({
        id: "0".repeat(64),
        pubkey: hex,
        created_at: 1700000000,
        kind: 777,
        tags: [
          ["cmd", "COUNT"],
          ["k", "1"],
          ["authors", "$me", hex2],
          ["tag", "p", "$contacts"],
          ["tag", "t", "nostr", "rock & roll"],
          ["tag", "a", `30023:${hex2}:article`],
          ["tag", "r", "https://grimoire.rocks"],
          ["limit", "25"],
          ["since", "7d"],
          ["until", "now"],
          ["search", 'say "hi"'],
          ["relays", RELAY, "wss://nos.lol/"],
          ["close-on-eose", ""],
        ],
        content: "",
        sig: "0".repeat(128),
      } as SpellEvent);
      const input = parseCommandInput(command);
      expect(input.error).toBeUndefined();
      const result = parseCountCommand(input.args);
      expect(result.filter.kinds).toEqual([1]);
      expect(result.filter.authors).toEqual(["$me", hex2]);
      expect(result.filter["#p"]).toEqual(["$contacts"]);
      expect(result.filter["#t"]).toEqual(["nostr", "rock & roll"]);
      expect(result.filter["#a"]).toEqual([`30023:${hex2}:article`]);
      expect(result.filter["#r"]).toEqual(["https://grimoire.rocks"]);
      expect(result.filter.search).toBe('say "hi"');
      expect(result.filter.since).toBeTypeOf("number");
      expect(result.filter.until).toBeTypeOf("number");
      expect(result.filter.limit).toBeUndefined();
      expect(result.relays).toEqual([RELAY, "wss://nos.lol/"]);
    });
  });

  // The parser used to skip anything it could not read and count whatever the
  // rest described. Skipping a constraint only ever widens a query, so each
  // case below returned a count for a different question. Each now throws the
  // same error the req parser throws (#399).
  describe("strict parsing", () => {
    it("rejects an unknown flag", () => {
      const run = () => parse("nos.lol -x value -k 1");
      expect(run).toThrow(FilterParseError);
      expect(run).toThrow(/Unknown flag "-x"\. Run "man count"/);
      expect(() => parse("nos.lol -k1")).toThrow(/Unknown flag "-k1"/);
    });

    it("rejects req-only flags: -l, --close-on-eose, --view, -f, -s, -i", () => {
      expect(() => parse("nos.lol -k 1 -l 5")).toThrow(/Unknown flag "-l"/);
      expect(() => parse("nos.lol -k 1 --limit 5")).toThrow(
        /Unknown flag "--limit"/,
      );
      expect(() => parse("nos.lol -k 1 --close-on-eose")).toThrow(
        /Unknown flag "--close-on-eose"/,
      );
      expect(() => parse("nos.lol -k 1 --view list")).toThrow(
        /Unknown flag "--view"/,
      );
      expect(() => parse("nos.lol -k 1 -f")).toThrow(/Unknown flag "-f"/);
      expect(() => parse("nos.lol -k 1 -s 5")).toThrow(/Unknown flag "-s"/);
      expect(() => parse(`nos.lol -i ${hex}`)).toThrow(/Unknown flag "-i"/);
    });

    it("rejects a positional word that is not a relay", () => {
      expect(() => parse("nos.lol -k 1 WalletScrutiny")).toThrow(
        /Unexpected argument "WalletScrutiny".*not a flag and not a relay/,
      );
      expect(() => parse("count nos.lol -k 1")).toThrow(
        /Unexpected argument "count"/,
      );
      expect(() => parse("nos.lol --search hello world")).toThrow(
        /Unexpected argument "world".*Quote values/,
      );
    });

    it("rejects a malformed relay URL", () => {
      expect(() => parse("wss:// -k 1")).toThrow(
        /Invalid relay URL "wss:\/\/"/,
      );
      expect(() => parse("ws://[bad -k 1")).toThrow(/Invalid relay URL/);
    });

    it("rejects a flag with no value at the end of the command", () => {
      const flags = [
        ["-k", "a kind number"],
        ["--kind", "a kind number"],
        ["-a", "an author"],
        ["--author", "an author"],
        ["-e", "an event"],
        ["-p", "a pubkey"],
        ["-P", "a pubkey"],
        ["-t", "a hashtag"],
        ["-d", "an identifier"],
        ["--since", "a time"],
        ["--until", "a time"],
        ["--search", "search text"],
        ["-T", "a tag letter and a value"],
        ["--tag", "a tag letter and a value"],
      ];
      for (const [flag, what] of flags) {
        expect(() => parse(`nos.lol -k 1 ${flag}`), flag).toThrow(
          new RegExp(`${flag} requires ${what}`),
        );
      }
    });

    it("rejects a flag whose value is another flag", () => {
      expect(() => parse("nos.lol -k -a $me")).toThrow(
        /-k requires a kind number/,
      );
      expect(() => parse("nos.lol -a -k 1")).toThrow(/-a requires an author/);
      expect(() => parse("nos.lol --search -k 1")).toThrow(
        /--search requires search text/,
      );
      expect(() => parse("nos.lol --since --until now")).toThrow(
        /--since requires a time/,
      );
      expect(() => parse("nos.lol --tag -k 1")).toThrow(
        /--tag requires a tag letter/,
      );
      expect(() => parse("nos.lol --tag r -k 1")).toThrow(
        /--tag r requires a value/,
      );
    });

    it("rejects an empty value or an empty comma list", () => {
      expect(() => parseCountCommand(["nos.lol", "-t", ""])).toThrow(
        /-t requires/,
      );
      expect(() => parseCountCommand(["nos.lol", "-k", ",,"])).toThrow(
        /-k requires a value, got ",,"/,
      );
      expect(() => parseCountCommand(["nos.lol", "-k", "1,,"])).not.toThrow();
    });

    it("rejects a kind that is not an integer from 0 to 65535", () => {
      expect(() => parse("nos.lol -k abc")).toThrow(
        /Invalid kind "abc" for -k/,
      );
      expect(() => parse("nos.lol -k 1,invalid,3")).toThrow(
        /Invalid kind "invalid"/,
      );
      expect(() => parse("nos.lol -k 1.5")).toThrow(/Invalid kind "1.5"/);
      expect(() => parse("nos.lol -k 65536")).toThrow(/0 to 65535/);
      expect(() => parseCountCommand(["nos.lol", "-k", "-1"])).toThrow(
        /Invalid kind "-1"/,
      );
    });

    it("rejects a pubkey that is none of the supported forms", () => {
      expect(() => parse("nos.lol -k 1 -a WalletScrutiny")).toThrow(
        /Invalid pubkey "WalletScrutiny" for -a: expected npub, nprofile, hex pubkey, NIP-05/,
      );
      expect(() => parse("nos.lol -a npub1invalid")).toThrow(
        /Invalid pubkey "npub1invalid"/,
      );
      expect(() => parse(`nos.lol -a ${hex},nope`)).toThrow(
        /Invalid pubkey "nope"/,
      );
      expect(() => parse("nos.lol -a abc123")).toThrow(
        /Invalid pubkey "abc123"/,
      );
      expect(() => parse("nos.lol -a @invalid")).toThrow(
        /Invalid domain "@invalid" for -a: expected @domain.com/,
      );
      expect(() => parse("nos.lol -p nope")).toThrow(
        /Invalid pubkey "nope" for -p/,
      );
      expect(() => parse("nos.lol -P nope")).toThrow(
        /Invalid pubkey "nope" for -P/,
      );
      expect(() => parse("nos.lol -p @nope")).toThrow(
        /Invalid domain "@nope" for -p/,
      );
    });

    it("rejects an event reference that is none of the supported forms", () => {
      expect(() => parse("nos.lol -e nevent1invalid")).toThrow(
        /Invalid event reference "nevent1invalid" for -e: expected note1, nevent1, naddr1/,
      );
      expect(() => parse("nos.lol -e naddr1invalid")).toThrow(
        /Invalid event reference/,
      );
      expect(() => parse("nos.lol -e abc123")).toThrow(
        /Invalid event reference "abc123"/,
      );
      expect(() => parse(`nos.lol -e ${hex},invalid_bech32`)).toThrow(
        /Invalid event reference "invalid_bech32"/,
      );
    });

    it("rejects a -T / --tag name that is not a single letter", () => {
      expect(() => parse("nos.lol --tag client WalletScrutiny")).toThrow(
        /--tag takes a single-letter tag name \(a-z, A-Z\), got "client".*"#client" cannot be used as a filter/,
      );
      expect(() => parse("nos.lol -T abc value")).toThrow(
        /-T takes a single-letter tag name/,
      );
      expect(() => parse("nos.lol -T 1 value")).toThrow(/single-letter/);
      expect(() => parse("nos.lol -T # value")).toThrow(/single-letter/);
      expect(() => parseCountCommand(["nos.lol", "--tag", "r"])).toThrow(
        /--tag r requires a value/,
      );
    });

    it("rejects a malformed --since / --until", () => {
      for (const bad of ["yesterday", "3x", "12345", "7days", "0x10", "-1d"]) {
        expect(
          () => parseCountCommand(["nos.lol", "--since", bad]),
          bad,
        ).toThrow(
          new RegExp(
            `Invalid time "${bad}" for --since: expected a 10-digit unix timestamp, a relative time`,
          ),
        );
        expect(
          () => parseCountCommand(["nos.lol", "--until", bad]),
          bad,
        ).toThrow(/Invalid time .* for --until/);
      }
    });

    it("reports the first malformed argument before the missing-relay error", () => {
      // The relay check used to be the only error; a bad flag must not be
      // reported as "no relay" when the relay was simply never reached.
      expect(() => parse("-k abc nos.lol")).toThrow(/Invalid kind "abc"/);
    });
  });
});
