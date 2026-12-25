/**
 * Kind 10022, Scruple Tip Configuration (draft NIP, nips#2579 Appendix A).
 * Lax parsing: well formed enough to show, never trusted, never throws.
 */
import { describe, expect, it } from "vitest";

import {
  MAX_CONFIG_TEXT,
  MAX_MINTS,
  MAX_PREV_KEYS,
  MAX_RELAYS,
  getScrupleTipConfig,
  isScrupleTipConfig,
  keyFingerprint,
  parseScrupleTipConfig,
  type ValidScrupleTipConfig,
} from "./scruple-tip-config";
import { SCRUPLE_TIP_CONFIG_KIND, SCRUPLE_TIP_KIND } from "@/constants/kinds";
import type { NostrEvent } from "@/types/nostr";

const KEY = "0123456789abcdef".repeat(10) + "012345";
const PREV = "fedcba9876543210".repeat(10) + "fedcba";
const FED = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const GATEWAY = "https://mint.example.com";

const CANONICAL: unknown[] = [
  ["pubkey", KEY],
  ["pubkey_prev", PREV],
  ["mint", FED, GATEWAY],
  ["relay", "wss://relay.damus.io"],
  ["relay", "wss://nos.lol"],
];

function config(tags: unknown, kind = SCRUPLE_TIP_CONFIG_KIND): NostrEvent {
  return {
    id: "e".repeat(64),
    pubkey: "b".repeat(64),
    created_at: 1_798_042_163,
    kind,
    tags,
    content: "",
    sig: "f".repeat(128),
  } as unknown as NostrEvent;
}

function valid(tags: unknown): ValidScrupleTipConfig {
  const parsed = parseScrupleTipConfig(config(tags));
  expect(parsed.status).toBe("valid");
  return parsed as ValidScrupleTipConfig;
}

const hex = (n: number, seed: number) =>
  Array.from({ length: n }, (_, i) => ((i * 7 + seed) % 16).toString(16)).join(
    "",
  );

describe("isScrupleTipConfig", () => {
  it("is just the kind", () => {
    expect(isScrupleTipConfig(config(CANONICAL))).toBe(true);
    expect(isScrupleTipConfig(config(CANONICAL, SCRUPLE_TIP_KIND))).toBe(false);
  });
});

describe("parseScrupleTipConfig", () => {
  it("reads the canonical spec event", () => {
    expect(parseScrupleTipConfig(config(CANONICAL))).toEqual({
      status: "valid",
      pubkey: KEY,
      prevKeys: [PREV],
      mints: [{ fedId: FED, gatewayUrl: GATEWAY }],
      relays: ["wss://relay.damus.io/", "wss://nos.lol/"],
      extraActiveKeys: false,
    });
  });

  it.each([
    ["no pubkey", [["mint", FED, GATEWAY]], "no active pubkey"],
    [
      "165 chars",
      [
        ["pubkey", KEY.slice(1)],
        ["mint", FED],
      ],
      "no active pubkey",
    ],
    [
      "167 chars",
      [
        ["pubkey", KEY + "0"],
        ["mint", FED],
      ],
      "no active pubkey",
    ],
    [
      "non-hex",
      [
        ["pubkey", KEY.slice(1) + "g"],
        ["mint", FED],
      ],
      "no active pubkey",
    ],
    [
      "only pubkey_prev",
      [
        ["pubkey_prev", KEY],
        ["mint", FED],
      ],
      "no active pubkey",
    ],
    ["no mint", [["pubkey", KEY]], "no federation listed"],
    [
      "63-char fed id",
      [
        ["pubkey", KEY],
        ["mint", FED.slice(1), GATEWAY],
      ],
      "no federation listed",
    ],
  ])("invalid: %s", (_label, tags, reason) => {
    expect(parseScrupleTipConfig(config(tags))).toEqual({
      status: "invalid",
      reason,
    });
  });

  it("the first active key wins and the extra one is flagged", () => {
    const parsed = valid([
      ["pubkey", KEY],
      ["pubkey", PREV],
      ["mint", FED],
    ]);
    expect(parsed.pubkey).toBe(KEY);
    expect(parsed.extraActiveKeys).toBe(true);
    // Only the FIRST pubkey tag counts: a bad first one is not rescued.
    expect(
      parseScrupleTipConfig(
        config([
          ["pubkey", "nope"],
          ["pubkey", KEY],
          ["mint", FED],
        ]),
      ).status,
    ).toBe("invalid");
  });

  it("dedupes prev keys, mints and relays; drops a prev equal to the active key", () => {
    const parsed = valid([
      ["pubkey", KEY],
      ["pubkey_prev", KEY],
      ["pubkey_prev", PREV],
      ["pubkey_prev", PREV.toUpperCase()],
      ["mint", FED, GATEWAY],
      ["mint", FED, "https://other.example"],
      ["relay", "wss://nos.lol"],
      ["relay", "wss://nos.lol/"],
      ["relay", " wss://nos.lol "],
    ]);
    expect(parsed.prevKeys).toEqual([PREV]);
    expect(parsed.mints).toEqual([{ fedId: FED, gatewayUrl: GATEWAY }]);
    expect(parsed.relays).toEqual(["wss://nos.lol/"]);
  });

  it("caps prev keys, mints and relays at 16", () => {
    const tags: unknown[] = [["pubkey", KEY]];
    for (let i = 0; i < 40; i++) {
      tags.push([
        "pubkey_prev",
        hex(150, i) + i.toString(16).padStart(16, "0"),
      ]);
      tags.push(["mint", hex(48, i) + i.toString(16).padStart(16, "0")]);
      tags.push(["relay", `wss://r${i}.example`]);
    }
    const parsed = valid(tags);
    expect(parsed.prevKeys).toHaveLength(MAX_PREV_KEYS);
    expect(parsed.mints).toHaveLength(MAX_MINTS);
    expect(parsed.relays).toHaveLength(MAX_RELAYS);
    expect(MAX_PREV_KEYS).toBe(16);
  });

  it("keeps only ws(s) relay URLs", () => {
    const parsed = valid([
      ["pubkey", KEY],
      ["mint", FED],
      ["relay", "https://x"],
      ["relay", "javascript:alert(1)"],
      ["relay", ""],
      ["relay", "wss://ok.example"],
    ]);
    expect(parsed.relays).toEqual(["wss://ok.example/"]);
  });

  it("lowercases hex keys and fed ids", () => {
    const parsed = valid([
      ["pubkey", KEY.toUpperCase()],
      ["pubkey_prev", PREV.toUpperCase()],
      ["mint", FED.toUpperCase()],
    ]);
    expect(parsed.pubkey).toBe(KEY);
    expect(parsed.prevKeys).toEqual([PREV]);
    expect(parsed.mints[0].fedId).toBe(FED);
  });

  it("clips strings before use", () => {
    const long = "https://mint.example/" + "a".repeat(1000);
    const parsed = valid([
      ["pubkey", KEY],
      ["mint", FED, long],
    ]);
    expect(parsed.mints[0].gatewayUrl).toHaveLength(MAX_CONFIG_TEXT);
    // A key padded past the clip length is no longer 166 hex characters.
    expect(
      parseScrupleTipConfig(config([["pubkey", KEY + "0".repeat(500)]])).status,
    ).toBe("invalid");
  });

  it("ignores tags that are not arrays of strings", () => {
    const junk = [["pubkey"], [1, 2], "x", null, ["mint", FED, 3]];
    expect(() => parseScrupleTipConfig(config(junk))).not.toThrow();
    expect(parseScrupleTipConfig(config(junk)).status).toBe("invalid");
    const parsed = valid([...junk, ["pubkey", KEY], ["mint", FED]]);
    expect(parsed.mints).toEqual([{ fedId: FED }]);
    for (const tags of [null, undefined, "tags", 7, {}]) {
      expect(parseScrupleTipConfig(config(tags)).status).toBe("invalid");
    }
    expect(parseScrupleTipConfig(null as unknown as NostrEvent).status).toBe(
      "invalid",
    );
  });

  it("never throws on random tags", () => {
    // Seeded LCG so a failure reproduces.
    let seed = 0x2579;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const names = ["pubkey", "pubkey_prev", "mint", "relay", "x", ""];
    const values: unknown[] = [
      KEY,
      PREV,
      FED,
      GATEWAY,
      "wss://ok.example",
      "javascript:alert(1)",
      "",
      "\u0000",
      "x".repeat(2000),
      1,
      null,
      undefined,
      {},
      [],
    ];
    const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
    for (let i = 0; i < 2000; i++) {
      const tags = Array.from({ length: Math.floor(rand() * 12) }, () =>
        rand() < 0.1
          ? pick(values)
          : [
              pick(names),
              ...Array.from({ length: Math.floor(rand() * 4) }, () =>
                pick(values),
              ),
            ],
      );
      expect(() => parseScrupleTipConfig(config(tags))).not.toThrow();
    }
  }, 30_000);
});

describe("getScrupleTipConfig", () => {
  it("parses once per event object", () => {
    let reads = 0;
    const event = config(undefined);
    Object.defineProperty(event, "tags", {
      get: () => {
        reads++;
        return CANONICAL;
      },
    });
    const first = getScrupleTipConfig(event);
    expect(first.status).toBe("valid");
    expect(getScrupleTipConfig(event)).toBe(first);
    expect(getScrupleTipConfig(event)).toBe(first);
    expect(reads).toBe(1);
    expect(first).toEqual(parseScrupleTipConfig(config(CANONICAL)));
  });

  it("does not throw on an event it cannot cache on", () => {
    const frozen = Object.freeze(config(CANONICAL));
    expect(getScrupleTipConfig(frozen)).toEqual(
      parseScrupleTipConfig(config(CANONICAL)),
    );
  });
});

describe("keyFingerprint", () => {
  it("is the first 8 hex chars and an ellipsis", () => {
    expect(keyFingerprint(KEY)).toBe("01234567…");
  });
});
