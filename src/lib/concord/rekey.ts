/**
 * Concord Rekeys & Refoundings — CORD-06, READ SIDE.
 *
 * The 3303 codec is `@applesauce/concord`'s (`parseRekeyResult`,
 * `groupRotations`, `checkContinuity`, the blob decoders). This module is the
 * adapter from grimoire's `OpenedEvent`, plus a guard wherever the library
 * (0.4.0) departs from the spec text (`concord-protocol/concord` `7e4eb23`).
 * Each guard names its rule; the list is in `docs/concord-compliance.md`,
 * "Library vs spec". Grimoire never rotates, so no builder is taken.
 *
 * A rotation mints a fresh key at the next epoch and delivers it as
 * per-recipient blobs (kind 3303, chunked) at an address derived from the
 * PRIOR secret. The wrapped plaintext is fixed-width per form (CORD-06 §1),
 * carried as base64 inside NIP-44 under the rotator↔recipient pairwise key:
 * 72 bytes for a Channel, 104 (member) or 136 (staff) for the base, 72 for a
 * legacy pre-split base, and anything wider than 136 read by its frozen prefix.
 */

import {
  base64ToBytes,
  checkContinuity,
  decodeBaseWrappedKey,
  decodeWrappedKey,
  findBlob,
  groupRotations as groupChunks,
  isStrictlyLowerKey,
  lowerKeyWins,
  parseRekeyResult,
  rekeyScopeId,
  ROOT_SCOPE_HEX,
  type BaseRekeyMaterial,
  type ParsedRekey as LibraryParsedRekey,
  type RekeyBlob,
  type RekeyRotationSet as LibraryRotationSet,
  type RekeyScope,
} from "@applesauce/concord/helpers";
import type { DecodedEvent } from "@applesauce/concord";

import { bytesToHex, hexToBytes, recipientLocator } from "@/lib/concord/derive";
import {
  citationFromTags,
  type AuthorityCitation,
} from "@/lib/concord/edition";
import { KIND_SEAL_ENCRYPTED } from "@/lib/concord/kinds";
import type { OpenedEvent } from "@/lib/concord/stream";

export {
  base64ToBytes,
  checkContinuity,
  decodeWrappedKey,
  findBlob,
  isStrictlyLowerKey,
  lowerKeyWins,
  rekeyScopeId,
  ROOT_SCOPE_HEX,
};
export type { RekeyBlob, RekeyScope };

/**
 * How many channel epochs past the one we hold to watch for rotations.
 *
 * Watching only `held + 1` strands anyone who MISSES a rotation — offline
 * through it, or behind an auth-gating relay: the channel moves on without them
 * and the address they poll is never published again. A window lets the client
 * catch up (or learn it is out) across any gap up to this depth; the cost is
 * one extra author per epoch per held root on an author-scoped filter.
 */
export const CHANNEL_REKEY_LOOKAHEAD = 8;

// ── The wrapped plaintext ────────────────────────────────────────────────────

/** A parsed base-rotation blob (CORD-06 §1); the width declared the form. */
export interface WrappedBaseKey {
  newRoot: Uint8Array;
  /**
   * The next epoch's Control Plane address (hex) — absent on a legacy 72-byte
   * blob, whose acceptor folds that epoch's Control at the legacy
   * member-derivable address instead (CORD-06 §3).
   */
  controlPk?: string;
  /** The staff write secret (136-byte form only), verified to derive to `controlPk`. */
  controlRoot?: Uint8Array;
}

/**
 * Parse + verify a decrypted BASE blob (CORD-06 §1): 72 (legacy pre-split),
 * 104 (member) or 136 (staff) bytes, by the library's decoder. A 136-byte
 * blob's `new_control_root` must derive to exactly its `new_control_pk`
 * (CORD-02 §5), or the blob is refused whole.
 *
 * GUARD (CORD-06 §1): "A base blob wider than 136 bytes is a form this
 * revision predates: a recipient reads the root from its frozen 72-byte
 * prefix, `control_pk` from bytes 72 to 104, and `control_root` from bytes 104
 * to 136 only when it derives to that `control_pk`". The library refuses any
 * width but the three, which would fork this client off the Community at the
 * first wider form. So a wider blob is read as its 136-byte prefix, and as its
 * 104-byte prefix when that pair doesn't derive.
 */
export function decodeWrappedBaseKey(
  plain: Uint8Array,
  communityId: Uint8Array,
  expectedEpoch: bigint,
): WrappedBaseKey {
  let material: BaseRekeyMaterial;
  if (plain.length > 136) {
    try {
      material = decodeBaseWrappedKey(
        plain.subarray(0, 136),
        expectedEpoch,
        communityId,
      );
    } catch {
      // Scope, epoch and `control_pk` are checked again here, so only a tail
      // that doesn't derive is forgiven.
      material = decodeBaseWrappedKey(
        plain.subarray(0, 104),
        expectedEpoch,
        communityId,
      );
    }
  } else {
    material = decodeBaseWrappedKey(plain, expectedEpoch, communityId);
  }
  return {
    newRoot: material.community_root,
    ...(material.control_pk
      ? { controlPk: bytesToHex(material.control_pk) }
      : {}),
    ...(material.control_root ? { controlRoot: material.control_root } : {}),
  };
}

// ── The 3303 rumor ───────────────────────────────────────────────────────────

/** One 3303 chunk: the library's reading, plus grimoire's citation type. */
export type ParsedRekey = Omit<LibraryParsedRekey, "sever"> & {
  /** The CORD-04 §5 citation this chunk acts under (absent when the owner acts). */
  authority?: AuthorityCitation;
  /**
   * A Severing Refounding's mark (CORD-06 §3) on a BASE rotation; always
   * false on a Channel scope. Grimoire mints no invite links, so nothing acts
   * on it: it is read so a malformed mark refuses the chunk.
   */
  sever: boolean;
};

/**
 * Parse an opened rekey stream event into its rotation fields, or throw.
 *
 * The library refuses a `delivery` rumor here ("Deliveries are not
 * rotations", CORD-06 §1), a malformed scope, epoch, commitment, chunk or
 * `sever` tag, and unparseable content. Three guards on top:
 *
 * - CORD-02 §5: a rekey seal MUST be encrypted. Checked while the seal form is
 *   known; a stored rumor has no envelope and passed this at ingest.
 * - CORD-06 §2: "`newepoch` MUST be `prevepoch + 1` … and a reader drops any
 *   other." The library has no such check: its own reader gets it from
 *   continuity, but removal here is judged without continuity, so a leap would
 *   read as a cut at an epoch nobody rotated to.
 * - Tag numbers in canonical decimal. The library takes `\d+`, so `"02"` and
 *   `"2"` would be one epoch to it and two to a stricter peer.
 */
export function parseRekey(opened: OpenedEvent): ParsedRekey {
  if (
    opened.sealKind !== undefined &&
    opened.sealKind !== KIND_SEAL_ENCRYPTED
  ) {
    throw new Error("rekey seals must be encrypted (CORD-02 §5)");
  }
  const result = parseRekeyResult({
    rumor: {
      id: opened.rumorId,
      pubkey: opened.author,
      kind: opened.kind,
      content: opened.content,
      tags: opened.tags,
      created_at: opened.createdAt,
    },
    author: opened.author,
    // A stored rumor keeps no wrap; its own id orders it just as stably.
    wrapId: opened.wrapId ?? opened.rumorId,
    sealKind: KIND_SEAL_ENCRYPTED,
    ms: opened.ms,
  } as DecodedEvent);
  if (result.kind !== "parsed") {
    throw new Error(`bad rekey rumor: ${result.reason}`);
  }
  const parsed = result.value;
  const tag = (name: string) => opened.tags.find((t) => t[0] === name);
  const chunk = tag("chunk");
  if (
    tag("newepoch")?.[1] !== parsed.newEpoch.toString() ||
    tag("prevepoch")?.[1] !== parsed.prevEpoch.toString()
  ) {
    throw new Error("bad rekey rumor: epoch is not canonical decimal");
  }
  if (
    chunk &&
    (chunk[1] !== parsed.chunkIndex.toString() ||
      chunk[2] !== parsed.chunkCount.toString())
  ) {
    throw new Error("bad rekey rumor: chunk is not canonical decimal");
  }
  if (parsed.newEpoch !== parsed.prevEpoch + 1n) {
    throw new Error("bad rekey rumor: newepoch is not prevepoch + 1");
  }
  return {
    ...parsed,
    authority: citationFromTags(opened.tags),
    sever: parsed.sever === true,
  };
}

export interface RekeyRotationSet extends Omit<
  LibraryRotationSet,
  "chunks" | "sever" | "consistent" | "complete"
> {
  /**
   * chunkIndex → chunk. Two chunks claiming one index are unioned into one
   * entry holding both blob lists (CORD-06 §2), so `findBlobs` sees them all.
   */
  chunks: Map<number, ParsedRekey>;
  /**
   * Its chunks carry identical continuity fields (CORD-06 §2). A set that
   * doesn't is no rotation: neither adopted nor read as a removal.
   */
  consistent: boolean;
  /** Consistent, and every index up to the largest `n` declared is held. */
  complete: boolean;
  /** A sever read from ANY chunk applies to the whole rotation (CORD-06 §3). */
  sever: boolean;
  /**
   * Every chunk's own citation. A rotation "cites the Grant it acts under"
   * (CORD-06 §3) on each event, and one "citing a Grant not yet synced, waits"
   * (§2): the caller requires every one to be satisfied.
   */
  authorities: Array<AuthorityCitation | undefined>;
}

/**
 * Group parsed rekey chunks into rotations, by the library: chunks correlate
 * by (rotator, scope, newepoch, prevcommit), so two rotators concurrently
 * rekeying the same epoch never merge into one set (CORD-06 §2).
 *
 * GUARDS (CORD-06 §2): "A Rotator MAY extend a rotation … with chunks
 * numbered past the original `n` declaring the new total; a reader unions
 * every chunk's blobs, including two chunks claiming one index, and holds a
 * complete set only at every index up to the largest `n` any chunk declares."
 * The library departs three ways, each of which would park a spec-valid
 * rotation for good, or lose blobs:
 *
 * - it calls differing `n` an inconsistency and never completes the set;
 * - it keeps one chunk per index (the newest), dropping the other's blobs;
 * - it calls differing `vac` an inconsistency, where the spec asks only that
 *   each citation be satisfied (a Grant re-issued before an extension).
 *
 * So blobs are unioned here, and `consistent` and `complete` are recomputed.
 * What stays fatal, to adoption and removal alike, is the one disagreement
 * the spec names: "all chunks of one rotation carrying identical continuity
 * fields". `prevcommit` and `newepoch` are the correlation key and
 * `parseRekey` pins `prevepoch` to `newepoch − 1`, so the library's
 * `prev-epoch` flag can only fire on chunks that bypassed it.
 */
export function groupRotations(parsed: ParsedRekey[]): RekeyRotationSet[] {
  return groupChunks(parsed).map((set) => {
    const members = parsed
      .filter(
        (p) =>
          p.rotator === set.rotator &&
          p.scopeIdHex === set.scopeIdHex &&
          p.newEpoch === set.newEpoch &&
          p.prevCommit === set.prevCommit,
      )
      .sort((a, b) => (a.wrapId < b.wrapId ? -1 : a.wrapId > b.wrapId ? 1 : 0));
    const chunks = new Map<number, ParsedRekey>();
    for (const p of members) {
      const held = chunks.get(p.chunkIndex);
      chunks.set(
        p.chunkIndex,
        held
          ? {
              ...held,
              blobs: [...held.blobs, ...p.blobs],
              ms: Math.max(held.ms, p.ms),
            }
          : p,
      );
    }
    const consistent = !set.inconsistencies.includes("prev-epoch");
    return {
      ...set,
      chunks,
      sever: set.sever === true,
      authorities: members.map((p) => p.authority),
      consistent,
      // Indexes are validated into [1, n], so distinct count is completeness.
      complete: consistent && chunks.size === set.chunkCount,
    };
  });
}

/**
 * Every blob at our locator across a rotation's chunks. More than one is a
 * re-sent or extended rotation: the caller opens each and keeps the lowest key
 * that decodes, which is deterministic over the chunks held. "Re-sending blobs
 * re-delivers the same keys" (CORD-06 §3), so an honest re-send has one key.
 */
export function findBlobs(
  set: RekeyRotationSet,
  locatorHex: string,
): RekeyBlob[] {
  const hits: RekeyBlob[] = [];
  for (const chunk of set.chunks.values()) {
    for (const blob of chunk.blobs) {
      if (blob.locator === locatorHex) hits.push(blob);
    }
  }
  return hits;
}

/** Does any chunk held carry a blob at all? */
export function carriesBlobs(set: RekeyRotationSet): boolean {
  for (const chunk of set.chunks.values()) {
    if (chunk.blobs.length > 0) return true;
  }
  return false;
}

/**
 * When did this rotation publish? The newest of its chunks' rumor ms. Used to
 * tell a removal apart from community history.
 */
export function rotationPublishedAtMs(set: RekeyRotationSet): number {
  let newest = 0;
  for (const chunk of set.chunks.values())
    if (chunk.ms > newest) newest = chunk.ms;
  return newest;
}

/**
 * Does a complete rotation carrying no blob for us actually EXCLUDE us, or is it
 * community history that predates our membership?
 *
 * A member who joins via a stale public invite (bundle epoch N) lands ON a
 * historical `N→N+1` Refounding they were never part of. It is continuity-valid
 * and complete, yet has no blob at their locator — but it published before they
 * joined, so it must not be read as a removal. Only a rotation published
 * at/after the join can exclude (CORD-06).
 *
 * Clock skew only ever fails toward KEEPING access, which is safe: key
 * rotation, not this predicate, enforces post-removal secrecy.
 */
export function rotationExcludesMe(
  rotatedAtMs: number,
  joinedAtMs: number,
): boolean {
  return rotatedAtMs >= joinedAtMs;
}

/**
 * Our locator for a rotation (public inputs only — bunker-friendly). Not the
 * library's `rekeyLocator`, which narrows the epoch to a JS number.
 */
export function myLocator(
  rotatorHex: string,
  myHex: string,
  scopeIdHex: string,
  newEpoch: bigint,
): string {
  return bytesToHex(
    recipientLocator(
      hexToBytes(rotatorHex),
      hexToBytes(myHex),
      hexToBytes(scopeIdHex),
      newEpoch,
    ),
  );
}

/**
 * The read cutoff a rotation puts on the key it supersedes: its publish time
 * in epoch seconds, or none when the rumor carries no usable time. A cutoff
 * of 0 would refuse everything ever sealed under that key (the library's
 * `rekeyPublicationSecond` draws the same line).
 */
export function retirementSecond(publishedAtMs: number): number | undefined {
  return Number.isSafeInteger(publishedAtMs) && publishedAtMs > 0
    ? Math.floor(publishedAtMs / 1000)
    : undefined;
}
