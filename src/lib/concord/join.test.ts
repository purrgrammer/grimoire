import { describe, expect, it } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";

import { bytesToHex, communityIdOf, hex32, random32 } from "./derive";
import { parseEdition, type ParsedEdition } from "./edition";
import { hasGenesisAnchor } from "./join";
import {
  KIND_CONTROL,
  KIND_SEAL_PLAINTEXT,
  VSK_CHANNEL,
  VSK_METADATA,
} from "./kinds";
import { buildRumor, type OpenedEvent } from "./stream";

const OWNER = getPublicKey(generateSecretKey());
const OTHER = getPublicKey(generateSecretKey());
const SALT = random32();
const CID = communityIdOf(hex32(OWNER), SALT);
const FOREIGN_CID = communityIdOf(hex32(OWNER), random32());

let seq = 0;

/** An opened, parsed control edition — what the fold and the anchor see. */
function edition(opts: {
  vsk: string;
  entityId: Uint8Array;
  author?: string;
  content?: unknown;
}): ParsedEdition {
  const author = opts.author ?? OWNER;
  const content = JSON.stringify(opts.content ?? { name: "x" });
  const tags = [
    ["vsk", opts.vsk],
    ["eid", bytesToHex(opts.entityId)],
    ["ev", "1"],
  ];
  const createdAt = 1_700_000_000 + seq++;
  const rumor = buildRumor({
    kind: KIND_CONTROL,
    content,
    tags,
    pubkey: author,
    createdAtSecs: createdAt,
    ms: null,
  });
  const opened: OpenedEvent = {
    rumorId: rumor.id,
    author,
    kind: rumor.kind,
    content,
    tags,
    createdAt,
    ms: createdAt * 1000,
    sealKind: KIND_SEAL_PLAINTEXT,
  };
  return parseEdition(opened);
}

describe("hasGenesisAnchor (CORD-05 §1)", () => {
  it("accepts the owner's genesis metadata edition at epoch 0", () => {
    const genesis = edition({ vsk: VSK_METADATA, entityId: CID });
    expect(hasGenesisAnchor([genesis], CID, OWNER, 0n)).toBe(true);
  });

  it("refuses an empty plane — absence is the caller's verdict, never a pass", () => {
    expect(hasGenesisAnchor([], CID, OWNER, 0n)).toBe(false);
  });

  it("refuses another Community's genesis: the wrong eid", () => {
    // A forger holding a real Community's keys re-wraps ITS genesis under the
    // attacker root: the eid names the other Community.
    const foreign = edition({ vsk: VSK_METADATA, entityId: FOREIGN_CID });
    expect(hasGenesisAnchor([foreign], CID, OWNER, 0n)).toBe(false);
  });

  it("refuses a metadata edition at the right eid signed by someone other than the owner, at epoch 0", () => {
    const forged = edition({
      vsk: VSK_METADATA,
      entityId: CID,
      author: OTHER,
    });
    expect(hasGenesisAnchor([forged], CID, OWNER, 0n)).toBe(false);
  });

  it("refuses an owner-signed edition that is not the Community's metadata", () => {
    const channel = edition({ vsk: VSK_CHANNEL, entityId: random32() });
    expect(hasGenesisAnchor([channel], CID, OWNER, 0n)).toBe(false);
  });

  it("at epoch > 0 wants the Community-bound metadata head PLUS one owner-signed edition", () => {
    // Compaction re-wraps each entity's CURRENT head under its original
    // signature, so the metadata head may be an admin's rename…
    const metadataHead = edition({
      vsk: VSK_METADATA,
      entityId: CID,
      author: OTHER,
    });
    // …and the owner's signature can be on anything else that survived.
    const ownerChannel = edition({ vsk: VSK_CHANNEL, entityId: random32() });
    expect(hasGenesisAnchor([metadataHead, ownerChannel], CID, OWNER, 3n)).toBe(
      true,
    );
    expect(hasGenesisAnchor([metadataHead], CID, OWNER, 3n)).toBe(false);
    expect(hasGenesisAnchor([ownerChannel], CID, OWNER, 3n)).toBe(false);
  });

  it("reads the owner key case-insensitively", () => {
    const genesis = edition({ vsk: VSK_METADATA, entityId: CID });
    expect(hasGenesisAnchor([genesis], CID, OWNER.toUpperCase(), 0n)).toBe(
      true,
    );
  });
});
