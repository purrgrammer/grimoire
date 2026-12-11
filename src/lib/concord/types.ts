/**
 * Concord core types — the runtime model the rest of the client operates on.
 *
 * Ported from armada `bc19d1f` (`src/concord/lib/types.ts`), minus the voice
 * keys (CORD-07 is out of scope), which is recoverable from the reference if
 * wanted. Armada's Git attachment extension is read in `git.ts`.
 *
 * Fields grimoire never READS are still carried where the Community List
 * round-trips them (`Community.controlRoot`): that document is replaceable and
 * one per user, so dropping a field here deletes it for every other client the
 * user runs.
 *
 * Ids and keys are raw 32-byte values in memory (lowercase hex on the wire). A
 * Community's identity (`community_id`) is a self-certifying commitment to its
 * owner; its access (`community_root`) is a separate 32-byte secret so access
 * can rotate while identity stays fixed (CORD-02 §1–2).
 */

import type { GroupKey, StreamKeyView } from "@/lib/concord/derive";
import type { GitRepositoryAttachment } from "@/lib/concord/git";

/** Protocol recommendation for a community's relay set (CORD-02 §6). */
export const MAX_COMMUNITY_RELAYS = 5;

/** Community/channel/role name cap: 64 bytes of UTF-8 (CORD-02 §6). */
export const NAME_MAX_BYTES = 64;
/** Community description cap: 10,000 bytes of UTF-8 (CORD-02 §6). */
export const DESCRIPTION_MAX_BYTES = 10_000;
/** Hostile-bundle bound: reject an invite carrying more channels than this (CORD-05 §1). */
export const MAX_BUNDLE_CHANNELS = 256;
/** The Community List caps at 50 memberships (CORD-02 §8). */
export const MAX_LIST_MEMBERSHIPS = 50;
/**
 * A reader keeps the first 500 Banlist entries that stand (CORD-04 §4): the
 * practical ceiling of one edition's NIP-44 envelope, read-side too.
 */
export const MAX_BANLIST_ENTRIES = 500;

/** Dedupe (order-preserving) + truncate a relay set to the recommended cap. */
export function capRelays(
  relays: string[],
  cap = MAX_COMMUNITY_RELAYS,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of relays) {
    if (out.length >= cap) break;
    if (typeof r === "string" && r && !seen.has(r)) {
      seen.add(r);
      out.push(r);
    }
  }
  return out;
}

/** Byte length of a string as UTF-8. */
export function utf8Len(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * `s` cut to at most `max` UTF-8 bytes at the last whole character: what a
 * reader does to a name past its cap (CORD-03 §2, CORD-04 §2) instead of
 * refusing the edition.
 */
export function cutUtf8(s: string, max: number = NAME_MAX_BYTES): string {
  const bytes = new TextEncoder().encode(s);
  if (bytes.length <= max) return s;
  let end = max;
  // Back over continuation bytes (10xxxxxx) so the cut never splits a character.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

/**
 * An encrypted-blob pointer (icon / banner): the media host stores ciphertext,
 * the per-image key + nonce ride inside member-sealed metadata, and `hash` is
 * the SHA-256 of the plaintext so a swapped blob fails closed (CORD-02 §6).
 */
export interface ImagePointer {
  url: string;
  /** Hex AES-256-GCM key. */
  key: string;
  /** Hex AES-GCM nonce/IV. */
  nonce: string;
  /** Hex SHA-256 of the plaintext. */
  hash: string;
}

/** Runtime check that a value is a plausible {@link ImagePointer}. */
export function isImagePointer(v: unknown): v is ImagePointer {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.url === "string" &&
    typeof o.key === "string" &&
    typeof o.nonce === "string" &&
    typeof o.hash === "string"
  );
}

/** Community metadata — the vsk=0 Control Plane entity's content (CORD-02 §6). */
export interface CommunityMetadata {
  name: string;
  description?: string;
  /** The Community's evolving relay set (the fold is the authority). */
  relays: string[];
  icon?: ImagePointer;
  banner?: ImagePointer;
  /**
   * Disappearing-messages timer in seconds (CORD-08): while set, every durable
   * chat-plane rumor (except deletes and timer notices) carries a NIP-40
   * `expiration` of its send time plus this. Absent, 0, or malformed = off;
   * read through `messageExpirationOf`, never directly.
   */
  message_expiration?: number;
  /** Client-extensible opaque fields; editors MUST round-trip what they don't understand. */
  custom?: Record<string, unknown>;
  /** Unknown top-level fields, preserved for round-tripping. */
  [k: string]: unknown;
}

/** Channel metadata — the vsk=2 Control Plane entity's content (CORD-03 §2). */
export interface ChannelMetadata {
  name: string;
  private: boolean;
  /** Terminal: the id is never reused; clients drop the Channel from display. */
  deleted?: boolean;
  custom?: Record<string, unknown>;
  [k: string]: unknown;
}

/** How a Channel presents (CORD-03 §2). */
export type ChannelView = "chat" | "forum" | "voice";

/** A folded CORD-03 §4 Category, as the sidebar consumes it. */
export interface ChannelCategoryEntity {
  /** The Category id (lowercase hex), its coordinate. */
  id: string;
  /** Cut to 64 bytes by the fold; absent when the edition carries none. */
  name?: string;
  /** CORD-04 §3 rank key. */
  position?: string;
}

/** A private Channel's independent key material, as delivered by an invite. */
export interface PrivateChannelKey {
  /** Channel id (32 bytes). */
  id: Uint8Array;
  /** Independent random key (32 bytes) — cryptographically unrelated to the root. */
  key: Uint8Array;
  epoch: bigint;
  /** Join-time preview name; the ChannelMetadata fold is the authority. */
  name: string;
  /**
   * Superseded keys for this channel, retained so HISTORY stays readable across
   * rotations. A rotation re-keys the channel forward; without the priors, every
   * message sealed under an earlier epoch becomes undecryptable to a member who
   * is still fully entitled — the conversation would appear to start over on
   * every revoke. Read-only: never used to write.
   *
   * `retiredAt` is the epoch-seconds the superseding rotation published: the
   * hard read cutoff for the retired key. Anything sealed under it with a later
   * `created_at` is refused — a retired epoch is history, never a live channel
   * an ejected keyholder can keep writing into. Absent for keys retired before
   * cutoffs were recorded (those decode uncapped).
   */
  priors?: Array<{ key: Uint8Array; epoch: bigint; retiredAt?: number }>;
  /**
   * Earlier epochs held READ-ONLY (CORD-03 §5 Read Message History): each
   * one's Chat Plane address and conversation key, delivered on the access
   * plane, NEVER its secret. They find and open the Channel's history and
   * can't sign a wrap into any past plane. `retiredAt` is a read cutoff, as
   * on `priors`.
   */
  history?: Array<{
    epoch: bigint;
    address: string;
    convKey: Uint8Array;
    /** Who delivered it: several may stand for one epoch, one each. */
    deliverer?: string;
    retiredAt?: number;
  }>;
}

/** A held root-key epoch (the current one plus retained priors for history). */
export interface HeldRoot {
  epoch: bigint;
  key: Uint8Array;
  /**
   * The epoch's Control Plane signer pubkey (`control_pk`, x-only hex) — HELD,
   * never derived: it derives from a `control_root` only the owner and staff
   * hold (CORD-02 §2), and arrives in invites, base rekey blobs, and the
   * Community List. Present = a split epoch (subscribe and verify by this
   * address, decrypt under the community_root-derived read key); absent = a
   * LEGACY pre-split epoch, whose Control Plane folds at the member-derivable
   * `concord/control` address (CORD-02 §5).
   */
  controlPk?: string;
  /**
   * Epoch-seconds the rotation that superseded this root published — the hard
   * read cutoff for everything derived from it (see the priors doc above).
   * Absent on the current root, and on roots retired before cutoffs existed.
   */
  retiredAt?: number;
  /**
   * The npub whose Refounding minted this epoch (x-only hex) — the snapshot
   * authority for ITS Guestbook (CORD-02 §5: a snapshot "is honored only from
   * the npub whose Refounding minted that epoch"). Recorded so historical
   * epochs' snapshots stay verifiable after the rotator's rank has moved on.
   * Absent at genesis (the owner) and on epochs adopted before this existed.
   */
  refounder?: string;
}

/**
 * A Concord community as the client holds it — rehydrated from the Community
 * List entry (join material). Channel DEFINITIONS live on the Control Plane;
 * this carries only identity, access keys, and the private-channel keys the
 * member holds.
 */
export interface Community {
  id: Uint8Array;
  idHex: string;
  /** The proven owner (x-only hex) — verified against the id commitment. */
  owner: string;
  ownerSalt: Uint8Array;
  /** The current community_root at `rootEpoch`. */
  root: Uint8Array;
  rootEpoch: bigint;
  /**
   * The CURRENT epoch's Control Plane signer pubkey (see
   * {@link HeldRoot.controlPk}); absent on a legacy pre-split epoch. Mirrors the
   * current entry in `heldRoots`, the way `root`/`rootEpoch` do.
   */
  controlPk?: string;
  /**
   * The CURRENT epoch's staff write secret (`control_root`, CORD-02 §2), held
   * only by the owner and staff.
   *
   * Grimoire NEVER uses this — it publishes nothing to the Control Plane — and
   * carries it for one reason: so a Community List write-back preserves it.
   * The List holds a member's only copy of their own keys, so a client that
   * rehydrates an entry without this field and writes the entry back deletes a staff
   * member's write key in EVERY client they use, recoverable only by a
   * re-grant from another staffer. Same round-trip discipline as
   * `MemberGrant.controlWrap`, and the same reason.
   */
  controlRoot?: Uint8Array;
  /** Every held root epoch (current + retained priors), newest first. */
  heldRoots: HeldRoot[];
  /** Private-channel keys held (public channels derive from the root). */
  privateChannels: PrivateChannelKey[];
  relays: string[];
  /** Join-time preview name; the metadata fold is the authority. */
  name: string;
  /** The npub whose Refounding minted the current epoch (snapshot authority). */
  refounder?: string;
}

/**
 * A Channel's CORD-07 call coordinates: the SFU room keypair (whose pk IS the
 * room name) and the media-encryption root, both derived from the same
 * `(secret, epoch)` that addresses the Chat Plane, so they roll with it.
 */
export interface VoiceKeys {
  room: GroupKey;
  mediaKey: Uint8Array;
}

/**
 * One channel as the UI consumes it: folded definition + derived stream keys.
 */
export interface Channel {
  id: Uint8Array;
  idHex: string;
  name: string;
  isPrivate: boolean;
  /**
   * The sidebar group this Channel renders under (CORD-03 §§2, 4), resolved
   * against the folded Categories; undefined renders it uncategorized. `key`
   * is the Category id, or the casefolded `armada.category` name on a
   * Community that carries no protocol arrangement.
   */
  category?: { key: string; name: string };
  /** CORD-03 §2 rank key; undefined sorts after every positioned Channel. */
  position?: string;
  /** CORD-03 §2 `topic`: a non-empty string of at most 1024 bytes. */
  topic?: string;
  /**
   * CORD-03 §2 presentation: `"voice"` and `"forum"` as written (`"voice": true`
   * reads as `"voice"` when `view` is absent), everything else `"chat"`.
   * Display only: every view opens as chat here, which the spec allows for a
   * view a client doesn't implement. Absent reads as `"chat"`.
   */
  view?: ChannelView;
  /**
   * Git repositories attached RIGHT NOW (`armada.git`), newest attachment
   * first. Empty for a channel with none, and for a held-but-unfolded private
   * channel — that one has no metadata yet to read them from.
   */
  repositories: GitRepositoryAttachment[];
  /**
   * Stream keys across every held epoch, newest first (reads span rekeys). A
   * retired epoch carries its rotation's publish time as `retiredAt` — the
   * decode path refuses anything sealed under it with a later `created_at`.
   */
  streams: Array<{
    epoch: bigint;
    /**
     * The plane as this reader holds it. A read-only history epoch
     * (CORD-03 §5 Read Message History) carries its address and
     * conversation key and NO secret: it can be found and opened, never
     * signed into or authenticated as.
     */
    group: StreamKeyView;
    retiredAt?: number;
    /** A read-only history epoch: no secret, never AUTHed as. */
    readOnly?: true;
  }>;
  /** The current write coordinate. */
  current: { epoch: bigint; group: GroupKey };
  /**
   * A restricted Channel's writer addresses (CORD-03 §1), one per writer
   * epoch its Writers ledger names, retired ones included: posts there are
   * signed by the writer key and encrypted under the READ key above. `live`
   * marks the window that is still open. Absent when the Channel keeps no
   * ledger.
   */
  writers?: Array<{ epoch: number; pk: string; live: boolean }>;
  /**
   * A Locked Channel's read address (CORD-03 §1 "Quiet spans"): the spans
   * (unix ms, `to` exclusive) it holds nothing a reader needs, so it is never
   * paged by date inside one, and `live` while the live window is Locked, so
   * it isn't subscribed. Absent when no span applies.
   */
  readQuiet?: { live: boolean; spans: Array<{ from: number; to?: number }> };
  /**
   * A Locked Channel's sealed history (CORD-03 §1): below `seal.until` the
   * read address is read by id from the seal chain, never by date.
   * `mayVouch` says who may sign a page: the owner, or a member holding
   * MANAGE_CHANNELS by the Roster as it stands. Absent when no seal stands.
   */
  sealedHistory?: {
    seal: { page: string | null; read: number; until: number; run: number };
    mayVouch: (pubkey: string) => boolean;
  };
  /**
   * Whether voice presence by `author` at `ms` at the read address counts
   * (CORD-03 §1: "nobody shows in [a Locked window's] calls without
   * CONNECT"). Absent where the Channel keeps no Writers ledger: every one
   * does.
   */
  presenceStands?: (
    author: string,
    ms: number,
    /** Where it came, when a writer address: its rumor's tags and that address. */
    at?: { tags: string[][]; writerAddress: string },
  ) => boolean;
  /**
   * What of the Writers ledger the read address's judgment depends on, as a
   * string: it changes when the ledger moves, so a watch keyed on it picks up
   * the new {@link presenceStands}. Absent where the Channel keeps no ledger.
   */
  writersStamp?: string;
  /**
   * Call coordinates for the CURRENT epoch (CORD-07 §1), derived LAZILY: only a
   * join needs them, while a fold rebuilds every channel of every community. The
   * sidebar's presence counts read the channel's *stream* address, not the room,
   * so nothing but an actual call pays for the derivation.
   */
  readonly voice: VoiceKeys;
}
