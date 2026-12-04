/**
 * CORD-03 §1 writer certificates and "What stands", against the spec text at
 * `7e4eb23`. Windows are written by hand here; `restricted-read.test.ts`
 * drives the same judge through the library's ledger fold.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";

import type { OpenedEvent } from "./stream";
import {
  foldWriterDepartures,
  judgeWrite,
  type DepartureAuthority,
  type WriterDepartureSpan,
  readWriterCertificate,
  verifyWriterCertificate,
  writerCertificateDigest,
  writerCertificateId,
  writerEpochOf,
  type JudgedWrite,
  type WriterJudgment,
  type WritersView,
} from "./writers";

const C01 = "01".repeat(32);
const C02 = "02".repeat(32);
const W04 = "04".repeat(32);
const SECRET05 = new Uint8Array(32).fill(0x05);

describe("writer certificate (CORD-03 §1 test vector)", () => {
  const certifier = bytesToHex(schnorr.getPublicKey(SECRET05));
  const signature =
    "cd1c3030e1220c539f1efb50d32e5b83432baa20eaa8709aa935050dc11a6ac6e25c3f9555b729cee65829fdbf1ba5e7656865a4fca860e42b05c8341922895a";

  it("derives d, the certifier and the event id", () => {
    expect(bytesToHex(writerCertificateDigest(C01, C02, 3, W04))).toBe(
      "f49b5c7359b09366b5b96e074d2b7c5a84bd714a04bf0e6270d13c02d453e619",
    );
    expect(certifier).toBe(
      "62c0a046dacce86ddd0343c6d3c7c79c2208ba0d9c9cf24a6d046d21d21f90f7",
    );
    expect(writerCertificateId(C01, C02, 3, W04, certifier)).toBe(
      "1b6fcc32de4a485d7b0109b0e5dd91b7c676fcb26f7dc41c8c2bdc7e3f2cbe90",
    );
  });

  it("verifies the vector's signature, and nothing else", () => {
    expect(
      verifyWriterCertificate(signature, C01, C02, 3, W04, certifier),
    ).toBe(true);
    // Another epoch, author, Channel or certifier: not theirs.
    expect(
      verifyWriterCertificate(signature, C01, C02, 4, W04, certifier),
    ).toBe(false);
    expect(
      verifyWriterCertificate(
        signature,
        C01,
        C02,
        3,
        "03".repeat(32),
        certifier,
      ),
    ).toBe(false);
    expect(
      verifyWriterCertificate(signature, C01, C01, 3, W04, certifier),
    ).toBe(false);
    expect(verifyWriterCertificate(signature, C01, C02, 3, W04, W04)).toBe(
      false,
    );
    // "Hex here is lowercase."
    expect(
      verifyWriterCertificate(
        signature.toUpperCase(),
        C01,
        C02,
        3,
        W04,
        certifier,
      ),
    ).toBe(false);
  });

  it("never throws on malformed input", () => {
    expect(
      verifyWriterCertificate(undefined, C01, C02, 3, W04, certifier),
    ).toBe(false);
    expect(verifyWriterCertificate("zz", C01, C02, 3, W04, certifier)).toBe(
      false,
    );
    expect(
      verifyWriterCertificate(signature, "x", C02, 3, W04, certifier),
    ).toBe(false);
    expect(
      verifyWriterCertificate(signature, C01, C02, 0, W04, certifier),
    ).toBe(false);
    expect(
      verifyWriterCertificate(signature, C01, C02, 1.5, W04, certifier),
    ).toBe(false);
  });

  it("reads the FIRST wcert, a malformed one counting as none", () => {
    expect(readWriterCertificate([["wcert", signature]])).toBe(signature);
    expect(
      readWriterCertificate([
        ["wcert", "bad"],
        ["wcert", signature],
      ]),
    ).toBeUndefined();
    expect(readWriterCertificate([["wcert", signature, "x"]])).toBeUndefined();
    expect(readWriterCertificate([])).toBeUndefined();
  });

  it("reads wepoch once, canonical", () => {
    expect(writerEpochOf([["wepoch", "3"]])).toBe(3);
    expect(writerEpochOf([["wepoch", "03"]])).toBeUndefined();
    expect(writerEpochOf([["wepoch", "0"]])).toBeUndefined();
    expect(
      writerEpochOf([
        ["wepoch", "3"],
        ["wepoch", "3"],
      ]),
    ).toBeUndefined();
    expect(writerEpochOf([])).toBeUndefined();
  });
});

// ── Judging ──────────────────────────────────────────────────────────────────

const OWNER = "aa".repeat(32);
const MANAGER = "bb".repeat(32);
const WRITER_SK = new Uint8Array(32).fill(0x07);
const WRITER = bytesToHex(schnorr.getPublicKey(WRITER_SK));
const READER = "cc".repeat(32);
const CERT_SK = new Uint8Array(32).fill(0x09);
const CERTIFIER = bytesToHex(schnorr.getPublicKey(CERT_SK));
const ADDRESS = "dd".repeat(32);

const T0 = 1_800_000_000_000;
const MIN = 60_000;

function cert(author: string, epoch = 1): string {
  return bytesToHex(
    schnorr.sign(
      hexToBytes(writerCertificateId(C01, C02, epoch, author, CERTIFIER)),
      CERT_SK,
    ),
  );
}

/** Open before T0, writer epoch 1 from T0 (live), minted under root 0. */
function ledger(overrides: Partial<WritersView> = {}): WritersView {
  return {
    windows: [
      {
        epoch: 1,
        writer: ADDRESS,
        from: T0,
        root: 0,
        certifier: CERTIFIER,
        stops: new Map(),
      },
    ],
    openWindows: [{ from: 0, to: T0 }],
    active: { epoch: 1, writer: ADDRESS, root: 0, locked: false },
    ...overrides,
  };
}

function judgment(over: Partial<WriterJudgment> = {}): WriterJudgment {
  return {
    communityIdHex: C01,
    channelIdHex: C02,
    owner: OWNER,
    nowMs: T0 + 60 * MIN,
    rootEpoch: 0,
    ledger: ledger(),
    manages: (m) => m === MANAGER,
    canSend: () => true,
    isMember: () => true,
    ...over,
  };
}

function post(
  author: string,
  ms: number,
  tags: string[][] = [],
  kind = 9,
): JudgedWrite {
  return { author, kind, ms, tags };
}

const atWriter = (author: string, epoch = 1, sig = cert(author, epoch)) => [
  ["wepoch", String(epoch)],
  ["wcert", sig],
];

describe("judgeWrite (CORD-03 §1 What stands)", () => {
  it("leaves the read address outside writer windows to the Roster", () => {
    expect(judgeWrite(post(READER, T0 - MIN), judgment())).toBe("roster");
  });

  it("holds a read-address post inside a writer window, past the grace", () => {
    expect(judgeWrite(post(READER, T0 + 11 * MIN), judgment())).toBe("held");
  });

  it("stands a post in flight within ten minutes of the move, if the Roster lets them post", () => {
    expect(judgeWrite(post(READER, T0 + 9 * MIN), judgment())).toBe("stands");
    expect(
      judgeWrite(
        post(READER, T0 + 9 * MIN),
        judgment({ canSend: () => false }),
      ),
    ).toBe("held");
    // Only while the Channel is restricted.
    expect(
      judgeWrite(
        post(READER, T0 + 9 * MIN),
        judgment({ ledger: ledger({ active: undefined }) }),
      ),
    ).toBe("held");
  });

  it("stands the owner's and a manager's posts anywhere", () => {
    expect(judgeWrite(post(OWNER, T0 + 30 * MIN), judgment())).toBe("stands");
    expect(judgeWrite(post(MANAGER, T0 + 30 * MIN), judgment())).toBe("stands");
  });

  it("stands a certified writer-address post, whatever the Roster reads", () => {
    expect(
      judgeWrite(
        post(WRITER, T0 + 30 * MIN, atWriter(WRITER)),
        judgment({ canSend: () => false }),
      ),
    ).toBe("stands");
  });

  it("holds one with no certificate, or another author's", () => {
    expect(
      judgeWrite(post(WRITER, T0 + 30 * MIN, [["wepoch", "1"]]), judgment()),
    ).toBe("held");
    expect(
      judgeWrite(
        post(READER, T0 + 30 * MIN, atWriter(READER, 1, cert(WRITER))),
        judgment(),
      ),
    ).toBe("held");
  });

  it("judges an epoch that names no certifier on its window alone", () => {
    const windows = ledger().windows.map((w) => ({
      ...w,
      certifier: undefined,
    }));
    expect(
      judgeWrite(
        post(READER, T0 + 30 * MIN, [["wepoch", "1"]]),
        judgment({ ledger: ledger({ windows }) }),
      ),
    ).toBe("stands");
  });

  it("voids a certificate from its stop on", () => {
    const windows = ledger().windows.map((w) => ({
      ...w,
      stops: new Map([[WRITER, T0 + 20 * MIN]]),
    }));
    const j = judgment({ ledger: ledger({ windows }) });
    expect(judgeWrite(post(WRITER, T0 + 19 * MIN, atWriter(WRITER)), j)).toBe(
      "stands",
    );
    expect(judgeWrite(post(WRITER, T0 + 20 * MIN, atWriter(WRITER)), j)).toBe(
      "held",
    );
  });

  it("stands by the window alone before its end, however early", () => {
    expect(
      judgeWrite(post(WRITER, T0 - 5 * MIN, atWriter(WRITER)), judgment()),
    ).toBe("stands");
  });

  it("closes a window at its end", () => {
    const windows = ledger().windows.map((w) => ({ ...w, to: T0 + 40 * MIN }));
    const j = judgment({
      ledger: ledger({
        windows,
        openWindows: [{ from: 0, to: T0 }, { from: T0 + 40 * MIN }],
        active: undefined,
      }),
    });
    // At the reopened read address, the Roster judges again.
    expect(judgeWrite(post(READER, T0 + 50 * MIN), j)).toBe("roster");
    // At the old writer address, after its window, "anyone may post then".
    expect(judgeWrite(post(WRITER, T0 + 50 * MIN, [["wepoch", "1"]]), j)).toBe(
      "roster",
    );
  });

  // Spec over library: the library hands an uncertified writer-address post
  // dated before its window to the Roster; the spec stands one dated in an
  // open stretch only "when dated at or past its window's start".
  it("holds an uncertified writer-address post dated before its window", () => {
    expect(
      judgeWrite(post(READER, T0 - 5 * MIN, [["wepoch", "1"]]), judgment()),
    ).toBe("held");
  });

  it("holds a post at an address the ledger no longer names for its epoch", () => {
    // Review of #483: a fork switch can name epoch 1 at another address.
    const write = {
      ...post(WRITER, T0 + 30 * MIN, atWriter(WRITER)),
      writerAddress: "ee".repeat(32),
    };
    expect(judgeWrite(write, judgment())).toBe("held");
    expect(judgeWrite({ ...write, writerAddress: ADDRESS }, judgment())).toBe(
      "stands",
    );
  });

  it("holds a post at a writer epoch the ledger doesn't name", () => {
    expect(
      judgeWrite(post(WRITER, T0 + 30 * MIN, atWriter(WRITER, 2)), judgment()),
    ).toBe("held");
  });

  it("drops a post at a retired root's writer address after its cutover", () => {
    const j = judgment({
      rootEpoch: 1,
      rootCutoverMs: (root) => (root === 0 ? T0 + 30 * MIN : undefined),
    });
    expect(judgeWrite(post(WRITER, T0 + 31 * MIN, atWriter(WRITER)), j)).toBe(
      "drop",
    );
    expect(judgeWrite(post(WRITER, T0 + 29 * MIN, atWriter(WRITER)), j)).toBe(
      "stands",
    );
    // An unknown cutover is no permission.
    expect(
      judgeWrite(
        post(WRITER, T0 + 29 * MIN, atWriter(WRITER)),
        judgment({ rootEpoch: 1 }),
      ),
    ).toBe("drop");
  });

  it("keeps reactions at the read address, deletions wherever they land", () => {
    expect(judgeWrite(post(READER, T0 + 30 * MIN, [], 7), judgment())).toBe(
      "roster",
    );
    expect(
      judgeWrite(post(READER, T0 + 30 * MIN, [["wepoch", "1"]], 7), judgment()),
    ).toBe("drop");
    expect(
      judgeWrite(post(READER, T0 + 30 * MIN, [["wepoch", "1"]], 5), judgment()),
    ).toBe("roster");
  });

  it("judges edits like posts", () => {
    expect(judgeWrite(post(READER, T0 + 30 * MIN, [], 3302), judgment())).toBe(
      "held",
    );
    expect(
      judgeWrite(
        post(WRITER, T0 + 30 * MIN, atWriter(WRITER), 3302),
        judgment(),
      ),
    ).toBe("stands");
  });

  it("holds a read-address post in an era the ledger doesn't account for", () => {
    // A truncated ledger proves no open stretch before its first entry.
    expect(
      judgeWrite(
        post(READER, T0 - MIN),
        judgment({ ledger: ledger({ openWindows: [] }) }),
      ),
    ).toBe("held");
  });
});

// ── Departures (B2) ──────────────────────────────────────────────────────────

describe("foldWriterDepartures (CORD-03 §1 Departures)", () => {
  const KICKER = "ee".repeat(32);
  let id = 0;
  const gb = (
    author: string,
    kind: number,
    ms: number,
    content = "",
    tags: string[][] = [],
  ): OpenedEvent => ({
    rumorId: (++id).toString(16).padStart(64, "0"),
    author,
    kind,
    content,
    tags,
    ms,
    createdAt: Math.floor(ms / 1000),
  });
  const authority = (over: Partial<DepartureAuthority> = {}) => ({
    owner: OWNER,
    nowMs: T0 + 60 * MIN,
    isBanned: () => false,
    authorizesKick: (ev: OpenedEvent) => ev.author === KICKER,
    authorizesSnapshot: (ev: OpenedEvent) => ev.author === OWNER,
    ...over,
  });

  it("opens a span at a Leave and closes it at the next Join", () => {
    const spans = foldWriterDepartures(
      [
        gb(WRITER, 3306, T0 + MIN, "leave"),
        gb(WRITER, 3306, T0 + 5 * MIN, "join"),
        gb(WRITER, 3306, T0 + 9 * MIN, "leave"),
      ],
      authority(),
    );
    expect(spans.get(WRITER)).toEqual([
      { from: T0 + MIN, to: T0 + 5 * MIN },
      { from: T0 + 9 * MIN },
    ]);
  });

  it("records only authorized Kicks, and a snapshot listing them closes the span", () => {
    const spans = foldWriterDepartures(
      [
        gb(READER, 3309, T0 + MIN, "", [["p", WRITER]]), // not authorized
        gb(KICKER, 3309, T0 + 2 * MIN, "", [["p", WRITER]]),
        gb(OWNER, 3312, T0 + 3 * MIN, JSON.stringify([WRITER])),
        gb(READER, 3312, T0 + 4 * MIN, JSON.stringify([READER])), // no authority
      ],
      authority(),
    );
    expect(spans.get(WRITER)).toEqual([
      { from: T0 + 2 * MIN, to: T0 + 3 * MIN, kicks: [T0 + 2 * MIN] },
    ]);
    expect(spans.has(READER)).toBe(false);
  });

  it("never departs the owner, and ignores malformed and far-future entries", () => {
    const spans = foldWriterDepartures(
      [
        gb(OWNER, 3306, T0, "leave"),
        gb(KICKER, 3309, T0, "", [["p", OWNER]]),
        gb(KICKER, 3309, T0, "", [
          ["p", WRITER],
          ["p", READER],
        ]),
        gb(OWNER, 3312, T0, "{not json"),
        gb(WRITER, 3306, T0 + 3 * 60 * MIN, "leave"),
        gb(READER, 3306, T0, "bye"),
      ],
      authority(),
    );
    expect(spans.size).toBe(0);
  });

  it("drops a banned author's own entries", () => {
    const spans = foldWriterDepartures(
      [gb(WRITER, 3306, T0, "leave")],
      authority({ isBanned: (m) => m === WRITER }),
    );
    expect(spans.size).toBe(0);
  });
});

describe("judgeWrite with departures", () => {
  const atw = (ms: number) => post(WRITER, ms, atWriter(WRITER));
  const withSpans = (spans: WriterDepartureSpan[]) =>
    judgment({ departures: (m) => (m === WRITER ? spans : []) });

  it("holds a writer's post while they're away, and stands it once back", () => {
    const j = withSpans([{ from: T0 + 10 * MIN, to: T0 + 20 * MIN }]);
    expect(judgeWrite(atw(T0 + 5 * MIN), j)).toBe("stands");
    expect(judgeWrite(atw(T0 + 15 * MIN), j)).toBe("held");
    expect(judgeWrite(atw(T0 + 25 * MIN), j)).toBe("stands");
  });

  it("voids the epoch for good from a Kick inside it, whatever Join follows", () => {
    const j = withSpans([
      { from: T0 + 10 * MIN, to: T0 + 12 * MIN, kicks: [T0 + 10 * MIN] },
    ]);
    expect(judgeWrite(atw(T0 + 5 * MIN), j)).toBe("stands");
    expect(judgeWrite(atw(T0 + 30 * MIN), j)).toBe("held");
  });

  it("never counts a departure from before the window", () => {
    const j = withSpans([
      { from: T0 - 30 * MIN, to: T0 - 20 * MIN, kicks: [T0 - 30 * MIN] },
    ]);
    expect(judgeWrite(atw(T0 + 5 * MIN), j)).toBe("stands");
  });

  it("is no manager while away", () => {
    const j = judgment({
      departures: (m) => (m === MANAGER ? [{ from: T0 }] : []),
      isMember: (m) => m !== MANAGER,
    });
    expect(judgeWrite(post(MANAGER, T0 + 30 * MIN), j)).toBe("held");
  });
});
