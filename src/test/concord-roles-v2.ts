/**
 * A Roles v2 Community (CORD-04 §1–§3), minted by hand for tests.
 *
 * Built from the spec text and grimoire's own derivations, NOT from
 * `@applesauce/concord`'s writers: the point of these fixtures is to check the
 * library's fold against the spec, and a fixture minted by the code under test
 * would agree with it whatever it did. The marked-hash helper is itself pinned
 * to the spec's test vector (`roles-v2.test.ts`).
 *
 * Throwaway keys only; nothing here touches a relay.
 */

import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";

import {
  bytesToHex,
  communityIdOf,
  grantLocator,
  hex32,
  hexToBytes,
  random32,
} from "@/lib/concord/derive";
import { buildRumor, type OpenedEvent } from "@/lib/concord/stream";
import { editionPreimage } from "@/lib/concord/version";

/** CORD-02 A.6 coordinate: HKDF(community_id, label ‖ 0x00 ‖ id[32]). */
export function coordinate(
  communityId: Uint8Array,
  label: string,
  id: Uint8Array = new Uint8Array(32),
): Uint8Array {
  const l = new TextEncoder().encode(label);
  const info = new Uint8Array(l.length + 33);
  info.set(l, 0);
  info.set(id, l.length + 1);
  return hkdf(sha256, communityId, new Uint8Array(0), info, 32);
}

/**
 * CORD-04 §1 marked edition hash:
 * `SHA-256(signing_bytes ‖ utf8("concord/edition-signer") ‖ signer[32])`.
 */
export function markedHash(
  entityId: Uint8Array,
  version: bigint,
  prev: Uint8Array | undefined,
  content: string,
  signerHex: string,
): Uint8Array {
  const pre = editionPreimage(
    entityId,
    version,
    prev,
    new TextEncoder().encode(content),
  );
  const label = new TextEncoder().encode("concord/edition-signer");
  const signer = hexToBytes(signerHex);
  const all = new Uint8Array(pre.length + label.length + signer.length);
  all.set(pre, 0);
  all.set(label, pre.length);
  all.set(signer, pre.length + label.length);
  return sha256(all);
}

export interface Actor {
  sk: Uint8Array;
  pk: string;
}

export function actor(): Actor {
  const sk = generateSecretKey();
  return { sk, pk: getPublicKey(sk) };
}

let seq = 0;

/** One opened kind-3308 edition, marked unless `marked: false`. */
export interface EditionSpec {
  vsk: string;
  eid: Uint8Array;
  content: unknown;
  by: Actor;
  version?: bigint;
  prev?: Uint8Array;
  vac?: [string, string, string];
  marked?: boolean;
  createdAt?: number;
}

export interface V2Community {
  owner: Actor;
  cid: Uint8Array;
  /** The epoch-0 `community_root`; throwaway. */
  root: Uint8Array;
  cidHex: string;
  everyone: Uint8Array;
  binding: string;
  grantEid(member: string): Uint8Array;
  /** Build an edition; returns it with the hash the next one (or a `vac`) cites. */
  edition(spec: EditionSpec): { event: OpenedEvent; hash: Uint8Array };
  /** A `vac` naming `member`'s Grant at `version`/`hash`. */
  vac(
    member: string,
    version: bigint,
    hash: Uint8Array,
  ): [string, string, string];
}

export function v2Community(
  opts: { owner?: Actor; cid?: Uint8Array } = {},
): V2Community {
  const owner = opts.owner ?? actor();
  const cid = opts.cid ?? communityIdOf(hex32(owner.pk), random32());
  const binding = bytesToHex(coordinate(cid, "concord/edition-binding"));
  const everyone = coordinate(cid, "concord/everyone");
  const grantEid = (member: string) => grantLocator(cid, hex32(member));
  return {
    owner,
    cid,
    root: random32(),
    cidHex: bytesToHex(cid),
    everyone,
    binding,
    grantEid,
    vac: (member, version, hash) => [
      bytesToHex(grantEid(member)),
      version.toString(),
      bytesToHex(hash),
    ],
    edition(spec) {
      const version = spec.version ?? 1n;
      const content =
        typeof spec.content === "string"
          ? spec.content
          : JSON.stringify(spec.content);
      const marked = spec.marked ?? true;
      const tags: string[][] = [
        ["vsk", spec.vsk],
        ["eid", bytesToHex(spec.eid)],
        ["ev", version.toString()],
        ...(spec.prev ? [["ep", bytesToHex(spec.prev)]] : []),
        ...(spec.vac ? [["vac", ...spec.vac]] : []),
        ...(marked
          ? [
              ["eh", "2"],
              ["eb", binding],
            ]
          : []),
      ];
      const createdAt = spec.createdAt ?? 1_700_000_000 + seq++;
      const rumor = buildRumor({
        kind: 3308,
        content,
        tags,
        pubkey: spec.by.pk,
        createdAtSecs: createdAt,
        ms: null,
      });
      const event: OpenedEvent = {
        rumorId: rumor.id,
        author: spec.by.pk,
        kind: 3308,
        content,
        tags,
        createdAt,
        ms: createdAt * 1000,
        sealKind: 20014,
      };
      const hash = marked
        ? markedHash(spec.eid, version, spec.prev, content, spec.by.pk)
        : sha256(
            editionPreimage(
              spec.eid,
              version,
              spec.prev,
              new TextEncoder().encode(content),
            ),
          );
      return { event, hash };
    },
  };
}

/** The switching `@everyone` defaults (CORD-04 §3). */
export const EVERYONE_DEFAULTS =
  (1n << 13n) |
  (1n << 14n) |
  (1n << 15n) |
  (1n << 16n) |
  (1n << 17n) |
  (1n << 18n) |
  (1n << 19n) |
  (1n << 20n) |
  (1n << 21n) |
  (1n << 29n);

/**
 * CORD-03 §1: a Writers ledger (vsk 18) for `channel`, minted by the owner,
 * dated now (the fold refuses an entry an hour ahead). `locked` marks the
 * writer window Locked; `reopened` appends an `open` entry after it.
 */
export function writersLedger(
  c: V2Community,
  channel: Uint8Array,
  opts: { locked?: boolean; reopened?: boolean } = {},
): OpenedEvent[] {
  const createdAt = Math.floor(Date.now() / 1000) - 120;
  const writer = {
    at: createdAt * 1000,
    epoch: 1,
    writer: actor().pk,
    root: 0,
    by: c.owner.pk,
    certifier: actor().pk,
    ...(opts.locked ? { locked: true } : {}),
  };
  const first = c.edition({
    vsk: "18",
    eid: coordinate(c.cid, "concord/writers", channel),
    content: { channel: bytesToHex(channel), ledger: [writer] },
    by: c.owner,
    createdAt,
  });
  if (!opts.reopened) return [first.event];
  return [
    first.event,
    c.edition({
      vsk: "18",
      eid: coordinate(c.cid, "concord/writers", channel),
      version: 2n,
      prev: first.hash,
      content: {
        channel: bytesToHex(channel),
        ledger: [writer, { at: (createdAt + 60) * 1000, open: true }],
      },
      by: c.owner,
      createdAt: createdAt + 60,
    }).event,
  ];
}

/**
 * CORD-03 §1: a Writers ledger chain for `channel`, one entry appended per
 * edition as the spec requires, each edition dated at its new entry (whole
 * seconds rounded down) and signed by `by` (the owner by default).
 */
export function writersChain(
  c: V2Community,
  channel: Uint8Array,
  entries: Array<Record<string, unknown> & { at: number }>,
  by: Actor = c.owner,
  /** Top-level fields beside `channel` and `ledger` (a `seal`), per edition. */
  top: (index: number) => Record<string, unknown> = () => ({}),
): OpenedEvent[] {
  const eid = coordinate(c.cid, "concord/writers", channel);
  const out: OpenedEvent[] = [];
  let prev: Uint8Array | undefined;
  for (let i = 0; i < entries.length; i++) {
    const built = c.edition({
      vsk: "18",
      eid,
      version: BigInt(i + 1),
      ...(prev ? { prev } : {}),
      content: {
        channel: bytesToHex(channel),
        ledger: entries.slice(0, i + 1),
        ...top(i),
      },
      by,
      createdAt: Math.floor(entries[i].at / 1000),
    });
    out.push(built.event);
    prev = built.hash;
  }
  return out;
}
