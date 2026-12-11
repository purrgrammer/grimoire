/**
 * The Channel access plane, read side (CORD-03 §1 and §5, CORD-06 §1): the
 * kind 3303 deliveries that hand a restricted Channel's writer and certifier
 * secrets, with their certificates, to the members owed them.
 *
 * Pure: parsing, locating, decoding and the adoption verdict. Fetching and
 * custody are `concord-writer-keys.ts`'s.
 *
 * Ported in part from `@applesauce/concord` `src/helpers/channel-access.ts`
 * at `c2eb843` (MIT, hzrd149), which `/helpers` doesn't export. The library
 * predates Locked Channels, so the scoped certificate (`rcert`) path is
 * written from the spec alone.
 *
 * Every input here is untrusted: anyone holding the community root can place
 * a delivery on the plane, and anyone can put a blob at anyone's locator.
 * Nothing in this module throws on malformed input; it answers `undefined`.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

import { recipientLocator, writerGroupKey } from "@/lib/concord/derive";
import { KIND_REKEY, KIND_SEAL_ENCRYPTED } from "@/lib/concord/kinds";
import { base64ToBytes, type RekeyBlob } from "@/lib/concord/rekey";
import type { OpenedEvent } from "@/lib/concord/stream";
import {
  ADD_REACTIONS_BIT,
  CONNECT_BIT,
  verifyScopedCertificate,
  verifyWriterCertificate,
  type ScopedCertificate,
  type WritersView,
} from "@/lib/concord/writers";

const HEX32 = /^[0-9a-f]{64}$/i;
const SIGNATURE = /^[0-9a-f]{128}$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const U32_MAX = 0xffffffff;
const U64_MAX = (1n << 64n) - 1n;
const ASCII = new TextEncoder();

/** "a reader accepts up to 120" blobs (CORD-06 §1). */
export const MAX_DELIVERY_BLOBS = 120;

/** The two secret-carrying scopes this reader adopts. */
export type WriterDeliveryKind = "writer" | "certifier";

/**
 * A delivery's scope id (CORD-06 §1, CORD-02 A.7): a restricted Channel's
 * writer or certifier scope, `sha256("concord/<kind>-scope" ‖ channel_id)`,
 * a Channel's history scope likewise, and for a read key the Channel's own
 * id32, the scope its rotations use.
 */
export function deliveryScopeId(
  channelIdHex: string,
  kind: WriterDeliveryKind | "history" | "read",
): Uint8Array {
  if (kind === "read") return hexToBytes(channelIdHex);
  return sha256(
    concat(ASCII.encode(`concord/${kind}-scope`), hexToBytes(channelIdHex)),
  );
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function parseDecimal(raw: string | undefined): number | undefined {
  if (raw === undefined || !DECIMAL.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** A writer or certifier delivery, as its wire says; no verdict yet. */
export interface WriterDelivery {
  /** The deliverer: the seal's signer, which is the rumor's author. */
  deliverer: string;
  channelIdHex: string;
  kind: WriterDeliveryKind;
  /** The writer epoch whose secret it delivers. */
  epoch: number;
  /** The `writer` tag: the pubkey the secret claims to derive to. */
  claims: string;
  blobs: RekeyBlob[];
  /** Recipient → whole certificate signature (`cert`). */
  certificates: Map<string, string>;
  /** Recipient → scoped certificate (`rcert`, Locked Channels). */
  scoped: Map<string, ScopedCertificate>;
  mint?: { part: number; parts: number };
  /** Rumor ms, for ordering only. */
  ms: number;
}

/**
 * Read one opened access-plane event as a writer or certifier delivery.
 *
 * Anything else answers `undefined`: a rotation-shaped 3303 (`prevepoch`,
 * `prevcommit`, `chunk`, `sever`: "carries exactly these tags"), a plaintext
 * seal, a read-key or history delivery (not adopted here), a scope that
 * isn't this Channel's, a repeated singleton tag. A recipient named by two
 * `cert` (or two `rcert`) tags gets none: an ambiguous certificate is none.
 */
export function parseWriterDelivery(
  opened: Pick<
    OpenedEvent,
    "author" | "kind" | "tags" | "content" | "ms" | "sealKind"
  > & { pubkey?: string },
  channelIdHex: string,
): WriterDelivery | undefined {
  if (!HEX32.test(channelIdHex)) return undefined;
  if (opened.kind !== KIND_REKEY) return undefined;
  // Read off the wire only: a seal must be encrypted (CORD-02 §5).
  if (opened.sealKind !== KIND_SEAL_ENCRYPTED) return undefined;
  if (typeof opened.author !== "string" || !HEX32.test(opened.author)) {
    return undefined;
  }
  const channel = channelIdHex.toLowerCase();
  const singleton = new Map<string, string>();
  const certificates = new Map<string, string>();
  const certSeen = new Set<string>();
  const scoped = new Map<string, ScopedCertificate>();
  const scopedSeen = new Set<string>();
  let mint: WriterDelivery["mint"];
  let mintSeen = false;
  if (!Array.isArray(opened.tags)) return undefined;
  for (const tag of opened.tags) {
    if (!Array.isArray(tag) || tag.some((v) => typeof v !== "string")) {
      continue;
    }
    const [name, value, extra, rights] = tag;
    if (["prevepoch", "prevcommit", "chunk", "sever"].includes(name)) {
      return undefined;
    }
    if (["scope", "newepoch", "delivery", "writer"].includes(name)) {
      if (tag.length !== 2 || singleton.has(name)) return undefined;
      singleton.set(name, value);
    } else if (name === "mint" && !mintSeen) {
      // "the first such tag"; a malformed one makes this no part of a mint.
      mintSeen = true;
      const part = parseDecimal(value);
      const parts = parseDecimal(extra);
      if (
        tag.length === 3 &&
        part !== undefined &&
        parts !== undefined &&
        part >= 1 &&
        part <= parts &&
        parts <= U32_MAX
      ) {
        mint = { part, parts };
      }
    } else if (name === "cert") {
      if (typeof value !== "string" || !HEX32.test(value)) continue;
      const recipient = value.toLowerCase();
      if (certSeen.has(recipient)) certificates.delete(recipient);
      else if (tag.length === 3 && SIGNATURE.test(extra)) {
        certificates.set(recipient, extra);
      }
      certSeen.add(recipient);
    } else if (name === "rcert") {
      if (typeof value !== "string" || !HEX32.test(value)) continue;
      const recipient = value.toLowerCase();
      const r = DECIMAL.test(rights ?? "") ? BigInt(rights) : undefined;
      if (scopedSeen.has(recipient)) scoped.delete(recipient);
      else if (
        tag.length === 4 &&
        SIGNATURE.test(extra) &&
        r !== undefined &&
        r <= U64_MAX
      ) {
        scoped.set(recipient, { signature: extra, rights: r });
      }
      scopedSeen.add(recipient);
    }
  }
  if (singleton.get("delivery") !== "access") return undefined;
  const scope = singleton.get("scope")?.toLowerCase();
  const epoch = parseDecimal(singleton.get("newepoch"));
  if (!scope || epoch === undefined || epoch < 1) return undefined;
  const kind = (["writer", "certifier"] as const).find(
    (k) => scope === bytesToHex(deliveryScopeId(channel, k)),
  );
  if (!kind) return undefined;
  const claims = singleton.get("writer")?.toLowerCase();
  if (!claims || !HEX32.test(claims)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(opened.content);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_DELIVERY_BLOBS) {
    return undefined;
  }
  const blobs: RekeyBlob[] = [];
  for (const b of parsed) {
    if (b === null || typeof b !== "object" || Array.isArray(b)) continue;
    const { locator, wrapped } = b as Record<string, unknown>;
    if (
      typeof locator === "string" &&
      HEX32.test(locator) &&
      typeof wrapped === "string" &&
      wrapped.length > 0
    ) {
      blobs.push({ locator: locator.toLowerCase(), wrapped });
    }
  }
  const writerForm = kind === "writer";
  return {
    deliverer: opened.author.toLowerCase(),
    channelIdHex: channel,
    kind,
    epoch,
    claims,
    blobs,
    certificates: writerForm ? certificates : new Map(),
    scoped: writerForm ? scoped : new Map(),
    ...(writerForm && mint ? { mint } : {}),
    ms: opened.ms,
  };
}

/** The blob at `recipient`'s locator, if the delivery holds one. */
export function blobFor(
  delivery: Pick<
    WriterDelivery | ReadKeyDelivery | HistoryDelivery,
    "deliverer" | "channelIdHex" | "kind" | "epoch" | "blobs"
  >,
  recipient: string,
): RekeyBlob | undefined {
  if (!HEX32.test(recipient)) return undefined;
  let locator: string;
  try {
    locator = bytesToHex(
      recipientLocator(
        hexToBytes(delivery.deliverer),
        hexToBytes(recipient.toLowerCase()),
        deliveryScopeId(delivery.channelIdHex, delivery.kind),
        delivery.epoch,
      ),
    );
  } catch {
    return undefined;
  }
  return delivery.blobs.find((b) => b.locator === locator);
}

/**
 * Decode a blob's NIP-44 plaintext: canonical padded base64 of exactly 72
 * bytes, `scope_id ‖ epoch_be ‖ secret`, its scope and epoch the delivery's
 * own (CORD-06 §1: "a recipient verifies both against the event's tags").
 */
export function decodeDeliveredSecret(
  plaintext: string,
  delivery: Pick<
    WriterDelivery | ReadKeyDelivery,
    "channelIdHex" | "kind" | "epoch"
  >,
): Uint8Array | undefined {
  if (typeof plaintext !== "string" || plaintext.length !== 96) {
    return undefined;
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(plaintext);
  } catch {
    return undefined;
  }
  if (bytes.length !== 72) return undefined;
  // Canonical only: a second spelling of one blob is a different blob.
  if (btoaBytes(bytes) !== plaintext) return undefined;
  const scope = deliveryScopeId(delivery.channelIdHex, delivery.kind);
  for (let i = 0; i < 32; i++) if (bytes[i] !== scope[i]) return undefined;
  const epoch = new DataView(bytes.buffer, bytes.byteOffset + 32, 8);
  if (epoch.getBigUint64(0) !== BigInt(delivery.epoch)) return undefined;
  return bytes.slice(40, 72);
}

function btoaBytes(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** The reader's facts at the moment it judges a delivery. */
export interface WriterAdoptionAuthority {
  communityIdHex: string;
  /** This reader (x-only hex, lowercase). */
  self: string;
  owner: string;
  /** The Community's current root epoch. */
  rootEpoch: number;
  ledger: WritersView;
  /** Unbanned holders of MANAGE_CHANNELS (by the Roster as it stands). */
  manages: (member: string) => boolean;
  /**
   * The member's resolved permissions at this Channel, VIEW_CHANNEL
   * included; `undefined` when this client can't resolve them, which is
   * never a grant here.
   */
  permissions: (member: string) => bigint | undefined;
  isBanned: (member: string) => boolean;
  /** "A member who left or was removed is no writer." */
  isMember: (member: string) => boolean;
}

/** What a reader keeps from one delivery. */
export interface AdoptedWriterKey {
  channelIdHex: string;
  kind: WriterDeliveryKind;
  epoch: number;
  /** The writer address (writer form) or the certifier's pubkey. */
  pubkey: string;
  secret: Uint8Array;
  /** This reader's whole certificate, when it carried one. */
  certificate?: string;
  /** This reader's scoped certificate (Locked windows). */
  scoped?: ScopedCertificate;
  deliverer: string;
}

const P = {
  MANAGE_CHANNELS: 1n << 1n,
  MANAGE_MESSAGES: 1n << 5n,
  VIEW_CHANNEL: 1n << 13n,
  SEND_MESSAGES: 1n << 14n,
  ADD_REACTIONS: ADD_REACTIONS_BIT,
  CONNECT: CONNECT_BIT,
};

const holds = (p: bigint | undefined, bit: bigint) =>
  p !== undefined && (p & (P.VIEW_CHANNEL | bit)) === (P.VIEW_CHANNEL | bit);

/**
 * Whether a delivery's deliverer could serve anyone: unbanned, and the live
 * epoch's minter or a MANAGE_CHANNELS holder ("Serving and certifying").
 * Checked before the pairwise decrypt too, so a flood of deliveries sealed
 * by throwaway keys costs the signer nothing.
 */
export function delivererCanServe(
  delivery: Pick<WriterDelivery, "deliverer">,
  a: Pick<WriterAdoptionAuthority, "ledger" | "owner" | "manages" | "isBanned">,
): boolean {
  if (a.isBanned(delivery.deliverer)) return false;
  const by = a.ledger.active?.by;
  if (by !== undefined && delivery.deliverer === by.toLowerCase()) return true;
  return delivery.deliverer === a.owner || a.manages(delivery.deliverer);
}

/**
 * Whether this reader adopts what a delivery hands it (CORD-03 §1).
 *
 * The checks, all of them, before anything is kept:
 * - it names the ledger's LIVE writer entry: its epoch, minted under the
 *   current root, and the secret derives to exactly the address (writer) or
 *   key (certifier) that entry names, and to the `writer` tag;
 * - the deliverer is unbanned and is that epoch's minter or a MANAGE_CHANNELS
 *   holder ("Serving and certifying"; the library reads it the same way);
 * - the reader is an unbanned member, and:
 *   - certifier: manages the Channel (the owner always does);
 *   - writer: manages it, or the Roster lets it post (SEND_MESSAGES) and no
 *     `stop` in that window names it; in a Locked window, also a holder of
 *     ADD_REACTIONS, CONNECT or MANAGE_MESSAGES, on a scoped certificate;
 * - at an epoch that names a certifier, a non-manager takes the key only
 *   with a certificate that certifier signed for it ("a delivery that
 *   carried no certificate for them served nobody"). A manager may take it
 *   bare: it can certify itself with the certifier secret, and its posts
 *   stand as a manager's.
 *
 * Retired epochs aren't adopted: nothing is posted there again.
 */
export function judgeWriterDelivery(
  delivery: WriterDelivery,
  secret: Uint8Array,
  a: WriterAdoptionAuthority,
): AdoptedWriterKey | undefined {
  const self = a.self.toLowerCase();
  const active = a.ledger.active;
  if (!active || active.epoch !== delivery.epoch) return undefined;
  if (active.root !== a.rootEpoch) return undefined;
  const window = a.ledger.windows.find(
    (w) => w.epoch === delivery.epoch && !w.retired,
  );
  if (!window || window.writer !== active.writer) return undefined;
  if (!delivererCanServe(delivery, a) || a.isBanned(self)) return undefined;
  if (self !== a.owner && !a.isMember(self)) return undefined;
  const manager = self === a.owner || a.manages(self);
  const certifier = window.certifier;

  if (delivery.kind === "certifier") {
    if (!manager || !certifier || delivery.claims !== certifier) {
      return undefined;
    }
    let pk: string;
    try {
      pk = bytesToHex(schnorr.getPublicKey(secret));
    } catch {
      return undefined;
    }
    if (pk !== certifier) return undefined;
    return {
      channelIdHex: delivery.channelIdHex,
      kind: "certifier",
      epoch: delivery.epoch,
      pubkey: certifier,
      secret,
      deliverer: delivery.deliverer,
    };
  }

  if (delivery.claims !== active.writer) return undefined;
  let derived: string;
  try {
    derived = writerGroupKey(
      secret,
      hexToBytes(delivery.channelIdHex),
      delivery.epoch,
    ).pk;
  } catch {
    return undefined;
  }
  if (derived !== active.writer) return undefined;

  const perms = a.permissions(self);
  const stopped = window.stops.has(self);
  const poster = holds(perms, P.SEND_MESSAGES) && !stopped;
  const scopedHolder =
    active.locked &&
    !stopped &&
    !holds(perms, P.SEND_MESSAGES) &&
    (holds(perms, P.ADD_REACTIONS) ||
      holds(perms, P.CONNECT) ||
      holds(perms, P.MANAGE_MESSAGES));
  if (!manager && !poster && !scopedHolder) return undefined;

  const base = {
    channelIdHex: delivery.channelIdHex,
    kind: "writer" as const,
    epoch: delivery.epoch,
    pubkey: active.writer,
    secret,
    deliverer: delivery.deliverer,
  };
  // An epoch that names no certifier is judged on its window alone.
  if (!certifier) return base;
  const cert = delivery.certificates.get(self);
  const whole =
    cert !== undefined &&
    verifyWriterCertificate(
      cert,
      a.communityIdHex,
      delivery.channelIdHex,
      delivery.epoch,
      self,
      certifier,
    );
  if (whole && (manager || poster)) return { ...base, certificate: cert };
  const rc = delivery.scoped.get(self);
  const scopedOk =
    active.locked &&
    rc !== undefined &&
    verifyScopedCertificate(
      rc,
      a.communityIdHex,
      delivery.channelIdHex,
      delivery.epoch,
      self,
      certifier,
    );
  if (scopedOk) return { ...base, scoped: rc };
  return manager ? base : undefined;
}

// ── Read keys (CORD-03 §5) ──────────────────────────────────────────────────

/**
 * A read-key delivery, as its wire says; no verdict yet. Its scope is the
 * Channel's own id32 and its 72-byte blob `channel_id ‖ epoch_be ‖ key`: the
 * Channel rotation's shape, but never a rotation (CORD-06 §1).
 */
export interface ReadKeyDelivery {
  /** The deliverer: the seal's signer, which is the rumor's author. */
  deliverer: string;
  channelIdHex: string;
  kind: "read";
  /** The Channel epoch whose key it delivers. */
  epoch: number;
  blobs: RekeyBlob[];
  /** The rumor's own `created_at` (seconds). */
  createdAt: number;
  /** Rumor ms, for ordering only. */
  ms: number;
}

/**
 * Read one opened access-plane event as a read-key delivery for this
 * Channel. Anything else answers `undefined`: a rotation-shaped 3303, a
 * plaintext seal, another form or scope (writer, certifier, history), a
 * `writer` tag (it names the pubkey a writer or certifier secret derives
 * to, and a read key has none), epoch 0 (the root's; a Private Channel is
 * born at 1, CORD-03 §2), a repeated singleton tag, more than 120 blobs.
 * `cert`, `rcert` and `mint` mean nothing on this form and are ignored.
 */
export function parseReadDelivery(
  opened: Pick<
    OpenedEvent,
    "author" | "kind" | "tags" | "content" | "ms" | "sealKind" | "createdAt"
  >,
  channelIdHex: string,
): ReadKeyDelivery | undefined {
  if (!HEX32.test(channelIdHex)) return undefined;
  if (opened.kind !== KIND_REKEY) return undefined;
  if (opened.sealKind !== KIND_SEAL_ENCRYPTED) return undefined;
  if (typeof opened.author !== "string" || !HEX32.test(opened.author)) {
    return undefined;
  }
  if (!Array.isArray(opened.tags)) return undefined;
  const singleton = new Map<string, string>();
  for (const tag of opened.tags) {
    if (!Array.isArray(tag) || tag.some((v) => typeof v !== "string")) {
      continue;
    }
    const [name, value] = tag;
    if (["prevepoch", "prevcommit", "chunk", "sever"].includes(name)) {
      return undefined;
    }
    if (["scope", "newepoch", "delivery", "writer"].includes(name)) {
      if (tag.length !== 2 || singleton.has(name)) return undefined;
      singleton.set(name, value);
    }
  }
  const channel = channelIdHex.toLowerCase();
  if (singleton.get("delivery") !== "access") return undefined;
  if (singleton.has("writer")) return undefined;
  if (singleton.get("scope")?.toLowerCase() !== channel) return undefined;
  const epoch = parseDecimal(singleton.get("newepoch"));
  if (epoch === undefined || epoch < 1) return undefined;
  const blobs = parseBlobs(opened.content);
  if (!blobs) return undefined;
  return {
    deliverer: opened.author.toLowerCase(),
    channelIdHex: channel,
    kind: "read",
    epoch,
    blobs,
    createdAt: opened.createdAt,
    ms: opened.ms,
  };
}

/** A delivery's blob array; `undefined` when it isn't one or holds >120. */
function parseBlobs(content: string): RekeyBlob[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_DELIVERY_BLOBS) {
    return undefined;
  }
  const blobs: RekeyBlob[] = [];
  for (const b of parsed) {
    if (b === null || typeof b !== "object" || Array.isArray(b)) continue;
    const { locator, wrapped } = b as Record<string, unknown>;
    if (
      typeof locator === "string" &&
      HEX32.test(locator) &&
      typeof wrapped === "string" &&
      wrapped.length > 0
    ) {
      blobs.push({ locator: locator.toLowerCase(), wrapped });
    }
  }
  return blobs;
}

/** "at an epoch no more than 1024 past the one it holds" (CORD-03 §5). */
export const READ_DELIVERY_MAX_JUMP = 1024;

/** The reader's facts when it judges a read-key delivery. */
export interface ReadAdoptionAuthority {
  /** This reader (x-only hex, lowercase). */
  self: string;
  owner: string;
  /**
   * A member's resolved permissions at this Channel (CORD-04 §8),
   * `undefined` when this client can't resolve them, which is never a
   * grant. A Private Channel whose seal this reader can't open reads its
   * `creator` as nobody: a lower bound, which only ever withholds.
   */
  permissions: (member: string) => bigint | undefined;
  /** Unbanned, present holders of MANAGE_CHANNELS (the owner always). */
  manages: (member: string) => boolean;
  isBanned: (member: string) => boolean;
  /** Not away by the Guestbook (left, kicked). */
  isMember: (member: string) => boolean;
  /** The fold defines this Channel as private and not deleted. */
  privateChannel: boolean;
  /** The Channel epoch this reader holds the key of; 0 for none. */
  heldEpoch: number;
  /**
   * The newest Channel epoch this reader knows the Channel reached: what
   * its rekey walk reached (the held epoch) or the sealed edition's own
   * epoch, whichever is later.
   */
  reachedEpoch: number;
  /** The sealed edition's epoch: a key below it is a stale one. */
  advertisedEpoch?: number;
  /** The epoch a rotation cut this reader out at, if one did. */
  cutEpoch?: number;
}

const READ = {
  MANAGE_CHANNELS: 1n << 1n,
  VIEW_CHANNEL: 1n << 13n,
  READ_MESSAGE_HISTORY: 1n << 18n,
};

const holdsAll = (p: bigint | undefined, bits: bigint) =>
  p !== undefined && (p & bits) === bits;

/**
 * Whether a read-key delivery's deliverer could serve anyone: unbanned,
 * present, and holding the key's Channel by this reader's fold (the owner,
 * VIEW_CHANNEL there, or MANAGE_CHANNELS: "a reader takes a Channel's key
 * from a deliverer its fold entitles or one holding MANAGE_CHANNELS",
 * CORD-04 §8). Checked before the pairwise decrypt.
 */
export function readDelivererCanServe(
  delivery: Pick<ReadKeyDelivery, "deliverer">,
  a: Pick<
    ReadAdoptionAuthority,
    "owner" | "permissions" | "manages" | "isBanned" | "isMember"
  >,
): boolean {
  const by = delivery.deliverer;
  if (by === a.owner) return true;
  if (a.isBanned(by) || !a.isMember(by)) return false;
  return holdsAll(a.permissions(by), READ.VIEW_CHANNEL) || a.manages(by);
}

/**
 * Whether the reader itself may take a delivered read key: an unbanned
 * present member (or the owner) holding VIEW_CHANNEL there, and
 * READ_MESSAGE_HISTORY ("Without the bit, history starts where access did:
 * the current epoch's key opens everything sent in it, so such a member is
 * never handed it, by a delivery or an invite bundle"; a rekey lets them in).
 */
export function readerEntitled(
  a: Pick<
    ReadAdoptionAuthority,
    "self" | "owner" | "permissions" | "isBanned" | "isMember"
  >,
): boolean {
  const self = a.self.toLowerCase();
  if (self === a.owner) return true;
  if (a.isBanned(self) || !a.isMember(self)) return false;
  return holdsAll(
    a.permissions(self),
    READ.VIEW_CHANNEL | READ.READ_MESSAGE_HISTORY,
  );
}

/**
 * What one Channel grant in an invite bundle is to this reader.
 * - `public`: its `key` is the bundle's `community_root`, "which is how a
 *   reader tells it from a Private one" (CORD-05 §1). Never kept as a
 *   private key; the Channel comes from the Control Plane fold.
 * - `private`: a Private Channel key this reader keeps.
 * - `refused`: dropped, the rest of the bundle still stands.
 */
export type BundleGrantVerdict = "public" | "private" | "refused";

/**
 * Judge one bundle grant (CORD-03 §5 Delivery, Path 1; CORD-04 §8). A bundle
 * key is a delivered key: "adopted only by a member the reader's own fold
 * says is entitled, from a deliverer it says holds the key's Channel and
 * hasn't banned". The deliverer is a Direct Invite's proven seal author; a
 * link has none (its signer is a throwaway, CORD-05 §1), so only the reader's
 * own entitlement is judged there.
 *
 * A legacy fold resolves no Channel permissions, so there only a banned
 * deliverer and a Channel the fold calls public or deleted are refused.
 */
export function judgeBundleGrant(
  grant: { id: string; key: string },
  ctx: {
    /** The bundle's `community_root`, hex. */
    root: string;
    /** A Direct Invite's seal author; absent for a link. */
    sender?: string;
    /** The fold resolves Channel permissions (Roles v2). */
    rolesV2: boolean;
    /** The fold's definition of this Channel, if any. */
    channel?: { isPrivate: boolean; deleted: boolean };
    authority: Pick<
      ReadAdoptionAuthority,
      "self" | "owner" | "permissions" | "manages" | "isBanned" | "isMember"
    >;
  },
): BundleGrantVerdict {
  if (grant.key.toLowerCase() === ctx.root.toLowerCase()) return "public";
  if (ctx.channel && (!ctx.channel.isPrivate || ctx.channel.deleted)) {
    return "refused";
  }
  const sender = ctx.sender?.toLowerCase();
  const a = ctx.authority;
  if (sender && sender !== a.owner && a.isBanned(sender)) return "refused";
  if (!ctx.rolesV2) return "private";
  if (!ctx.channel) return "refused";
  if (!readerEntitled(a)) return "refused";
  if (sender && !readDelivererCanServe({ deliverer: sender }, a)) {
    return "refused";
  }
  return "private";
}

/**
 * Whether the epoch a read key is delivered at is one this reader may move
 * to: past the held one by at most 1024, no more than one past what its walk
 * reached ("taking only an epoch its rekey walk has reached or the one
 * after"), not below the sealed edition's epoch, and above a rotation that
 * cut it ("A member who held the previous epoch and whom that rotation left
 * out was cut by it, and no holder serves them").
 */
export function readEpochAdmissible(
  epoch: number,
  a: Pick<
    ReadAdoptionAuthority,
    "heldEpoch" | "reachedEpoch" | "advertisedEpoch" | "cutEpoch"
  >,
): boolean {
  if (!Number.isSafeInteger(epoch) || epoch < 1) return false;
  if (epoch <= a.heldEpoch) return false;
  if (epoch - a.heldEpoch > READ_DELIVERY_MAX_JUMP) return false;
  if (epoch > a.reachedEpoch + 1) return false;
  if (a.advertisedEpoch !== undefined && epoch < a.advertisedEpoch) {
    return false;
  }
  if (a.cutEpoch !== undefined && epoch <= a.cutEpoch) return false;
  return true;
}

/** What a reader keeps from one read-key delivery. */
export interface AdoptedReadKey {
  channelIdHex: string;
  epoch: number;
  key: Uint8Array;
  deliverer: string;
  /**
   * The delivery's own `created_at`, as its deliverer wrote it: for
   * ordering only, never a cutoff.
   */
  deliveredAt: number;
}

/**
 * Whether this reader adopts the key a read delivery hands it (CORD-03 §5),
 * every check before anything is kept: the Channel is private by the fold;
 * the reader is entitled to it; the deliverer holds it and isn't banned; the
 * epoch is admissible. "A delivery is never a rotation": adopting moves this
 * reader forward and removes nobody.
 */
export function judgeReadDelivery(
  delivery: ReadKeyDelivery,
  key: Uint8Array,
  a: ReadAdoptionAuthority,
): AdoptedReadKey | undefined {
  if (!a.privateChannel || key.length !== 32) return undefined;
  if (!readerEntitled(a)) return undefined;
  if (!readDelivererCanServe(delivery, a)) return undefined;
  if (!readEpochAdmissible(delivery.epoch, a)) return undefined;
  return {
    channelIdHex: delivery.channelIdHex,
    epoch: delivery.epoch,
    key,
    deliverer: delivery.deliverer,
    deliveredAt: delivery.createdAt,
  };
}

// ── Read-only history (CORD-03 §5 Read Message History) ────────────────────

/** "60 of the 104-byte history form" are sent; a reader accepts 120 still. */
const HISTORY_BLOB_BYTES = 104;

/**
 * A history delivery, as its wire says; no verdict yet. One earlier epoch
 * per event, scope the Channel's history scope, blob `history_scope ‖
 * epoch_be ‖ address ‖ conv_key`: the epoch's Chat Plane address and
 * conversation key, never its secret.
 */
export interface HistoryDelivery {
  deliverer: string;
  channelIdHex: string;
  kind: "history";
  epoch: number;
  blobs: RekeyBlob[];
  ms: number;
}

/**
 * Read one opened access-plane event as a history delivery for this
 * Channel. Anything else answers `undefined`: a rotation-shaped 3303, a
 * plaintext seal, form `access`, another scope, a `writer` tag, epoch 0 (a
 * Private Channel's epochs start at 1), a repeated singleton, >120 blobs.
 */
export function parseHistoryDelivery(
  opened: Pick<
    OpenedEvent,
    "author" | "kind" | "tags" | "content" | "ms" | "sealKind"
  >,
  channelIdHex: string,
): HistoryDelivery | undefined {
  if (!HEX32.test(channelIdHex)) return undefined;
  if (opened.kind !== KIND_REKEY) return undefined;
  if (opened.sealKind !== KIND_SEAL_ENCRYPTED) return undefined;
  if (typeof opened.author !== "string" || !HEX32.test(opened.author)) {
    return undefined;
  }
  if (!Array.isArray(opened.tags)) return undefined;
  const singleton = new Map<string, string>();
  for (const tag of opened.tags) {
    if (!Array.isArray(tag) || tag.some((v) => typeof v !== "string")) {
      continue;
    }
    const [name, value] = tag;
    if (["prevepoch", "prevcommit", "chunk", "sever"].includes(name)) {
      return undefined;
    }
    if (["scope", "newepoch", "delivery", "writer"].includes(name)) {
      if (tag.length !== 2 || singleton.has(name)) return undefined;
      singleton.set(name, value);
    }
  }
  const channel = channelIdHex.toLowerCase();
  if (singleton.get("delivery") !== "history") return undefined;
  if (singleton.has("writer")) return undefined;
  if (
    singleton.get("scope")?.toLowerCase() !==
    bytesToHex(deliveryScopeId(channel, "history"))
  ) {
    return undefined;
  }
  const epoch = parseDecimal(singleton.get("newepoch"));
  if (epoch === undefined || epoch < 1) return undefined;
  const blobs = parseBlobs(opened.content);
  if (!blobs) return undefined;
  return {
    deliverer: opened.author.toLowerCase(),
    channelIdHex: channel,
    kind: "history",
    epoch,
    blobs,
    ms: opened.ms,
  };
}

/** A read-only plane: where to find it and how to open it. Never a secret. */
export interface HistoryPlane {
  /** The epoch's Chat Plane address (x-only hex). */
  address: string;
  convKey: Uint8Array;
}

/**
 * Decode a history blob's NIP-44 plaintext: canonical padded base64 of
 * exactly 104 bytes, its scope the Channel's history scope and its epoch the
 * delivery's, its address a point on the curve. A 72-byte blob (a key) is
 * refused by width, so a history blob can't be spliced in as a current key
 * nor a key as history.
 */
export function decodeHistoryBlob(
  plaintext: string,
  delivery: Pick<HistoryDelivery, "channelIdHex" | "epoch">,
): HistoryPlane | undefined {
  if (typeof plaintext !== "string" || plaintext.length !== 140) {
    return undefined;
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(plaintext);
  } catch {
    return undefined;
  }
  if (bytes.length !== HISTORY_BLOB_BYTES) return undefined;
  if (btoaBytes(bytes) !== plaintext) return undefined;
  const scope = deliveryScopeId(delivery.channelIdHex, "history");
  for (let i = 0; i < 32; i++) if (bytes[i] !== scope[i]) return undefined;
  const epoch = new DataView(bytes.buffer, bytes.byteOffset + 32, 8);
  if (epoch.getBigUint64(0) !== BigInt(delivery.epoch)) return undefined;
  const address = bytesToHex(bytes.slice(40, 72));
  try {
    // An x-only address must lift to a curve point (BIP-340).
    schnorr.utils.lift_x(BigInt(`0x${address}`));
  } catch {
    return undefined;
  }
  return { address, convKey: bytes.slice(72, 104) };
}

/** What a reader keeps from one history delivery. */
export interface AdoptedHistory extends HistoryPlane {
  channelIdHex: string;
  epoch: number;
  deliverer: string;
}

/**
 * Whether this reader keeps the read-only history a delivery hands it
 * (CORD-03 §5): the Channel is private by the fold; the reader is entitled
 * with READ_MESSAGE_HISTORY ("Without the bit, history starts where access
 * did"); the deliverer holds the Channel by the fold ("A reader takes
 * history only from a deliverer its fold entitles to the Channel"); the
 * reader holds the Channel's key, and the epoch is an earlier one, at most
 * 1024 below it. An epoch it already reads is the caller's to skip.
 */
export function judgeHistoryDelivery(
  delivery: HistoryDelivery,
  plane: HistoryPlane,
  a: ReadAdoptionAuthority,
): AdoptedHistory | undefined {
  if (!a.privateChannel || plane.convKey.length !== 32) return undefined;
  if (!readerEntitled(a)) return undefined;
  if (!readDelivererCanServe(delivery, a)) return undefined;
  if (!historyEpochAdmissible(delivery.epoch, a)) return undefined;
  return {
    channelIdHex: delivery.channelIdHex,
    epoch: delivery.epoch,
    address: plane.address,
    convKey: plane.convKey,
    deliverer: delivery.deliverer,
  };
}

/** An earlier epoch of a Channel this reader holds, ≤1024 below it. */
export function historyEpochAdmissible(
  epoch: number,
  a: Pick<ReadAdoptionAuthority, "heldEpoch">,
): boolean {
  if (!Number.isSafeInteger(epoch) || epoch < 1) return false;
  if (a.heldEpoch < 1 || epoch >= a.heldEpoch) return false;
  return a.heldEpoch - epoch <= READ_DELIVERY_MAX_JUMP;
}
