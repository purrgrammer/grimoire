/**
 * Where the library's Pin reader is stricter than the one it replaced, and the
 * CORD-04 §7 / CORD-01 encoding rule that asks for it.
 */

import { describe, expect, it } from "vitest";
import { expand } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { nip44 } from "nostr-tools";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";

import { bytesToHex, random32 } from "./derive";
import { KIND_MESSAGE, KIND_SEAL_ENCRYPTED } from "./kinds";
import { parsePinListContent, verifyPinEntry, type PinProof } from "./pins";

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const channelIdHex = bytesToHex(random32());
const convKey = random32();

function proofOf(tags: string[][], pubkey = pk): PinProof {
  const rumor = {
    kind: KIND_MESSAGE,
    pubkey,
    content: "pinned",
    created_at: 1_700_000_000,
    tags,
  };
  const nonce = random32();
  const seal = finalizeEvent(
    {
      kind: KIND_SEAL_ENCRYPTED,
      content: nip44.encrypt(JSON.stringify(rumor), convKey, nonce),
      tags: [],
      created_at: rumor.created_at,
    },
    sk,
  );
  return { seal, keys: bytesToHex(expand(sha256, convKey, nonce, 76)) };
}

describe("verifyPinEntry — CORD-04 §7 strictness", () => {
  it("reads `keys` in lowercase only (§7: '76 bytes lowercase hex, read in lowercase only')", () => {
    const proof = proofOf([["channel", channelIdHex]]);
    expect(verifyPinEntry(proof, channelIdHex)).toBeDefined();
    expect(
      verifyPinEntry(
        { ...proof, keys: proof.keys.toUpperCase() },
        channelIdHex,
      ),
    ).toBeUndefined();
  });

  it("requires the `channel` tag strict-equal to the list's Channel (§7 step 4)", () => {
    const proof = proofOf([["channel", channelIdHex.toUpperCase()]]);
    expect(verifyPinEntry(proof, channelIdHex)).toBeUndefined();
  });

  it("requires the rumor's author to equal the seal's exactly (§7 step 4)", () => {
    const proof = proofOf([["channel", channelIdHex]], pk.toUpperCase());
    expect(verifyPinEntry(proof, channelIdHex)).toBeUndefined();
  });
});

describe("parsePinListContent — canonical decimal epochs (CORD-01 Encoding)", () => {
  it("reads a sealed list with a non-canonical epoch as unreadable", () => {
    for (const epoch of ["", "04", " 4", "0x4", "1e2", "-1"]) {
      expect(
        parsePinListContent(JSON.stringify({ epoch, sealed: "abc" })),
      ).toEqual({ form: "unreadable" });
    }
  });

  it("refuses an epoch past u64", () => {
    expect(
      parsePinListContent(
        JSON.stringify({ epoch: "18446744073709551616", sealed: "abc" }),
      ),
    ).toEqual({ form: "unreadable" });
  });
});
