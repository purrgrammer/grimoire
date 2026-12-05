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
 * A restricted Channel's writer or certifier scope (CORD-06 §1, CORD-02
 * A.7): `sha256("concord/<kind>-scope" ‖ channel_id)`.
 */
export function deliveryScopeId(
  channelIdHex: string,
  kind: WriterDeliveryKind | "history",
): Uint8Array {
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
  delivery: WriterDelivery,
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
  delivery: Pick<WriterDelivery, "channelIdHex" | "kind" | "epoch">,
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
