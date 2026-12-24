import { describe, expect, it, vi } from "vitest";

import {
  MAX_RAILS,
  getScrupleOrder,
  grainsToSats,
  isOrderExpired,
  isScrupleOrder,
  parseScrupleOrder,
  type ScrupleOrder,
  type ValidScrupleOrder,
} from "./scruple-order";
import { getOrderType } from "./nip69-helpers";
import type { NostrEvent } from "@/types/nostr";

/** The owner's example, verbatim: a real, public Scruple Talk order. */
const OWNER_EVENT: NostrEvent = {
  pubkey: "ee6ea13ab9fe5c4a68eaf9b1a34fe014a66b40117c50ee2a614f4cda959b6e74",
  content: "",
  id: "84e3509f42d54bc0320b9502c3a5e402408f929172b0c28614795b9890673fba",
  created_at: 1798042163,
  kind: 38383,
  sig: "8ede455a4cf25c1b9104061942dcbc88728b3c6e98e2d24a31d7b5797ebc59e0a5e03de490afb8b5b8df295ffbf4cb1f77920bdb2c2615921067e81710a9477f",
  tags: [
    ["-"],
    ["d", "ord_mxw4lpz1_a783b5360323"],
    ["side", "buy"],
    ["status", "open"],
    ["min_grains", "100000000"],
    ["max_grains", "500000000"],
    ["sats_per_xsl", "9999"],
    ["btc_rail", "btc-lightning"],
    ["xsl_rail", "xsl-l1"],
    ["client", "scruple-talk"],
  ],
};

function order(
  tags: string[][],
  content = "",
  base: string[][] = OWNER_EVENT.tags,
): NostrEvent {
  // Replace base tags by name with the overrides, keep the rest.
  const names = new Set(tags.map((t) => t[0]));
  return {
    ...OWNER_EVENT,
    content,
    tags: [...base.filter((t) => !names.has(t[0])), ...tags],
  };
}

function valid(result: ScrupleOrder): ValidScrupleOrder {
  if (result.status !== "valid")
    throw new Error(`expected valid, got ${result.reason}`);
  return result;
}

describe("parseScrupleOrder: the owner's event", () => {
  it("parses side, range, rate, rails and totals", () => {
    const o = valid(parseScrupleOrder(OWNER_EVENT));
    expect(o.side).toBe("buy");
    expect(o.orderStatus).toBe("open");
    expect(o.orderStatusKnown).toBe(true);
    expect(o.minGrains).toBe(100_000_000n); // 1 XSL
    expect(o.maxGrains).toBe(500_000_000n); // 5 XSL
    expect(o.satsPerXsl).toBe(9_999n);
    expect(o.btcRails).toEqual([{ value: "btc-lightning", known: true }]);
    expect(o.xslRails).toEqual([{ value: "xsl-l1", known: true }]);
    expect(o.minSats).toBe(9_999n);
    expect(o.maxSats).toBe(49_995n);
    expect(o.orderId).toBe("ord_mxw4lpz1_a783b5360323");
    expect(o.orderIdValid).toBe(true);
    expect(o.client).toBe("scruple-talk");
    expect(o.expiresAt).toBeUndefined();
    expect(o.notes).toBe("");
  });

  it("is a Scruple order and has no NIP-69 type", () => {
    expect(isScrupleOrder(OWNER_EVENT)).toBe(true);
    expect(getOrderType(OWNER_EVENT)).toBeUndefined();
  });
});

describe("parseScrupleOrder: variants", () => {
  it("sell side", () => {
    expect(valid(parseScrupleOrder(order([["side", "sell"]]))).side).toBe(
      "sell",
    );
  });

  it.each(["paused", "filled", "cancelled"])("status %s", (status) => {
    const o = valid(parseScrupleOrder(order([["status", status]])));
    expect(o.orderStatus).toBe(status);
    expect(o.orderStatusKnown).toBe(true);
  });

  it("keeps an unknown status as untrusted text", () => {
    const o = valid(parseScrupleOrder(order([["status", "teleported"]])));
    expect(o.orderStatus).toBe("teleported");
    expect(o.orderStatusKnown).toBe(false);
  });

  it("ecash rail and multiple rails, unknown ones flagged", () => {
    const o = valid(
      parseScrupleOrder(
        order([
          ["btc_rail", "btc-onchain"],
          ["btc_rail", "btc-lightning"],
          ["btc_rail", "btc-onchain"],
          ["xsl_rail", "xsl-ecash"],
          ["xsl_rail", "xsl-l1"],
          ["xsl_rail", "carrier-pigeon"],
        ]),
      ),
    );
    expect(o.btcRails.map((r) => r.value)).toEqual([
      "btc-onchain",
      "btc-lightning",
    ]);
    expect(o.xslRails).toEqual([
      { value: "xsl-ecash", known: true },
      { value: "xsl-l1", known: true },
      { value: "carrier-pigeon", known: false },
    ]);
  });

  it("caps the rails list", () => {
    const many = Array.from({ length: 50 }, (_, i) => ["btc_rail", `r${i}`]);
    const o = valid(parseScrupleOrder(order(many)));
    expect(o.btcRails).toHaveLength(MAX_RAILS);
  });

  it("does not require rails or a valid d tag to render", () => {
    const o = valid(
      parseScrupleOrder(
        order(
          [["d", "has spaces <and> junk"]],
          "",
          OWNER_EVENT.tags.filter((t) => !/_rail$/.test(t[0])),
        ),
      ),
    );
    expect(o.btcRails).toEqual([]);
    expect(o.xslRails).toEqual([]);
    expect(o.orderIdValid).toBe(false);
  });

  it("duplicate tags take the first", () => {
    const e: NostrEvent = {
      ...OWNER_EVENT,
      tags: [["side", "sell"], ["sats_per_xsl", "100"], ...OWNER_EVENT.tags],
    };
    const o = valid(parseScrupleOrder(e));
    expect(o.side).toBe("sell");
    expect(o.satsPerXsl).toBe(100n);
  });

  it("reads expires_at and the clock decides expiry", () => {
    const o = valid(parseScrupleOrder(order([["expires_at", "1700000000"]])));
    expect(o.expiresAt).toBe(1_700_000_000);
    expect(isOrderExpired(o, 1_700_000_001)).toBe(true);
    expect(isOrderExpired(o, 1_600_000_000)).toBe(false);
  });

  it("ignores a garbage expires_at", () => {
    const o = valid(parseScrupleOrder(order([["expires_at", "soon"]])));
    expect(o.expiresAt).toBeUndefined();
  });
});

describe("discrimination", () => {
  it.each(["side", "sats_per_xsl"])(
    "without %s it is not a Scruple order and stays NIP-69",
    (name) => {
      const e: NostrEvent = {
        ...OWNER_EVENT,
        tags: OWNER_EVENT.tags.filter((t) => t[0] !== name),
      };
      expect(isScrupleOrder(e)).toBe(false);
      expect(parseScrupleOrder(e)).toEqual({
        status: "invalid",
        reason: "not a Scruple order",
      });
    },
  );

  it("a k tag keeps it on the NIP-69 path", () => {
    const e = order([["k", "sell"]]);
    expect(isScrupleOrder(e)).toBe(false);
    expect(getOrderType(e)).toBe("sell");
  });

  it("other kinds never match", () => {
    expect(isScrupleOrder({ ...OWNER_EVENT, kind: 1 })).toBe(false);
  });

  it("does not look at client", () => {
    expect(isScrupleOrder(order([["client", "something-else"]]))).toBe(true);
  });
});

describe("invalid numbers give a reason and no amount", () => {
  const bad = ["abc", "1e9", "-5", "9".repeat(40), "", " 1", "1.5", "0x10"];
  it.each(
    bad.flatMap((v) =>
      ["min_grains", "max_grains", "sats_per_xsl"].map((n) => [n, v]),
    ),
  )("%s = %j", (name, value) => {
    const r = parseScrupleOrder(order([[name, value]]));
    expect(r.status).toBe("invalid");
    if (r.status !== "invalid") return;
    expect(r.reason).toContain(name);
    expect(Object.keys(r).sort()).toEqual(["reason", "status"]);
  });

  it("zero rate is invalid", () => {
    expect(parseScrupleOrder(order([["sats_per_xsl", "0"]])).status).toBe(
      "invalid",
    );
  });

  it("max < min is invalid", () => {
    const r = parseScrupleOrder(
      order([
        ["min_grains", "500"],
        ["max_grains", "499"],
      ]),
    );
    expect(r).toEqual({
      status: "invalid",
      reason: "max_grains below min_grains",
    });
  });

  it("unknown side or missing status is invalid", () => {
    expect(parseScrupleOrder(order([["side", "hodl"]])).status).toBe("invalid");
    const noStatus: NostrEvent = {
      ...OWNER_EVENT,
      tags: OWNER_EVENT.tags.filter((t) => t[0] !== "status"),
    };
    expect(parseScrupleOrder(noStatus)).toEqual({
      status: "invalid",
      reason: "missing status",
    });
  });
});

describe("BigInt exactness", () => {
  it("at 2^53 and beyond", () => {
    const big = 2n ** 53n + 1n; // 9007199254740993, not a safe float
    const o = valid(
      parseScrupleOrder(
        order([
          ["min_grains", big.toString()],
          ["max_grains", (2n ** 64n - 1n).toString()],
          ["sats_per_xsl", "100000000"],
        ]),
      ),
    );
    expect(o.minGrains).toBe(big);
    expect(o.minSats).toBe(big); // 1 sat per grain
    expect(o.maxSats).toBe(2n ** 64n - 1n);
  });

  it("rounds half up", () => {
    expect(grainsToSats(50_000_000n, 1n)).toBe(1n); // 0.5 -> 1
    expect(grainsToSats(49_999_999n, 1n)).toBe(0n);
    expect(grainsToSats(150_000_000n, 3n)).toBe(5n); // 4.5 -> 5
  });
});

describe("never throws", () => {
  it("on hostile shapes", () => {
    const shapes = [
      null,
      undefined,
      {},
      { kind: 38383 },
      { kind: 38383, tags: "x" },
      { kind: 38383, tags: [null, 5, ["side"], ["sats_per_xsl", 7]] },
      {
        kind: 38383,
        tags: [
          ["side", "buy"],
          ["sats_per_xsl", "1"],
        ],
      },
    ];
    for (const s of shapes) {
      expect(() => parseScrupleOrder(s as unknown as NostrEvent)).not.toThrow();
      expect(() => getScrupleOrder(s as unknown as NostrEvent)).not.toThrow();
    }
  });

  it("on random tags (seeded fuzz)", () => {
    let seed = 0x38383;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    const names = [
      "side",
      "status",
      "min_grains",
      "max_grains",
      "sats_per_xsl",
      "btc_rail",
      "xsl_rail",
      "expires_at",
      "d",
      "k",
      "client",
    ];
    const values = [
      "buy",
      "sell",
      "open",
      "1",
      "0",
      "-1",
      "1e9",
      "9".repeat(25),
      "100000000",
      "",
      "\u0000",
      "<script>",
    ];
    for (let i = 0; i < 5_000; i++) {
      const tags: string[][] = [];
      const n = rand() % 14;
      for (let j = 0; j < n; j++) {
        tags.push([
          names[rand() % names.length],
          values[rand() % values.length],
        ]);
      }
      const r = parseScrupleOrder({ ...OWNER_EVENT, tags });
      expect(r.status === "valid" || r.status === "invalid").toBe(true);
      if (r.status === "valid") {
        expect(r.maxGrains >= r.minGrains).toBe(true);
        expect(r.satsPerXsl > 0n).toBe(true);
      }
    }
  }, 30_000);
});

describe("getScrupleOrder cache", () => {
  it("returns the same object and parses once", () => {
    const e: NostrEvent = { ...OWNER_EVENT, tags: [...OWNER_EVENT.tags] };
    const tagsSpy = vi.fn(() => e.tags);
    const tracked = Object.defineProperty({ ...e }, "tags", {
      get: tagsSpy,
      enumerable: true,
    }) as NostrEvent;
    const a = getScrupleOrder(tracked);
    const reads = tagsSpy.mock.calls.length;
    expect(reads).toBeGreaterThan(0);
    const b = getScrupleOrder(tracked);
    expect(b).toBe(a);
    expect(tagsSpy.mock.calls.length).toBe(reads);
  });

  it("a frozen event is parsed without throwing", () => {
    const frozen = Object.freeze({ ...OWNER_EVENT });
    expect(getScrupleOrder(frozen).status).toBe("valid");
  });
});
