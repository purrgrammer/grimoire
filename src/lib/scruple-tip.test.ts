import { describe, expect, it } from "vitest";
import { bytesToHex } from "@noble/hashes/utils.js";

import {
  MAX_NOTES,
  MAX_SCASH_LENGTH,
  decodeScash,
  formatGrains,
  parseScrupleTip,
  type InvalidScrupleTip,
  type ScrupleTip,
  type ValidScrupleTip,
} from "./scruple-tip";
import {
  FED_HEX,
  FED_ID,
  PK_LEN,
  RECEIVER_PK,
  RECIPIENT,
  SENDER,
  buildTip,
  encodeToken,
  fill,
  frame,
  p2pkLock,
  payload,
  varint,
  type TestToken,
} from "@/test/scruple-tip-fixtures";
import type { NostrEvent } from "@/types/nostr";

const lockedNote = (amount: bigint, extra: object = {}) => ({
  treeId: 1,
  leafIndex: 99,
  amount,
  secret: fill(0x33, 32),
  lock: p2pkLock(RECEIVER_PK),
  ...extra,
});

const token = (over: Partial<TestToken> = {}): TestToken => ({
  fedId: FED_ID,
  notes: [lockedNote(500n)],
  ...over,
});

function expectStatus<S extends ScrupleTip["status"]>(
  tip: ScrupleTip,
  status: S,
): S extends "invalid" ? InvalidScrupleTip : ValidScrupleTip {
  expect(tip.status, tip.status === "invalid" ? tip.reason : "").toBe(status);
  return tip as S extends "invalid" ? InvalidScrupleTip : ValidScrupleTip;
}

const withTags = (event: NostrEvent, tags: unknown[][]) =>
  ({ ...event, tags }) as unknown as NostrEvent;

describe("decodeScash", () => {
  it("decodes scruple-mint's own locked-token test case", () => {
    // token.rs `scash_token_strict_decode_rejects_…`, encoded here by the
    // test-only encoder rather than taken from a published string (none exist).
    const s = encodeToken({
      fedId: fill(0x22, 32),
      gatewayUrl: "https://g1.scruple.money",
      memo: "coffee",
      notes: [
        {
          treeId: 1,
          leafIndex: 99,
          amount: 500n,
          secret: fill(0x33, 32),
          lock: p2pkLock(
            fill(0x10, PK_LEN),
            1_800_000_000n,
            fill(0x20, PK_LEN),
          ),
        },
      ],
    });
    const r = decodeScash(s);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(bytesToHex(r.value.fedId)).toBe("22".repeat(32));
    expect(r.value.gatewayUrl).toBe("https://g1.scruple.money");
    expect(r.value.memo).toBe("coffee");
    expect(r.value.notes).toHaveLength(1);
    const [n] = r.value.notes;
    expect([n.treeId, n.leafIndex, n.amount, n.flags]).toEqual([
      1,
      99,
      500n,
      1,
    ]);
    expect(n.lockDesc).toHaveLength(175);
  });

  it("decodes scruple-mint's unlocked test case (2-byte varint amount)", () => {
    const r = decodeScash(
      encodeToken({
        fedId: fill(0x11, 32),
        gatewayUrl: "https://mint.scruple.money",
        notes: [
          {
            treeId: 0,
            leafIndex: 42,
            amount: 12_345_678n,
            secret: fill(0x77, 32),
            lock: null,
          },
        ],
      }),
    );
    expect(r.ok && r.value.notes[0].amount).toBe(12_345_678n);
    expect(r.ok && r.value.notes[0].lockDesc).toBeNull();
  });

  it("keeps amounts close to 2^62 exact", () => {
    const max = (1n << 62n) - 1n;
    const r = decodeScash(encodeToken(token({ notes: [lockedNote(max)] })));
    expect(r.ok && r.value.notes[0].amount).toBe(max);
  });

  const rejects: [string, () => string, RegExp][] = [
    [
      "a bad checksum",
      () => {
        const s = encodeToken(token());
        const last = s.at(-1) === "A" ? "B" : "A";
        return s.slice(0, -1) + last;
      },
      /checksum|base64/,
    ],
    [
      "a wrong prefix",
      () => "cashuA" + encodeToken(token()).slice(6),
      /scashA/,
    ],
    [
      "a lowercase prefix",
      () => "scasha" + encodeToken(token()).slice(6),
      /scashA/,
    ],
    [
      "a truncated payload",
      () => frame(payload(token()).slice(0, 60)),
      /truncated/,
    ],
    [
      "trailing bytes",
      () => frame(Uint8Array.from([...payload(token()), 0])),
      /trailing/,
    ],
    [
      "an overlong varint",
      () => {
        const p = payload(token({ gatewayUrl: "" }));
        // url_len 0 encoded as 0x80 0x00 instead of 0x00.
        const bytes = [...p.slice(0, 34), 0x80, 0x00, ...p.slice(35)];
        return frame(Uint8Array.from(bytes));
      },
      /overlong/,
    ],
    [
      "an amount of 2^62",
      () => encodeToken(token({ notes: [lockedNote(1n << 62n)] })),
      /amount/,
    ],
    [
      "an amount of 0",
      () => encodeToken(token({ notes: [lockedNote(0n)] })),
      /amount/,
    ],
    [
      "a leaf index of 2^28",
      () =>
        encodeToken(token({ notes: [lockedNote(1n, { leafIndex: 1 << 28 })] })),
      /leaf/,
    ],
    [
      "a tree id above u32",
      () =>
        encodeToken(token({ notes: [lockedNote(1n, { treeId: 2 ** 32 })] })),
      /tree/,
    ],
    [
      "reserved flag bits",
      () => encodeToken(token({ notes: [lockedNote(1n, { flags: 0x03 })] })),
      /flags/,
    ],
    ["version 2", () => encodeToken(token({ version: 2 })), /version/],
    ["suite 0", () => encodeToken(token({ suiteId: 0 })), /suite/],
    ["no notes", () => encodeToken(token({ notes: [] })), /no notes/],
    [
      "more notes than the cap",
      () =>
        encodeToken(
          token({
            notes: Array.from({ length: MAX_NOTES + 1 }, () => lockedNote(1n)),
          }),
        ),
      /too many notes for this view/,
    ],
    [
      "a 257-byte gateway url",
      () => encodeToken(token({ gatewayUrl: "x".repeat(257) })),
      /url/,
    ],
    [
      "a 257-byte memo",
      () => encodeToken(token({ memo: "x".repeat(257) })),
      /memo/,
    ],
    ["a padded base64 string", () => encodeToken(token()) + "=", /base64/],
    [
      "standard-alphabet base64",
      () =>
        encodeToken(token()).replace(/[-_]/g, "+") +
        (encodeToken(token()).match(/[-_]/) ? "" : "+"),
      /base64|checksum/,
    ],
    [
      "an oversized tag",
      () => "scashA" + "A".repeat(MAX_SCASH_LENGTH),
      /too large/,
    ],
    [
      "a varint with 11 bytes",
      () => {
        const p = payload(token({ gatewayUrl: "" }));
        const bytes = [
          ...p.slice(0, 34),
          ...Array(10).fill(0x80),
          0x00,
          ...p.slice(35),
        ];
        return frame(Uint8Array.from(bytes));
      },
      /varint/,
    ],
  ];

  it.each(rejects)("rejects %s", (_label, make, reason) => {
    const r = decodeScash(make());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(reason);
  });

  it("rejects non-strings", () => {
    for (const v of [undefined, null, 1, {}, []])
      expect(decodeScash(v).ok).toBe(false);
  });

  it("encoder sanity: 175 encodes as the two-byte varint AF 01", () => {
    expect(varint(175)).toEqual([0xaf, 0x01]);
  });
});

describe("parseScrupleTip", () => {
  it("valid: a well-formed token shows its amount, no config needed", () => {
    const e = "ab".repeat(32);
    const tip = expectStatus(parseScrupleTip(buildTip({ e, k: "1" })), "valid");
    expect(tip.totalGrains).toBe(5000n);
    expect(tip.sender).toBe(SENDER);
    expect(tip.recipient).toBe(RECIPIENT);
    expect(tip.targetEventId).toBe(e);
    expect(tip.fedId).toBe(FED_HEX);
    expect(tip).not.toHaveProperty("gatewayHost");
  });

  it("sums two notes", () => {
    const tip = expectStatus(
      parseScrupleTip(buildTip({ amounts: [1500n, 2500n] })),
      "valid",
    );
    expect(tip.totalGrains).toBe(4000n);
  });

  it("sums near 2^62 without losing precision", () => {
    const big = (1n << 62n) - 1n;
    const tip = expectStatus(
      parseScrupleTip(buildTip({ amounts: [big, big] })),
      "valid",
    );
    expect(tip.totalGrains.toString()).toBe("9223372036854775806");
  });

  it("ignores a lying amount tag: the decoded notes win", () => {
    const tip = expectStatus(
      parseScrupleTip(buildTip({ amountTag: "99999999999" })),
      "valid",
    );
    expect(tip.totalGrains).toBe(5000n);
  });

  it("lax: no lock, salt, federation or tag-count checks", () => {
    const scash = encodeToken({
      fedId: fill(0xc3, 32),
      notes: [{ amount: 7n, secret: fill(1, 32), lock: null }],
    });
    const base = buildTip({ scash });
    const event = withTags(base, [
      ...base.tags,
      ["p", SENDER],
      ["u", "c3".repeat(32)],
      ["u", "not a federation"],
      ["salt", "XYZ"],
      ["salt", "00".repeat(32)],
    ]);
    const tip = expectStatus(parseScrupleTip(event), "valid");
    expect(tip.totalGrains).toBe(7n);
    expect(tip.recipient).toBe(RECIPIENT);
  });

  it("takes the first scash tag", () => {
    const first = buildTip({ amounts: [11n] });
    const second = buildTip({ amounts: [22n] }).tags.find(
      (t) => t[0] === "scash",
    )!;
    const tip = parseScrupleTip(withTags(first, [...first.tags, second]));
    expect(expectStatus(tip, "valid").totalGrains).toBe(11n);
  });

  it("recipient is the first 64-hex p tag, if any", () => {
    const base = buildTip();
    const noP = base.tags.filter((t) => t[0] !== "p");
    const tip = expectStatus(
      parseScrupleTip(withTags(base, [["p"], ["p", 5], ...noP])),
      "valid",
    );
    expect(tip.recipient).toBeUndefined();
  });

  it("invalid without a scash tag, and draws no amount", () => {
    const base = buildTip();
    const tip = expectStatus(
      parseScrupleTip(
        withTags(
          base,
          base.tags.filter((t) => t[0] !== "scash"),
        ),
      ),
      "invalid",
    );
    expect(tip.reason).toMatch(/scash/);
    expect(tip).not.toHaveProperty("totalGrains");
  });

  it("invalid: a malformed token says why", () => {
    const tip = expectStatus(
      parseScrupleTip(
        buildTip({ scash: "scashA" + "A".repeat(MAX_SCASH_LENGTH) }),
      ),
      "invalid",
    );
    expect(tip.reason).toMatch(/token rejected: token too large/);
  });

  it("invalid: garbage in every tag", () => {
    const garbage = [
      "",
      "x",
      "💥".repeat(100),
      "scashA",
      "0".repeat(65),
      "<script>",
    ];
    for (const g of garbage) {
      const event = withTags(
        buildTip(),
        ["scash", "salt", "p", "u", "amount", "e", "a", "k"].map((n) => [
          n,
          g,
          g,
        ]),
      );
      expectStatus(parseScrupleTip(event), "invalid");
    }
  });

  it("does not throw on structurally broken events", () => {
    const broken = [
      {},
      null,
      { tags: null },
      { tags: [null, 1, "x", [1, 2]], pubkey: 5 },
      { pubkey: SENDER, tags: [["p"], ["u"], ["scash"]] },
    ] as unknown as NostrEvent[];
    for (const e of broken) expect(parseScrupleTip(e).status).toBe("invalid");
  });

  it("never throws on random bytes or strings (seeded fuzz)", () => {
    let seed = 0x9322;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    const base = buildTip({ e: "ab".repeat(32) });
    const good = base.tags.find((t) => t[0] === "scash")![1];
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_=+/ ";
    const otherTags = base.tags.filter((t) => t[0] !== "scash");
    for (let i = 0; i < 3000; i++) {
      let scash: string;
      const mode = i % 3;
      if (mode === 0) {
        // Random bytes, correctly framed: exercises the payload parser.
        const bytes = Uint8Array.from(
          { length: rand() % 400 },
          () => rand() & 0xff,
        );
        scash = frame(bytes);
      } else if (mode === 1) {
        // A real token with random bytes flipped.
        const chars = good.split("");
        for (let j = 0; j < 1 + (rand() % 4); j++)
          chars[6 + (rand() % (chars.length - 6))] =
            alphabet[rand() % alphabet.length];
        scash = chars.join("");
      } else {
        scash =
          "scashA" +
          Array.from(
            { length: rand() % 300 },
            () => alphabet[rand() % alphabet.length],
          ).join("");
      }
      const event = { ...base, tags: [["scash", scash], ...otherTags] };
      expect(() => parseScrupleTip(event)).not.toThrow();
      expect(() => decodeScash(scash)).not.toThrow();
    }
    // Explicit budget: CI runners are several times slower than a laptop.
  }, 30_000);
});

describe("formatGrains", () => {
  it.each([
    [1n, "1 grain"],
    [5000n, "5,000 grains"],
    [99_999n, "99,999 grains"],
    [100_000n, "0.001 XSL"],
    [50_000_000n, "0.5 XSL"],
    [100_000_000n, "1 XSL"],
    [123_456_789_012n, "1,234.56789012 XSL"],
    [(1n << 62n) - 1n, "46,116,860,184.27387903 XSL"],
  ])("%s grains → %s", (grains, expected) => {
    expect(formatGrains(grains, "en-US")).toBe(expected);
  });

  it("uses the locale's separators", () => {
    expect(formatGrains(150_000_000n, "de-DE")).toBe("1,5 XSL");
    expect(formatGrains(5000n, "de-DE")).toBe("5.000 grains");
  });

  it("survives a bogus locale", () => {
    expect(() => formatGrains(5n, "not a locale!!")).not.toThrow();
  });
});
