/**
 * CORD-03 §1: planning a write's route to a writer address, against the spec
 * text at `7e4eb23`. Ledgers and keys are written by hand.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";

import { channelGroupKey, writerGroupKey } from "./derive";
import { KIND_DELETE, KIND_EDIT, KIND_MESSAGE, KIND_REACTION } from "./kinds";
import {
  planWriterRoute,
  WRITER_CERT_MISSING_NOTICE,
  WRITER_KEY_PENDING_NOTICE,
  WRITER_SCOPED_ONLY_NOTICE,
  type WriterKeyMaterial,
} from "./writer-send";
import {
  ADD_REACTIONS_BIT,
  CONNECT_BIT,
  scopedCertificateId,
  verifyWriterCertificate,
  writerCertificateId,
  type WritersView,
} from "./writers";

const COMMUNITY = "01".repeat(32);
const CHANNEL = "02".repeat(32);
const ME = bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(0x0c)));
const OTHER = bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(0x0d)));
const CERTIFIER_SK = new Uint8Array(32).fill(0x0e);
const CERTIFIER = bytesToHex(schnorr.getPublicKey(CERTIFIER_SK));
const SECRET = new Uint8Array(32).fill(0x21);
const EPOCH = 3;
const WRITER = writerGroupKey(SECRET, hexToBytes(CHANNEL), EPOCH).pk;
const READ = channelGroupKey(
  new Uint8Array(32).fill(0x44),
  hexToBytes(CHANNEL),
  0,
);

function ledger(locked = false, certifier: string | null = CERTIFIER) {
  return {
    windows: [
      {
        epoch: EPOCH,
        writer: WRITER,
        from: 1_000,
        root: 0,
        ...(certifier ? { certifier } : {}),
        stops: new Map<string, number>(),
        ...(locked ? { locked: true } : {}),
      },
    ],
    openWindows: [{ from: 0, to: 1_000 }],
    active: { epoch: EPOCH, writer: WRITER, root: 0, locked },
  } satisfies WritersView;
}

const sign = (id: string) =>
  bytesToHex(schnorr.sign(hexToBytes(id), CERTIFIER_SK));
const wholeFor = (member: string) =>
  sign(writerCertificateId(COMMUNITY, CHANNEL, EPOCH, member, CERTIFIER));
const scopedFor = (member: string, rights: bigint) => ({
  signature: sign(
    scopedCertificateId(COMMUNITY, CHANNEL, EPOCH, member, CERTIFIER, rights),
  ),
  rights,
});

const writerKey = (
  over: Partial<WriterKeyMaterial> = {},
): WriterKeyMaterial => ({
  channelIdHex: CHANNEL,
  kind: "writer",
  epoch: EPOCH,
  pubkey: WRITER,
  secret: SECRET,
  ...over,
});

function plan(
  kind: number,
  keys: WriterKeyMaterial[],
  l: WritersView = ledger(),
) {
  return planWriterRoute({
    communityIdHex: COMMUNITY,
    channelIdHex: CHANNEL,
    readStream: READ,
    self: ME,
    kind,
    ledger: l,
    keys,
  });
}

describe("planWriterRoute (CORD-03 §1)", () => {
  it("routes a post to the writer address: signed by the writer key, encrypted under the read key, wepoch + wcert", () => {
    const cert = wholeFor(ME);
    const p = plan(KIND_MESSAGE, [writerKey({ certificate: cert })]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.route.writerAddress).toBe(WRITER);
    expect(p.route.stream.pk).toBe(WRITER);
    expect(p.route.stream.convKey).toEqual(READ.convKey);
    expect(p.route.tags).toEqual([
      ["wepoch", String(EPOCH)],
      ["wcert", cert],
    ]);
  });

  it("waits for a key at the live epoch that derives to the ledger's address", () => {
    expect(plan(KIND_MESSAGE, [])).toEqual({
      ok: false,
      reason: WRITER_KEY_PENDING_NOTICE,
    });
    expect(plan(KIND_MESSAGE, [writerKey({ epoch: EPOCH - 1 })]).ok).toBe(
      false,
    );
    // A stored row whose secret no longer derives to its claimed address.
    expect(
      plan(KIND_MESSAGE, [writerKey({ secret: new Uint8Array(32).fill(9) })]),
    ).toEqual({ ok: false, reason: WRITER_KEY_PENDING_NOTICE });
  });

  it("never sends without a certificate the epoch's certifier signed for its author", () => {
    expect(plan(KIND_MESSAGE, [writerKey()])).toEqual({
      ok: false,
      reason: WRITER_CERT_MISSING_NOTICE,
    });
    expect(
      plan(KIND_MESSAGE, [writerKey({ certificate: wholeFor(OTHER) })]).ok,
    ).toBe(false);
  });

  it("reads the certificate off the live writer's own row", () => {
    const stale = writerKey({
      pubkey: "aa".repeat(32),
      certificate: wholeFor(OTHER),
    });
    const p = plan(KIND_MESSAGE, [
      stale,
      writerKey({ certificate: wholeFor(ME) }),
    ]);
    expect(p.ok).toBe(true);
  });

  it("a manager holding the certifier certifies itself", () => {
    const p = plan(KIND_EDIT, [
      writerKey(),
      {
        channelIdHex: CHANNEL,
        kind: "certifier",
        epoch: EPOCH,
        pubkey: CERTIFIER,
        secret: CERTIFIER_SK,
      },
    ]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const wcert = p.route.tags.find((t) => t[0] === "wcert")?.[1];
    expect(
      verifyWriterCertificate(wcert, COMMUNITY, CHANNEL, EPOCH, ME, CERTIFIER),
    ).toBe(true);
  });

  it("an epoch naming no certifier carries only wepoch", () => {
    const p = plan(KIND_MESSAGE, [writerKey()], ledger(false, null));
    expect(p.ok && p.route.tags).toEqual([["wepoch", String(EPOCH)]]);
  });

  it("Locked: a scoped certificate covers a reaction with ADD_REACTIONS and any deletion, never a post", () => {
    const scoped = scopedFor(ME, ADD_REACTIONS_BIT);
    const keys = [writerKey({ scoped })];
    const reaction = plan(KIND_REACTION, keys, ledger(true));
    expect(reaction.ok && reaction.route.tags).toEqual([
      ["wepoch", String(EPOCH)],
      ["rcert", scoped.signature, ADD_REACTIONS_BIT.toString()],
    ]);
    expect(plan(KIND_DELETE, keys, ledger(true)).ok).toBe(true);
    expect(plan(KIND_MESSAGE, keys, ledger(true))).toEqual({
      ok: false,
      reason: WRITER_SCOPED_ONLY_NOTICE,
    });
    // CONNECT alone doesn't cover a reaction.
    const connect = [writerKey({ scoped: scopedFor(ME, CONNECT_BIT) })];
    expect(plan(KIND_REACTION, connect, ledger(true)).ok).toBe(false);
    expect(plan(KIND_DELETE, connect, ledger(true)).ok).toBe(true);
  });

  it("outside a Locked window a reaction doesn't move, so it has no route", () => {
    expect(
      plan(KIND_REACTION, [writerKey({ certificate: wholeFor(ME) })]).ok,
    ).toBe(false);
  });
});
