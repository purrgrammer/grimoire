/**
 * Where a write goes in a restricted Channel, and what it carries
 * (CORD-03 §1 "What moves", "Writer certificates", "Locked Channels").
 *
 * Pure. Given the ledger the reader holds and the writer and certifier keys
 * it adopted from the access plane (`concord-writer-keys.ts`), plan the
 * write's route: the writer address that signs its wrap, the read key that
 * encrypts it, and the tags its rumor commits (`wepoch`, and the certificate
 * that covers its kind). Or say why it can't be sent, in words for the user.
 *
 * Judging whether the planned write would stand is the caller's, with the
 * reader's own judge (`judgeWrite`), before anything is signed.
 */

import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

import { writerGroupKey, type GroupKey } from "@/lib/concord/derive";
import { KIND_DELETE, KIND_REACTION } from "@/lib/concord/kinds";
import {
  ADD_REACTIONS_BIT,
  kindMoves,
  verifyScopedCertificate,
  verifyWriterCertificate,
  writerCertificateId,
  type ScopedCertificate,
  type WritersView,
} from "@/lib/concord/writers";

/** A writer or certifier key as held (see `HeldWriterKey`). */
export interface WriterKeyMaterial {
  channelIdHex: string;
  kind: "writer" | "certifier";
  epoch: number;
  pubkey: string;
  secret: Uint8Array;
  certificate?: string;
  scoped?: ScopedCertificate;
}

/** A write's route to a writer address. */
export interface WriterRoute {
  /** Signs the wrap (the writer key) and encrypts it (the read key). */
  stream: GroupKey;
  /** The writer address: `stream.pk`. */
  writerAddress: string;
  epoch: number;
  /** Appended to the rumor: `wepoch`, then its certificate, if any. */
  tags: string[][];
}

export type WriterPlan =
  { ok: true; route: WriterRoute } | { ok: false; reason: string };

/** No key for the live writer epoch yet. */
export const WRITER_KEY_PENDING_NOTICE =
  "Waiting for your posting key for this channel. It arrives from a channel manager; you can read meanwhile.";
/** A key, but no certificate that covers this kind of write. */
export const WRITER_CERT_MISSING_NOTICE =
  "Your posting key for this channel came without a certificate, so other readers wouldn't show your posts. Ask a channel manager to certify you.";
/** In a Locked window, a scoped certificate never covers a post. */
export const WRITER_SCOPED_ONLY_NOTICE =
  "You can react in this channel, but not post.";

/** Whether a scoped certificate covers a write of `kind` (CORD-03 §1). */
function scopedCovers(scoped: ScopedCertificate, kind: number): boolean {
  if (kind === KIND_DELETE) return true;
  if (kind === KIND_REACTION) {
    return (scoped.rights & ADD_REACTIONS_BIT) === ADD_REACTIONS_BIT;
  }
  return false;
}

/**
 * Plan a write of `kind` by `self` in a Channel whose ledger moves it.
 *
 * - The key must be for the ledger's LIVE writer epoch and derive to exactly
 *   the address the ledger names (a stored key is re-checked, never trusted).
 * - At an epoch naming a certifier the write carries a certificate that
 *   certifier signed for `self`: the whole one delivered (`wcert`), or one
 *   `self` mints with the certifier secret it holds as a manager, or, in a
 *   Locked window, the scoped one (`rcert`) when its rights cover the kind.
 *   "A writer MUST NOT post there without it."
 * - An epoch naming no certifier is judged on its window alone: no tag.
 */
export function planWriterRoute(input: {
  communityIdHex: string;
  channelIdHex: string;
  /** The Channel's current READ key: it encrypts writer-address wraps. */
  readStream: Pick<GroupKey, "convKey">;
  self: string;
  kind: number;
  ledger: WritersView;
  keys: readonly WriterKeyMaterial[];
}): WriterPlan {
  const { ledger, kind, channelIdHex } = input;
  const self = input.self.toLowerCase();
  const active = ledger.active;
  if (!active || !kindMoves(kind, active.locked)) {
    return { ok: false, reason: "This write doesn't move here." };
  }
  const window = ledger.windows.find(
    (w) => w.epoch === active.epoch && !w.retired,
  );
  const writerKey = input.keys.find(
    (k) =>
      k.kind === "writer" &&
      k.channelIdHex === channelIdHex &&
      k.epoch === active.epoch &&
      k.pubkey === active.writer,
  );
  if (!window || !writerKey) {
    return { ok: false, reason: WRITER_KEY_PENDING_NOTICE };
  }
  let writer: GroupKey;
  try {
    writer = writerGroupKey(
      writerKey.secret,
      hexToBytes(channelIdHex),
      active.epoch,
    );
  } catch {
    return { ok: false, reason: WRITER_KEY_PENDING_NOTICE };
  }
  if (writer.pk !== active.writer) {
    return { ok: false, reason: WRITER_KEY_PENDING_NOTICE };
  }

  const tags: string[][] = [["wepoch", String(active.epoch)]];
  const certifier = window.certifier;
  if (certifier) {
    const cert = certificateFor(
      input,
      active.epoch,
      active.writer,
      certifier,
      self,
    );
    if (cert) {
      tags.push(["wcert", cert]);
    } else if (
      active.locked &&
      writerKey.scoped &&
      scopedCovers(writerKey.scoped, kind) &&
      verifyScopedCertificate(
        writerKey.scoped,
        input.communityIdHex,
        channelIdHex,
        active.epoch,
        self,
        certifier,
      )
    ) {
      tags.push([
        "rcert",
        writerKey.scoped.signature,
        writerKey.scoped.rights.toString(),
      ]);
    } else {
      return {
        ok: false,
        reason:
          writerKey.scoped && active.locked
            ? WRITER_SCOPED_ONLY_NOTICE
            : WRITER_CERT_MISSING_NOTICE,
      };
    }
  }
  // The wrap is signed by the writer key and encrypted under the READ key
  // (CORD-03 §1: "conv_key = the Channel's read key").
  const stream: GroupKey = {
    sk: writer.sk,
    pk: writer.pk,
    convKey: input.readStream.convKey,
  };
  return {
    ok: true,
    route: { stream, writerAddress: writer.pk, epoch: active.epoch, tags },
  };
}

/**
 * `self`'s whole certificate at this epoch: the delivered one if it still
 * verifies, else one minted with a held certifier secret ("any manager can
 * certify a writer the Channel gains without a new epoch").
 */
function certificateFor(
  input: {
    communityIdHex: string;
    channelIdHex: string;
    keys: readonly WriterKeyMaterial[];
  },
  epoch: number,
  writer: string,
  certifier: string,
  self: string,
): string | undefined {
  const { communityIdHex, channelIdHex, keys } = input;
  const delivered = keys.find(
    (k) =>
      k.kind === "writer" &&
      k.channelIdHex === channelIdHex &&
      k.epoch === epoch &&
      k.pubkey === writer,
  )?.certificate;
  if (
    delivered &&
    verifyWriterCertificate(
      delivered,
      communityIdHex,
      channelIdHex,
      epoch,
      self,
      certifier,
    )
  ) {
    return delivered;
  }
  const held = keys.find(
    (k) =>
      k.kind === "certifier" &&
      k.channelIdHex === channelIdHex &&
      k.epoch === epoch &&
      k.pubkey === certifier,
  );
  if (!held) return undefined;
  try {
    if (bytesToHex(schnorr.getPublicKey(held.secret)) !== certifier) {
      return undefined;
    }
    const id = writerCertificateId(
      communityIdHex,
      channelIdHex,
      epoch,
      self,
      certifier,
    );
    return bytesToHex(schnorr.sign(hexToBytes(id), held.secret));
  } catch {
    return undefined;
  }
}
