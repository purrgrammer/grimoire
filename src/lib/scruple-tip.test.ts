import { describe, expect, it } from "vitest";
import { bytesToHex } from "@noble/hashes/utils.js";

import {
  MAX_NOTES,
  MAX_SCASH_LENGTH,
  decodeScash,
  formatGrains,
  parseScrupleTip,
  parseScrupleTipConfig,
  NO_TIP_CONFIG_REASON,
  resolveTipView,
  tipRecipient,
  type CheckedScrupleTip,
  type InvalidScrupleTip,
  type ScrupleTip,
} from "./scruple-tip";
import {
  FED_HEX,
  FED_ID,
  PK_LEN,
  PREV_RECEIVER_PK,
  RECEIVER_PK,
  RECIPIENT,
  SENDER,
  buildTip,
  buildTipConfig,
  commitment,
  encodeToken,
  fill,
  frame,
  p2pkLock,
  payload,
  varint,
  type TestToken,
} from "@/test/scruple-tip-fixtures";
import type { NostrEvent } from "@/types/nostr";

const config = (event = buildTipConfig()) =>
  parseScrupleTipConfig(event, 10022);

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
): S extends "invalid" ? InvalidScrupleTip : CheckedScrupleTip {
  expect(tip.status, tip.status === "invalid" ? tip.reason : "").toBe(status);
  return tip as S extends "invalid" ? InvalidScrupleTip : CheckedScrupleTip;
}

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
  it("valid: a single attributed note matched against the recipient's 10022", () => {
    const e = "ab".repeat(32);
    const tip = expectStatus(
      parseScrupleTip(buildTip({ e, k: "1" }), config()),
      "valid",
    );
    expect(tip.totalGrains).toBe(5000n);
    expect(tip.attributed).toBe(true);
    expect(tip.recipientChecked).toBe(true);
    expect(tip.sender).toBe(SENDER);
    expect(tip.recipient).toBe(RECIPIENT);
    expect(tip.targetEventId).toBe(e);
    expect(tip.fedId).toBe(FED_HEX);
    expect(tip).not.toHaveProperty("gatewayHost");
  });

  it("computes cm as the reference construction does", () => {
    const tip = expectStatus(
      parseScrupleTip(buildTip({ salt: null }), config()),
      "valid",
    );
    expect(tip.notes[0].cm).toBe(
      commitment(
        FED_ID,
        1,
        5000n,
        RECEIVER_PK,
        0n,
        fill(0, PK_LEN),
        fill(0x33, 32),
      ),
    );
  });

  it("sums two notes", () => {
    const tip = expectStatus(
      parseScrupleTip(buildTip({ amounts: [1500n, 2500n] }), config()),
      "valid",
    );
    expect(tip.totalGrains).toBe(4000n);
    expect(tip.notes.map((n) => n.amount)).toEqual([1500n, 2500n]);
  });

  it("sums near 2^62 without losing precision", () => {
    const big = (1n << 62n) - 1n;
    const tip = expectStatus(
      parseScrupleTip(buildTip({ amounts: [big, big] }), config()),
      "valid",
    );
    expect(tip.totalGrains).toBe(big * 2n);
    expect(tip.totalGrains.toString()).toBe("9223372036854775806");
  });

  it("ignores a lying amount tag: the decoded notes win", () => {
    const tip = expectStatus(
      parseScrupleTip(buildTip({ amountTag: "99999999999" }), config()),
      "valid",
    );
    expect(tip.totalGrains).toBe(5000n);
  });

  it("recipient-unchecked without a 10022, upgrading once it is given", () => {
    const event = buildTip();
    expectStatus(parseScrupleTip(event), "recipient-unchecked");
    expectStatus(parseScrupleTip(event, config()), "valid");
  });

  it("ignores a 10022 written by someone other than the recipient", () => {
    const foreign = config(buildTipConfig({ sk: fill(0x44, 32) }));
    expectStatus(parseScrupleTip(buildTip(), foreign), "recipient-unchecked");
  });

  it("refundable when a note has a locktime, with or without a 10022", () => {
    const event = buildTip({ locktime: 1_900_000_000n });
    const checked = expectStatus(
      parseScrupleTip(event, config()),
      "refundable",
    );
    expect(checked.recipientChecked).toBe(true);
    expect(checked.refundableGrains).toBe(5000n);
    const unchecked = expectStatus(parseScrupleTip(event), "refundable");
    expect(unchecked.recipientChecked).toBe(false);
  });

  it("invalid: token federation differs from the u tag", () => {
    const tip = expectStatus(
      parseScrupleTip(buildTip({ uTag: "b2".repeat(32) })),
      "invalid",
    );
    expect(tip.reason).toMatch(/u tag/);
  });

  it("invalid: receiver key not in the 10022", () => {
    const tip = expectStatus(
      parseScrupleTip(buildTip({ receiverPk: fill(0x99, PK_LEN) }), config()),
      "invalid",
    );
    expect(tip.reason).toMatch(/key/);
  });

  it("valid: receiver key listed as pubkey_prev", () => {
    const rotated = config(
      buildTipConfig({
        pubkey: "ee".repeat(83),
        prev: [bytesToHex(PREV_RECEIVER_PK)],
      }),
    );
    expectStatus(
      parseScrupleTip(buildTip({ receiverPk: PREV_RECEIVER_PK }), rotated),
      "valid",
    );
  });

  it("invalid: federation not listed in the 10022 mint tags", () => {
    const other = config(buildTipConfig({ mints: ["c3".repeat(32)] }));
    const tip = expectStatus(parseScrupleTip(buildTip(), other), "invalid");
    expect(tip.reason).toMatch(/federation/);
  });

  it("a 10022 with no mint tags is no config, and settles to invalid", () => {
    const none = config(buildTipConfig({ mints: [] }));
    expect(none).toBeUndefined();
    const view = resolveTipView(parseScrupleTip(buildTip(), none), true);
    expect(view.status).toBe("invalid");
    expect(view.status === "invalid" && view.reason).toBe(NO_TIP_CONFIG_REASON);
  });

  it("salt: wrong salt is invalid", () => {
    const tip = expectStatus(
      parseScrupleTip(buildTip({ saltTag: "00".repeat(32) }), config()),
      "invalid",
    );
    expect(tip.reason).toMatch(/salt/);
  });

  it("salt: a copied token under another sender is invalid", () => {
    const original = buildTip();
    const copied = buildTip({
      sk: fill(0x55, 32),
      scash: original.tags.find((t) => t[0] === "scash")![1],
    });
    expectStatus(parseScrupleTip(copied, config()), "invalid");
  });

  it("salt: retargeting an attributed token to another event is invalid", () => {
    const original = buildTip({ e: "ab".repeat(32) });
    const moved = buildTip({
      e: "cd".repeat(32),
      scash: original.tags.find((t) => t[0] === "scash")![1],
    });
    expectStatus(parseScrupleTip(moved, config()), "invalid");
  });

  it("salt: absent is valid but unattributed", () => {
    const tip = expectStatus(
      parseScrupleTip(buildTip({ salt: null }), config()),
      "valid",
    );
    expect(tip.attributed).toBe(false);
  });

  it("salt: malformed is invalid", () => {
    expectStatus(parseScrupleTip(buildTip({ saltTag: "XYZ" })), "invalid");
  });

  it("salt binds the a tag too", () => {
    const a = `30023:${RECIPIENT}:post`;
    expectStatus(parseScrupleTip(buildTip({ a }), config()), "valid");
    const original = buildTip({ a });
    const moved = buildTip({
      a: `30023:${RECIPIENT}:other`,
      scash: original.tags.find((t) => t[0] === "scash")![1],
    });
    expectStatus(parseScrupleTip(moved, config()), "invalid");
  });

  it("invalid: an unlocked note", () => {
    const scash = encodeToken({
      fedId: FED_ID,
      notes: [{ amount: 1n, secret: fill(1, 32), lock: null }],
    });
    const tip = expectStatus(
      parseScrupleTip(buildTip({ salt: null, scash })),
      "invalid",
    );
    expect(tip.reason).toMatch(/not locked/);
  });

  it("invalid: lock_len other than 175", () => {
    const lock = Uint8Array.from([...p2pkLock(RECEIVER_PK), 0]);
    const scash = encodeToken({
      fedId: FED_ID,
      notes: [{ amount: 1n, secret: fill(1, 32), lock }],
    });
    expectStatus(parseScrupleTip(buildTip({ salt: null, scash })), "invalid");
  });

  it("invalid: a 175-byte lock with the wrong tag", () => {
    const lock = p2pkLock(RECEIVER_PK);
    lock[0] = 0x02;
    const scash = encodeToken({
      fedId: FED_ID,
      notes: [{ amount: 1n, secret: fill(1, 32), lock }],
    });
    expectStatus(parseScrupleTip(buildTip({ salt: null, scash })), "invalid");
  });

  it("invalid: an oversized scash tag", () => {
    const tip = expectStatus(
      parseScrupleTip(
        buildTip({ scash: "scashA" + "A".repeat(MAX_SCASH_LENGTH) }),
      ),
      "invalid",
    );
    expect(tip.reason).toMatch(/too large/);
  });

  it("invalid: duplicated required tags", () => {
    const extra = buildTip();
    for (const name of ["p", "u", "scash", "salt"]) {
      const dup = {
        ...extra,
        tags: [...extra.tags, extra.tags.find((t) => t[0] === name)!],
      };
      expectStatus(parseScrupleTip(dup), "invalid");
    }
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
      const event = {
        ...buildTip(),
        tags: ["scash", "salt", "p", "u", "amount", "e", "a", "k"].map((n) => [
          n,
          g,
          g,
        ]),
      };
      expectStatus(parseScrupleTip(event), "invalid");
    }
  });

  it("does not throw on structurally broken events", () => {
    const broken = [
      {},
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
    // Loop-invariant: building a config signs an event, so build it once.
    const cfg = config();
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
      expect(() => parseScrupleTip(event, cfg)).not.toThrow();
      expect(() => decodeScash(scash)).not.toThrow();
    }
    // Explicit budget: CI runners are several times slower than a laptop.
  }, 30_000);
});

describe("tipRecipient — one rule for the decoder and the 10022 lookup", () => {
  const withP = (...extra: unknown[][]) => {
    const tip = buildTip({
      receiverPk: fill(0x99, PK_LEN),
      amounts: [(1n << 62n) - 1n],
    });
    return { ...tip, tags: [...tip.tags, ...extra] } as unknown as NostrEvent;
  };

  it("is the only p tag's value", () => {
    expect(tipRecipient(buildTip())).toBe(RECIPIENT);
  });

  it.each([
    ["a valueless p tag", [["p"]]],
    ["a numeric p tag", [["p", 5]]],
    ["a second valid p tag", [["p", SENDER]]],
  ])(
    "is undefined with %s, and the tip is invalid even with a 10022",
    (_l, extra) => {
      const event = withP(...extra);
      expect(tipRecipient(event)).toBeUndefined();
      const tip = expectStatus(parseScrupleTip(event, config()), "invalid");
      expect(tip.reason).toMatch(/recipient/);
    },
  );

  it('review repro: 2^62-1 grains to an unlisted key, plus ["p"], ends invalid', () => {
    const event = withP(["p"]);
    expect(resolveTipView(parseScrupleTip(event, config()), true).status).toBe(
      "invalid",
    );
    expect(resolveTipView(parseScrupleTip(event), false).status).toBe(
      "invalid",
    );
  });
});

describe("resolveTipView — no amount without the recipient's 10022", () => {
  it("checking while the 10022 is loading: no amount fields at all", () => {
    const view = resolveTipView(parseScrupleTip(buildTip()), false);
    expect(view.status).toBe("checking-recipient");
    expect(view).not.toHaveProperty("totalGrains");
    expect(view).not.toHaveProperty("notes");
  });

  it("invalid once the lookup settles with nothing", () => {
    const view = resolveTipView(parseScrupleTip(buildTip()), true);
    expect(view.status === "invalid" && view.reason).toBe(NO_TIP_CONFIG_REASON);
    expect(view).not.toHaveProperty("totalGrains");
  });

  it("refundable without a 10022 is not shown either", () => {
    const tip = parseScrupleTip(buildTip({ locktime: 1_900_000_000n }));
    expect(resolveTipView(tip, false).status).toBe("checking-recipient");
  });

  it("matched tips pass through unchanged", () => {
    const tip = parseScrupleTip(buildTip(), config());
    expect(resolveTipView(tip, false)).toBe(tip);
    expect(resolveTipView(tip, true)).toBe(tip);
  });
});

describe("parseScrupleTipConfig", () => {
  it.each([
    [
      "no pubkey tag",
      () => ({ ...buildTipConfig(), tags: [["mint", FED_HEX]] }),
    ],
    [
      "two pubkey tags",
      () => {
        const c = buildTipConfig();
        return { ...c, tags: [...c.tags, ["pubkey", "ee".repeat(83)]] };
      },
    ],
    ["a malformed pubkey", () => buildTipConfig({ pubkey: "ab".repeat(10) })],
    ["no mint tag", () => buildTipConfig({ mints: [] })],
    [
      "only malformed mint tags",
      () => buildTipConfig({ mints: ["nothex", "AB".repeat(32)] }),
    ],
  ])("is unusable with %s", (_l, make) => {
    expect(parseScrupleTipConfig(make() as NostrEvent, 10022)).toBeUndefined();
  });

  it("collects pubkey, pubkey_prev and mint; skips malformed tags", () => {
    const c = config(
      buildTipConfig({
        prev: ["aa".repeat(83), "short", "AA".repeat(83)],
        mints: [FED_HEX, "nothex"],
      }),
    )!;
    expect(c.owner).toBe(RECIPIENT);
    expect([...c.receiverKeys].sort()).toEqual(
      [bytesToHex(RECEIVER_PK), "aa".repeat(83)].sort(),
    );
    expect([...c.federations]).toEqual([FED_HEX]);
  });

  it("returns undefined for other kinds and missing events", () => {
    expect(parseScrupleTipConfig(undefined, 10022)).toBeUndefined();
    expect(parseScrupleTipConfig(buildTip(), 10022)).toBeUndefined();
  });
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
