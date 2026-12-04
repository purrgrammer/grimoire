import { finalizeEvent, generateSecretKey } from "nostr-tools/pure";
import { beforeEach, describe, expect, it } from "vitest";

import {
  openSealPage,
  readSealPageBody,
  recordSealedRumors,
  recordSealPage,
  refuseSealPage,
  resetSealedHistory,
  SEAL_CHAIN_MAX_PAGES,
  sealChainOf,
  sealedRumorIds,
  type WalkedPage,
} from "./sealed-history";
import { judgeWrite, type WriterJudgment } from "./writers";

const C = "11".repeat(32);
const CH = "22".repeat(32);
const id = (n: number) => n.toString(16).padStart(64, "0");

function body(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    ids: id(1) + id(2),
    range: [100, 200],
    next: [id(9), 0],
    ...over,
  });
}

function walked(
  n: number,
  next: number | null,
  rumors: string[] = [],
): WalkedPage {
  return {
    id: id(n),
    epoch: 0,
    plane: "aa".repeat(32),
    signer: "bb".repeat(32),
    ids: [],
    range: [n, n],
    next: next === null ? null : { id: id(next), epoch: 0 },
    rumors: new Map(rumors.map((r) => [r, { ms: 0, post: true }])),
    listed: true,
  };
}

const seal = (page: number | null) => ({
  page: page === null ? null : id(page),
  read: 0,
  until: 10_000,
  run: 5_000,
  count: 0,
});

beforeEach(() => resetSealedHistory());

describe("seal page content (CORD-03 §1)", () => {
  it("reads a well-formed page", () => {
    expect(readSealPageBody(body())).toEqual({
      ids: [id(1), id(2)],
      range: [100, 200],
      next: { id: id(9), epoch: 0 },
    });
    expect(readSealPageBody(body({ ids: "", next: null }))?.next).toBeNull();
  });

  it("reads a malformed page as none", () => {
    for (const bad of [
      body({ ids: id(1).slice(1) }), // not whole ids
      body({ ids: id(1).toUpperCase().replace(/0/g, "A") }), // not lowercase
      body({ ids: [id(1)] }), // not a string
      body({ ids: id(1).repeat(301) }), // more than 300
      body({ range: [200, 100] }), // reversed
      body({ range: [100] }),
      body({ range: [-1, 100] }),
      body({ next: [id(9)] }),
      body({ next: ["zz", 0] }),
      body({ next: [id(9), -1] }),
      body({ next: undefined }), // missing
      "[]",
      "not json",
    ]) {
      expect(readSealPageBody(bad)).toBeUndefined();
    }
    expect(
      readSealPageBody(body({ ids: id(1).repeat(300) }))?.ids,
    ).toHaveLength(300);
  });
});

describe("the seal chain a session walked", () => {
  it("names nothing before the first page lands", () => {
    expect(sealChainOf(C, CH, seal(1))).toEqual({
      pages: [],
      state: "pending",
      next: { id: id(1), epoch: 0 },
    });
    expect(sealedRumorIds(C, CH, seal(1)).size).toBe(0);
    expect(sealChainOf(C, CH, seal(null)).state).toBe("complete");
  });

  it("follows pages and gathers the rumors they named", () => {
    recordSealPage(C, CH, walked(1, 2, ["r1"]));
    recordSealPage(C, CH, walked(2, null));
    recordSealedRumors(C, CH, id(2), [{ rumorId: "r2", ms: 0, post: true }]);
    expect(sealChainOf(C, CH, seal(1)).state).toBe("complete");
    expect([...sealedRumorIds(C, CH, seal(1))].sort()).toEqual(["r1", "r2"]);
    // A seal whose chain starts lower names only what is below it.
    expect([...sealedRumorIds(C, CH, seal(2))]).toEqual(["r2"]);
  });

  it("ends a cycle, keeping what came before it", () => {
    recordSealPage(C, CH, walked(1, 2, ["r1"]));
    recordSealPage(C, CH, walked(2, 1, ["r2"]));
    const chain = sealChainOf(C, CH, seal(1));
    expect(chain.state).toBe("ended");
    expect(chain.pages.map((p) => p.id)).toEqual([id(1), id(2)]);
  });

  it("ends at a refused or missing page", () => {
    recordSealPage(C, CH, walked(1, 2, ["r1"]));
    refuseSealPage(C, CH, id(2), "signer");
    expect(sealChainOf(C, CH, seal(1)).state).toBe("ended");
    expect([...sealedRumorIds(C, CH, seal(1))]).toEqual(["r1"]);
  });

  it("doesn't take a page opened under another read epoch", () => {
    recordSealPage(C, CH, { ...walked(1, null), epoch: 3 });
    expect(sealChainOf(C, CH, seal(1)).state).toBe("pending");
  });

  it("stops at the cap", () => {
    for (let n = 1; n <= SEAL_CHAIN_MAX_PAGES + 5; n++) {
      recordSealPage(C, CH, walked(n, n + 1));
    }
    const chain = sealChainOf(C, CH, seal(1));
    expect(chain.state).toBe("ended");
    expect(chain.pages).toHaveLength(SEAL_CHAIN_MAX_PAGES);
  });
});

describe("judging the read address below `until`", () => {
  const owner = "0f".repeat(32);
  const j = (sealed?: Set<string>): WriterJudgment => ({
    communityIdHex: C,
    channelIdHex: CH,
    owner,
    nowMs: 20_000,
    rootEpoch: 0,
    ledger: {
      windows: [
        {
          epoch: 1,
          writer: "aa".repeat(32),
          from: 5_000,
          root: 0,
          stops: new Map(),
          locked: true,
        },
      ],
      openWindows: [{ from: 0, to: 5_000 }],
      active: { epoch: 1, writer: "aa".repeat(32), root: 0, locked: true },
      seal: seal(1),
    },
    manages: (m) => m === owner,
    canSend: () => true,
    isMember: () => true,
    ...(sealed ? { sealed } : {}),
  });
  const post = (rumorId: string, author: string, ms: number) => ({
    rumorId,
    author,
    kind: 9,
    ms,
    tags: [],
  });

  it("stands a listed post, sets aside an unlisted one, the owner's included", () => {
    const member = "1f".repeat(32);
    expect(
      judgeWrite(post("listed", member, 1_000), j(new Set(["listed"]))),
    ).toBe("stands");
    expect(
      judgeWrite(post("other", member, 1_000), j(new Set(["listed"]))),
    ).toBe("drop");
    expect(judgeWrite(post("other", owner, 1_000), j(new Set()))).toBe("drop");
    // No walk at all: hidden, not let through.
    expect(judgeWrite(post("listed", member, 1_000), j())).toBe("drop");
  });

  it("leaves the writer address and the read address above `until` to the ledger", () => {
    const member = "1f".repeat(32);
    expect(
      judgeWrite(
        { ...post("w", member, 1_000), tags: [["wepoch", "1"]] },
        j(new Set()),
      ),
    ).not.toBe("drop");
    // Above `until`, inside the quiet span: dropped as quiet, a post by the
    // owner still standing.
    expect(judgeWrite(post("q", owner, 16_000), j(new Set()))).toBe("stands");
  });
});

describe("opening a page as named", () => {
  const wrapOf = (content: string) =>
    finalizeEvent(
      { kind: 1059, content, tags: [], created_at: 1_700_000_000 },
      generateSecretKey(),
    );
  const channel = { idHex: CH, streams: [] };

  it("refuses a page served under an id it doesn't hash to", () => {
    const w = wrapOf("x");
    expect(
      openSealPage(
        { ...w, content: "y" },
        { id: w.id, epoch: 0 },
        channel,
        () => true,
        1,
      ),
    ).toBe("id");
  });

  it("refuses an oversized page before opening it", () => {
    const w = wrapOf("x".repeat(65_537));
    expect(
      openSealPage(w, { id: w.id, epoch: 0 }, channel, () => true, 1),
    ).toBe("oversized");
  });

  it("refuses a page no held plane at its epoch signs", () => {
    const w = wrapOf("x");
    expect(
      openSealPage(w, { id: w.id, epoch: 0 }, channel, () => true, 1),
    ).toBe("plane");
  });
});

describe("a page whose listed wraps were never fetched", () => {
  it("is named as still owing its fetch", () => {
    recordSealPage(C, CH, { ...walked(1, null), listed: false });
    expect(sealChainOf(C, CH, seal(1)).unlisted?.id).toBe(id(1));
    recordSealPage(C, CH, { ...walked(1, null), listed: true });
    expect(sealChainOf(C, CH, seal(1)).unlisted).toBeUndefined();
  });
});
