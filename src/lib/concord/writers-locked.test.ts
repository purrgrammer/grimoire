/**
 * CORD-03 §1 Locked Channels, the READ side, against the spec text at
 * `7e4eb23`: scoped certificates (`rcert`), what stands in a Locked window,
 * and the read address's quiet spans. Windows are written by hand;
 * `restricted-read.test.ts` drives the judge through the library's fold.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";

import { foldTimeline } from "./chat";
import {
  ADD_REACTIONS_BIT,
  CONNECT_BIT,
  inQuietSpan,
  judgeWrite,
  quietSpans,
  readLedgerSeal,
  readScopedCertificate,
  readUntilBelowQuiet,
  scopedCertificateDigest,
  scopedCertificateId,
  verifyScopedCertificate,
  writerCertificateId,
  type JudgedWrite,
  type WriterJudgment,
  type WriterWindowView,
  type WritersView,
} from "./writers";

const C01 = "01".repeat(32);
const C02 = "02".repeat(32);
const W04 = "04".repeat(32);
const SECRET05 = new Uint8Array(32).fill(0x05);

describe("scoped writer certificate (CORD-03 §1 test vector)", () => {
  const certifier = bytesToHex(schnorr.getPublicKey(SECRET05));
  const signature =
    "ec9f4cf12a0f5f09f199fdf776e4416859531e60e70c66ec477711c1f184fad59c913e6378b2be73d632c17223dc70a9acfcc930bd351bac461e2b521682c145";

  it("derives d and the event id for rights 131072 (ADD_REACTIONS)", () => {
    expect(ADD_REACTIONS_BIT).toBe(131072n);
    expect(bytesToHex(scopedCertificateDigest(C01, C02, 3, W04, 131072n))).toBe(
      "14129a75435ce645cd6c76d170f4ad61e88f54c0168a2deed48c9213b5eba10c",
    );
    expect(scopedCertificateId(C01, C02, 3, W04, certifier, 131072n)).toBe(
      "418f80ff45b3122867c508997774858af6ab99bc12f18afb97ff2c99ad8a7db0",
    );
  });

  it("verifies the vector's signature, and only over the rights it names", () => {
    const at = (rights: bigint, epoch = 3, writer = W04) =>
      verifyScopedCertificate(
        { signature, rights },
        C01,
        C02,
        epoch,
        writer,
        certifier,
      );
    expect(at(131072n)).toBe(true);
    expect(at(131072n | CONNECT_BIT)).toBe(false);
    expect(at(0n)).toBe(false);
    expect(at(131072n, 4)).toBe(false);
    expect(at(131072n, 3, "03".repeat(32))).toBe(false);
    // "Hex here is lowercase."
    expect(
      verifyScopedCertificate(
        { signature: signature.toUpperCase(), rights: 131072n },
        C01,
        C02,
        3,
        W04,
        certifier,
      ),
    ).toBe(false);
    // A whole certificate's signature is no scoped one.
    expect(
      verifyScopedCertificate(
        {
          signature:
            "cd1c3030e1220c539f1efb50d32e5b83432baa20eaa8709aa935050dc11a6ac6e25c3f9555b729cee65829fdbf1ba5e7656865a4fca860e42b05c8341922895a",
          rights: 0n,
        },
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
      verifyScopedCertificate(
        { signature: "zz", rights: 1n },
        C01,
        C02,
        3,
        W04,
        certifier,
      ),
    ).toBe(false);
    expect(
      verifyScopedCertificate(
        { signature, rights: -1n },
        C01,
        C02,
        3,
        W04,
        certifier,
      ),
    ).toBe(false);
    expect(
      verifyScopedCertificate(
        { signature, rights: 1n << 64n },
        C01,
        C02,
        3,
        W04,
        certifier,
      ),
    ).toBe(false);
    expect(
      verifyScopedCertificate(
        { signature, rights: 131072n },
        "nope",
        C02,
        3,
        W04,
        certifier,
      ),
    ).toBe(false);
    expect(
      verifyScopedCertificate(undefined, C01, C02, 3, W04, certifier),
    ).toBe(false);
  });

  it("reads the FIRST rcert, a malformed one counting as none", () => {
    expect(readScopedCertificate([["rcert", signature, "131072"]])).toEqual({
      signature,
      rights: 131072n,
    });
    expect(
      readScopedCertificate([
        ["rcert", signature, "0131072"],
        ["rcert", signature, "131072"],
      ]),
    ).toBeUndefined();
    expect(readScopedCertificate([["rcert", signature]])).toBeUndefined();
    expect(
      readScopedCertificate([["rcert", signature, "131072", "x"]]),
    ).toBeUndefined();
    expect(
      readScopedCertificate([["rcert", signature, "18446744073709551616"]]),
    ).toBeUndefined();
    expect(
      readScopedCertificate([["rcert", signature, "18446744073709551615"]])
        ?.rights,
    ).toBe((1n << 64n) - 1n);
    expect(readScopedCertificate([["rcert", "ab", "1"]])).toBeUndefined();
  });
});

// ── Judging a Locked window ──────────────────────────────────────────────────

const OWNER = "aa".repeat(32);
const MANAGER = "bb".repeat(32);
const WRITER_SK = new Uint8Array(32).fill(0x07);
const WRITER = bytesToHex(schnorr.getPublicKey(WRITER_SK));
const REACTOR_SK = new Uint8Array(32).fill(0x08);
const REACTOR = bytesToHex(schnorr.getPublicKey(REACTOR_SK));
const READER = "cc".repeat(32);
const CERT_SK = new Uint8Array(32).fill(0x09);
const CERTIFIER = bytesToHex(schnorr.getPublicKey(CERT_SK));
const ADDRESS = "dd".repeat(32);

const T0 = 1_800_000_000_000;
const MIN = 60_000;

const sign = (id: string) => bytesToHex(schnorr.sign(hexToBytes(id), CERT_SK));
const wholeCert = (author: string, epoch = 1) =>
  sign(writerCertificateId(C01, C02, epoch, author, CERTIFIER));
const scopedCert = (author: string, rights: bigint, epoch = 1) =>
  sign(scopedCertificateId(C01, C02, epoch, author, CERTIFIER, rights));

function lockedWindow(over: Partial<WriterWindowView> = {}): WriterWindowView {
  return {
    epoch: 1,
    writer: ADDRESS,
    from: T0,
    root: 0,
    certifier: CERTIFIER,
    stops: new Map(),
    locked: true,
    ...over,
  };
}

/** Open before T0, Locked writer epoch 1 from T0 (live). */
function lockedLedger(over: Partial<WritersView> = {}): WritersView {
  return {
    windows: [lockedWindow()],
    openWindows: [{ from: 0, to: T0 }],
    active: { epoch: 1, writer: ADDRESS, root: 0, locked: true },
    ...over,
  };
}

function judgment(over: Partial<WriterJudgment> = {}): WriterJudgment {
  return {
    communityIdHex: C01,
    channelIdHex: C02,
    owner: OWNER,
    nowMs: T0 + 60 * MIN,
    rootEpoch: 0,
    ledger: lockedLedger(),
    manages: (m) => m === MANAGER,
    canSend: () => true,
    isMember: () => true,
    ...over,
  };
}

const write = (
  author: string,
  ms: number,
  kind: number,
  tags: string[][] = [],
): JudgedWrite => ({ author, kind, ms, tags });

const atWriter = (extra: string[][]) => [["wepoch", "1"], ...extra];

describe("judgeWrite in a Locked window (CORD-03 §1)", () => {
  it("stands a reaction at the writer address on a scoped certificate holding ADD_REACTIONS", () => {
    const tags = atWriter([
      ["rcert", scopedCert(REACTOR, ADD_REACTIONS_BIT), "131072"],
    ]);
    expect(judgeWrite(write(REACTOR, T0 + 5 * MIN, 7, tags), judgment())).toBe(
      "stands",
    );
  });

  it("holds a reaction whose scoped certificate lacks ADD_REACTIONS", () => {
    const tags = atWriter([
      ["rcert", scopedCert(REACTOR, CONNECT_BIT), String(CONNECT_BIT)],
    ]);
    expect(judgeWrite(write(REACTOR, T0 + 30 * MIN, 7, tags), judgment())).toBe(
      "held",
    );
  });

  it("never lets a scoped certificate cover a post or an edit", () => {
    const rights = ADD_REACTIONS_BIT | CONNECT_BIT;
    const tags = atWriter([
      ["rcert", scopedCert(REACTOR, rights), String(rights)],
    ]);
    expect(judgeWrite(write(REACTOR, T0 + 30 * MIN, 9, tags), judgment())).toBe(
      "held",
    );
    expect(
      judgeWrite(write(REACTOR, T0 + 30 * MIN, 3302, tags), judgment()),
    ).toBe("held");
  });

  it("stands presence on CONNECT and a deletion on any scoped certificate", () => {
    const connect = atWriter([
      ["rcert", scopedCert(REACTOR, CONNECT_BIT), String(CONNECT_BIT)],
    ]);
    const none = atWriter([["rcert", scopedCert(REACTOR, 0n), "0"]]);
    expect(
      judgeWrite(write(REACTOR, T0 + 30 * MIN, 23313, connect), judgment()),
    ).toBe("stands");
    expect(
      judgeWrite(write(REACTOR, T0 + 30 * MIN, 23313, none), judgment()),
    ).toBe("held");
    expect(judgeWrite(write(REACTOR, T0 + 30 * MIN, 5, none), judgment())).toBe(
      "stands",
    );
  });

  it("lets a whole certificate cover every write", () => {
    const tags = atWriter([["wcert", wholeCert(WRITER)]]);
    for (const kind of [9, 7, 5, 23313]) {
      expect(
        judgeWrite(write(WRITER, T0 + 30 * MIN, kind, tags), judgment()),
      ).toBe("stands");
    }
  });

  it("refuses another member's scoped certificate", () => {
    const tags = atWriter([
      ["rcert", scopedCert(WRITER, ADD_REACTIONS_BIT), "131072"],
    ]);
    expect(judgeWrite(write(REACTOR, T0 + 30 * MIN, 7, tags), judgment())).toBe(
      "held",
    );
  });

  it("reads no scoped certificate in a window that only gates posting", () => {
    const tags = atWriter([
      ["rcert", scopedCert(REACTOR, ADD_REACTIONS_BIT), "131072"],
    ]);
    const unlocked = judgment({
      ledger: lockedLedger({
        windows: [lockedWindow({ locked: undefined })],
        active: { epoch: 1, writer: ADDRESS, root: 0, locked: false },
      }),
    });
    // Reactions stay at the read address there, so none stands here.
    expect(judgeWrite(write(REACTOR, T0 + 5 * MIN, 7, tags), unlocked)).toBe(
      "drop",
    );
    // And at the read address the Roster judges them, as before.
    expect(judgeWrite(write(REACTOR, T0 + 5 * MIN, 7), unlocked)).toBe(
      "roster",
    );
  });

  it("voids a scoped certificate from its stop on", () => {
    const tags = atWriter([
      ["rcert", scopedCert(REACTOR, ADD_REACTIONS_BIT), "131072"],
    ]);
    const j = judgment({
      ledger: lockedLedger({
        windows: [lockedWindow({ stops: new Map([[REACTOR, T0 + 3 * MIN]]) })],
      }),
    });
    expect(judgeWrite(write(REACTOR, T0 + 2 * MIN, 7, tags), j)).toBe("stands");
    expect(judgeWrite(write(REACTOR, T0 + 4 * MIN, 7, tags), j)).toBe("held");
  });

  it("moves reactions, deletions and presence off the read address", () => {
    // Inside the move's ten minutes the Roster vouches, by the bit the kind
    // needs.
    const bits = (allowed: string) =>
      judgment({
        canSend: (_m, kind) =>
          (kind === 7 && allowed.includes("r")) ||
          (kind === 23313 && allowed.includes("c")) ||
          kind === 5,
      });
    expect(judgeWrite(write(READER, T0 + 5 * MIN, 7), bits("r"))).toBe(
      "stands",
    );
    expect(judgeWrite(write(READER, T0 + 5 * MIN, 7), bits("c"))).toBe("held");
    expect(judgeWrite(write(READER, T0 + 5 * MIN, 23313), bits("c"))).toBe(
      "stands",
    );
    // Past the grace, nothing at the read address stands but the owner's and
    // a manager's posts (the quiet span, below).
    expect(judgeWrite(write(READER, T0 + 11 * MIN, 7), bits("rc"))).toBe(
      "drop",
    );
    expect(judgeWrite(write(READER, T0 + 11 * MIN, 5), bits("rc"))).toBe(
      "drop",
    );
  });
});

describe("quiet spans (CORD-03 §1)", () => {
  it("runs from ten minutes into a Locked run until the first unlocked window", () => {
    const view = lockedLedger({
      windows: [
        lockedWindow({ to: T0 + 30 * MIN }),
        lockedWindow({ epoch: 2, from: T0 + 30 * MIN, to: T0 + 60 * MIN }),
        lockedWindow({
          epoch: 3,
          from: T0 + 60 * MIN,
          to: T0 + 90 * MIN,
          locked: undefined,
        }),
      ],
      active: undefined,
    });
    // A fresh epoch inside the run continues it.
    expect(quietSpans(view)).toEqual([
      { from: T0 + 10 * MIN, to: T0 + 60 * MIN },
    ]);
  });

  it("starts a fresh run after an open stretch", () => {
    const view = lockedLedger({
      windows: [
        lockedWindow({ to: T0 + 30 * MIN }),
        lockedWindow({ epoch: 2, from: T0 + 40 * MIN }),
      ],
      openWindows: [
        { from: 0, to: T0 },
        { from: T0 + 30 * MIN, to: T0 + 40 * MIN },
      ],
    });
    expect(quietSpans(view)).toEqual([
      { from: T0 + 10 * MIN, to: T0 + 30 * MIN },
      { from: T0 + 50 * MIN },
    ]);
  });

  it("is none for a run shorter than ten minutes", () => {
    const view = lockedLedger({
      windows: [lockedWindow({ to: T0 + 5 * MIN })],
      active: undefined,
    });
    expect(quietSpans(view)).toEqual([]);
  });

  it("drops everything there unopened, but a post by the owner or a manager", () => {
    const j = judgment();
    expect(judgeWrite(write(READER, T0 + 20 * MIN, 9), j)).toBe("drop");
    // "a manager included": nobody reviews it either.
    expect(judgeWrite(write(OWNER, T0 + 20 * MIN, 9), j)).toBe("stands");
    expect(judgeWrite(write(MANAGER, T0 + 20 * MIN, 9), j)).toBe("stands");
    expect(judgeWrite(write(MANAGER, T0 + 20 * MIN, 7), j)).toBe("drop");
    // A manager away is none.
    expect(
      judgeWrite(
        write(MANAGER, T0 + 20 * MIN, 9),
        judgment({ isMember: (m) => m !== MANAGER }),
      ),
    ).toBe("drop");
    // The writer address is no quiet span.
    expect(
      judgeWrite(
        write(
          WRITER,
          T0 + 20 * MIN,
          9,
          atWriter([["wcert", wholeCert(WRITER)]]),
        ),
        j,
      ),
    ).toBe("stands");
    // Before the span, the in-flight grace still applies.
    expect(judgeWrite(write(READER, T0 + 9 * MIN, 9), j)).toBe("stands");
  });

  it("keeps the seal's run quiet once the run's entries retire", () => {
    // Retired: no root, no locked flag. The seal says a run began at T0.
    const view: WritersView = {
      windows: [
        {
          epoch: 1,
          writer: ADDRESS,
          from: T0,
          to: T0 + 60 * MIN,
          stops: new Map(),
        },
      ],
      openWindows: [{ from: T0 + 60 * MIN }],
      seal: { page: null, read: 0, until: T0 + 10 * MIN, run: T0, count: 0 },
    };
    expect(inQuietSpan(view, T0 + 30 * MIN)).toBe(true);
    expect(inQuietSpan(view, T0 + 5 * MIN)).toBe(false);
    expect(inQuietSpan(view, T0 + 61 * MIN)).toBe(false);
  });

  it("reads a malformed seal as none", () => {
    const ok = { page: "ab".repeat(32), read: 1, until: T0, run: T0, count: 3 };
    expect(readLedgerSeal(ok)).toEqual(ok);
    expect(readLedgerSeal({ ...ok, page: null })).toEqual({
      ...ok,
      page: null,
    });
    expect(readLedgerSeal({ ...ok, until: T0 + 10 * MIN + 1 })).toBeUndefined();
    expect(readLedgerSeal({ ...ok, count: undefined })).toBeUndefined();
    expect(readLedgerSeal({ ...ok, read: -1 })).toBeUndefined();
    expect(readLedgerSeal({ ...ok, run: 1.5 })).toBeUndefined();
    expect(readLedgerSeal({ ...ok, page: "zz" })).toBeUndefined();
    const { page: _page, ...noPage } = ok;
    expect(readLedgerSeal(noPage)).toBeUndefined();
    expect(readLedgerSeal("seal")).toBeUndefined();
    expect(readLedgerSeal(null)).toBeUndefined();
    expect(readLedgerSeal([ok])).toBeUndefined();
  });

  it("pages the read address by date only below a quiet span", () => {
    const spans = [
      { from: T0 + 10 * MIN, to: T0 + 30 * MIN },
      { from: T0 + 50 * MIN },
    ];
    const s = (ms: number) => Math.floor(ms / 1000);
    // From now (inside the open-ended span): below it.
    expect(readUntilBelowQuiet(undefined, spans, T0 + 60 * MIN)).toBe(
      s(T0 + 50 * MIN) - 1,
    );
    // Inside the first span: below it.
    expect(readUntilBelowQuiet(s(T0 + 20 * MIN), spans)).toBe(
      s(T0 + 10 * MIN) - 1,
    );
    // Between spans, and below both: untouched.
    expect(readUntilBelowQuiet(s(T0 + 40 * MIN), spans)).toBe(s(T0 + 40 * MIN));
    expect(readUntilBelowQuiet(s(T0), spans)).toBe(s(T0));
    expect(readUntilBelowQuiet(undefined, [], T0)).toBeUndefined();
    // Spans that meet step down through both.
    expect(
      readUntilBelowQuiet(s(T0 + 25 * MIN), [
        { from: T0 + 20 * MIN, to: T0 + 30 * MIN },
        { from: T0 + 10 * MIN, to: T0 + 20 * MIN },
      ]),
    ).toBe(s(T0 + 10 * MIN) - 1);
  });
});

describe("foldTimeline with a Locked window's reactions", () => {
  it("counts a reaction the ledger stands behind whatever ADD_REACTIONS the Roster now reads", () => {
    const base = {
      content: "",
      createdAt: Math.floor(T0 / 1000),
      channelIdHex: C02,
      epoch: 0n,
    };
    const msg = {
      ...base,
      rumorId: "11".repeat(32),
      author: WRITER,
      kind: 9,
      ms: T0,
      tags: [],
      content: "hi",
    };
    const reaction = (id: string, author: string) => ({
      ...base,
      rumorId: id,
      author,
      kind: 7,
      ms: T0 + 1,
      tags: [["e", msg.rumorId]],
      content: "+",
    });
    const t = foldTimeline(
      [
        msg,
        reaction("22".repeat(32), REACTOR),
        reaction("33".repeat(32), READER),
      ],
      {
        banned: new Set(),
        canDelete: () => false,
        canReact: () => false,
        judgeWrite: (ev) =>
          ev.author === REACTOR || ev.kind === 9 ? "stands" : "roster",
      },
    );
    expect([
      ...(t.reactions.get(msg.rumorId)?.get("+")?.reactors.keys() ?? []),
    ]).toEqual([REACTOR]);
  });
});
