/**
 * Writer and certifier keys: fetch, adopt and hold (CORD-03 §1, §5).
 *
 * A restricted Channel's posters hold a writer secret per writer epoch, and
 * its managers the epoch's certifier secret, both delivered on the Channel's
 * access plane. This reads that plane for the LIVE writer epoch of every
 * Channel whose ledger moved posts away and whose key this account is owed,
 * judges each delivery addressed to it (`judgeWriterDelivery`), and keeps
 * what stands in `concordWriterKeys`.
 *
 * Read-only, like the rekey watch beside it: grimoire delivers nothing and
 * mints nothing. A POLL, for the rekey watch's reason (the address moves
 * with the root epoch, deliveries are rare), run from the same hook.
 *
 * KEY CUSTODY. The secrets never leave this module except to sign at the
 * writer address. They are never logged (errors here log a message, never a
 * value), never published, and are wiped with the account's Concord state
 * and when the Community leaves the list. See `ConcordWriterKeyRow`.
 */

import type { RelayPool } from "applesauce-relay";
import type { Filter, NostrEvent } from "nostr-tools";

import {
  blobFor,
  decodeDeliveredSecret,
  delivererCanServe,
  judgeWriterDelivery,
  parseWriterDelivery,
  type AdoptedWriterKey,
  type WriterAdoptionAuthority,
} from "@/lib/concord/access-plane";
import type { FoldedControl } from "@/lib/concord/control";
import {
  accessGroupKey,
  bytesToHex,
  hexToBytes,
  type GroupKey,
} from "@/lib/concord/derive";
import { KIND_WRAP } from "@/lib/concord/kinds";
import { pageScope, whenAuthAnswered } from "@/lib/concord/plane-sync";
import { isAuthorized, Permissions } from "@/lib/concord/roles";
import { channelPermissionsOf } from "@/lib/concord/roles-v2";
import { openWrap } from "@/lib/concord/stream";
import {
  registerStreamKeys,
  streamAuthsSettled,
} from "@/lib/concord/stream-auth";
import type { Community } from "@/lib/concord/types";
import {
  awayNow,
  type WriterDepartureSpan,
  type WritersView,
} from "@/lib/concord/writers";
import db, { type ConcordWriterKeyRow } from "@/services/db";

// ── Custody ─────────────────────────────────────────────────────────────────

/** A held writer or certifier key, decoded. */
export interface HeldWriterKey {
  channelIdHex: string;
  kind: "writer" | "certifier";
  epoch: number;
  pubkey: string;
  secret: Uint8Array;
  certificate?: string;
  scoped?: { signature: string; rights: bigint };
}

const listeners = new Set<() => void>();
let revision = 0;

/** Ring when a key is adopted or dropped, so an open window re-reads. */
export function subscribeWriterKeys(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Bumped on every change; a hook's dependency. */
export function writerKeysRevision(): number {
  return revision;
}

function ring(): void {
  revision++;
  for (const l of listeners) {
    try {
      l();
    } catch {
      // A listener's failure is its own.
    }
  }
}

function decodeRow(row: ConcordWriterKeyRow): HeldWriterKey | undefined {
  if (row.kind !== "writer" && row.kind !== "certifier") return undefined;
  if (!/^[0-9a-f]{64}$/.test(row.secret)) return undefined;
  let rights: bigint | undefined;
  if (row.scoped && /^(0|[1-9][0-9]*)$/.test(row.scoped.rights)) {
    rights = BigInt(row.scoped.rights);
  }
  return {
    channelIdHex: row.channelIdHex,
    kind: row.kind,
    epoch: row.epoch,
    pubkey: row.keyPubkey,
    secret: hexToBytes(row.secret),
    ...(row.certificate ? { certificate: row.certificate } : {}),
    ...(row.scoped && rights !== undefined
      ? { scoped: { signature: row.scoped.signature, rights } }
      : {}),
  };
}

/** Every key this account holds in one Community. */
export async function readWriterKeys(
  pubkey: string,
  idHex: string,
): Promise<HeldWriterKey[]> {
  if (!pubkey || !idHex) return [];
  try {
    const rows = await db.concordWriterKeys
      .where("[pubkey+idHex]")
      .equals([pubkey, idHex])
      .toArray();
    return rows.map(decodeRow).filter((k): k is HeldWriterKey => !!k);
  } catch {
    return [];
  }
}

/**
 * Whether `next` is worth keeping over `prior`. A newer epoch always is; at
 * one epoch only a certificate the prior lacked is (a whole one over a
 * scoped one, either over none), so a later bare delivery never takes a
 * certificate away.
 */
function improves(
  prior: ConcordWriterKeyRow | undefined,
  next: AdoptedWriterKey,
): boolean {
  if (!prior || next.epoch > prior.epoch) return true;
  if (next.epoch < prior.epoch) return false;
  const rank = (cert?: string, scoped?: unknown) => (cert ? 2 : scoped ? 1 : 0);
  return (
    rank(next.certificate, next.scoped) > rank(prior.certificate, prior.scoped)
  );
}

/** Keep an adopted key; answers whether anything changed. */
export async function storeWriterKey(
  pubkey: string,
  idHex: string,
  adopted: AdoptedWriterKey,
): Promise<boolean> {
  try {
    return await db.transaction(
      "rw",
      db.concordWriterKeys,
      db.concordCommunities,
      async () => {
        // Only for a Community still in the list: a pass that outlived a
        // logout or a leave must not write a secret back after the wipe.
        if (!(await db.concordCommunities.get([pubkey, idHex]))) return false;
        const id = [pubkey, idHex, adopted.channelIdHex, adopted.kind];
        const prior = await db.concordWriterKeys.get(id);
        if (!improves(prior, adopted)) return false;
        await db.concordWriterKeys.put({
          pubkey,
          idHex,
          channelIdHex: adopted.channelIdHex,
          kind: adopted.kind,
          epoch: adopted.epoch,
          keyPubkey: adopted.pubkey,
          secret: bytesToHex(adopted.secret),
          ...(adopted.certificate ? { certificate: adopted.certificate } : {}),
          ...(adopted.scoped
            ? {
                scoped: {
                  signature: adopted.scoped.signature,
                  rights: adopted.scoped.rights.toString(),
                },
              }
            : {}),
          deliverer: adopted.deliverer,
          updatedAt: Date.now(),
        });
        return true;
      },
    );
  } catch {
    return false;
  }
}

/**
 * Drop this account's keys: one Community's (it left the list), or all
 * (logout). "A member who leaves drops every writer and certifier secret it
 * held" (CORD-03 §1).
 */
export async function clearWriterKeys(
  pubkey: string,
  idHex?: string,
): Promise<void> {
  try {
    if (idHex) {
      await db.concordWriterKeys
        .where("[pubkey+idHex]")
        .equals([pubkey, idHex])
        .delete();
    } else {
      await db.concordWriterKeys.where("pubkey").equals(pubkey).delete();
    }
  } catch {
    // Best effort; reported by the caller's own wipe.
  }
  ring();
}

/** Drop keys of Communities no longer in the list. */
export async function pruneWriterKeys(
  pubkey: string,
  liveIds: ReadonlySet<string>,
): Promise<void> {
  try {
    const rows = await db.concordWriterKeys
      .where("pubkey")
      .equals(pubkey)
      .toArray();
    const gone = [
      ...new Set(rows.map((r) => r.idHex).filter((id) => !liveIds.has(id))),
    ];
    if (gone.length === 0) return;
    for (const id of gone) {
      await db.concordWriterKeys
        .where("[pubkey+idHex]")
        .equals([pubkey, id])
        .delete();
    }
    ring();
  } catch {
    // Best effort.
  }
}

// ── The reader's facts ──────────────────────────────────────────────────────

/** {@link WriterAdoptionAuthority} for one Channel, from the reader's fold. */
export function adoptionAuthority(
  community: Community,
  folded: FoldedControl,
  channelIdHex: string,
  ledger: WritersView,
  self: string,
  departures: ReadonlyMap<string, readonly WriterDepartureSpan[]>,
): WriterAdoptionAuthority {
  const owner = folded.ownerHex;
  const isBanned = (m: string) => folded.banned.has(m);
  return {
    communityIdHex: community.idHex,
    self,
    owner,
    rootEpoch: Number(community.rootEpoch),
    ledger,
    manages: (m) =>
      m === owner ||
      (!isBanned(m) &&
        !awayNow(departures.get(m) ?? []) &&
        isAuthorized(folded.roster, m, owner, Permissions.MANAGE_CHANNELS)),
    permissions: (m) =>
      m === owner ? ~0n : channelPermissionsOf(folded, channelIdHex, m),
    isBanned,
    isMember: (m) => m === owner || !awayNow(departures.get(m) ?? []),
  };
}

/**
 * The Channels whose live writer key this account may be owed and doesn't
 * hold in full: no key at the live epoch, or (a writer) no certificate where
 * the epoch names a certifier, or (a manager) no certifier secret.
 */
export function owedWriterChannels(
  community: Community,
  folded: FoldedControl,
  self: string,
  held: readonly HeldWriterKey[],
  departures: ReadonlyMap<string, readonly WriterDepartureSpan[]> = new Map(),
  overrides: Partial<Pick<WriterAdoptionAuthority, "permissions">> = {},
): Array<{ channelIdHex: string; ledger: WritersView }> {
  const out: Array<{ channelIdHex: string; ledger: WritersView }> = [];
  for (const [channelIdHex, ledger] of folded.writers ?? []) {
    const active = ledger.active;
    if (!active || active.root !== Number(community.rootEpoch)) continue;
    const window = ledger.windows.find(
      (w) => w.epoch === active.epoch && !w.retired,
    );
    if (!window) continue;
    const a = {
      ...adoptionAuthority(
        community,
        folded,
        channelIdHex,
        ledger,
        self,
        departures,
      ),
      ...overrides,
    };
    const manager = a.manages(self);
    // A writer the live window stops is served nothing there until a fresh
    // epoch includes them; asking again would only spend requests.
    if (!manager && window.stops.has(self)) continue;
    // Fetch only for a reader the Roster could serve: a manager, a poster,
    // or (Locked) a holder of a scoped right. Unknown permissions aren't.
    const p = a.permissions(self);
    const has = (bit: bigint) =>
      p !== undefined &&
      (p & (Permissions.VIEW_CHANNEL | bit)) ===
        (Permissions.VIEW_CHANNEL | bit);
    const entitled =
      manager ||
      has(Permissions.SEND_MESSAGES) ||
      (active.locked &&
        (has(Permissions.ADD_REACTIONS) ||
          has(Permissions.CONNECT) ||
          has(Permissions.MANAGE_MESSAGES)));
    if (!entitled || !a.isMember(self) || a.isBanned(self)) continue;
    const find = (kind: "writer" | "certifier") =>
      held.find(
        (k) =>
          k.channelIdHex === channelIdHex &&
          k.kind === kind &&
          k.epoch === active.epoch,
      );
    const writer = find("writer");
    const certified =
      !window.certifier || !!writer?.certificate || !!writer?.scoped;
    const owedCertifier = manager && !!window.certifier && !find("certifier");
    if (writer && (certified || manager) && !owedCertifier) continue;
    out.push({ channelIdHex, ledger });
  }
  return out;
}

// ── The watch ───────────────────────────────────────────────────────────────

export interface WriterKeyViewer {
  pubkey: string;
  signer: {
    nip44?: { decrypt(pubkey: string, ciphertext: string): Promise<string> };
  };
}

/**
 * How far before the live window's start a delivery for it may be dated.
 * Deliveries follow the ledger edition, but a deliverer's clock may run
 * slow; an hour is CORD-02 §5's horizon. Concord wraps carry their real
 * `created_at` (CORD-01), unlike NIP-59's backdated ones.
 */
const SINCE_SLACK_SECS = 3600;

/**
 * One pass over every owed Channel's access plane. Answers what moved:
 * `adopted` when a key or certificate was kept, `owed` while some Channel's
 * key is still missing (the caller polls sooner).
 */
export async function watchWriterDeliveries(
  community: Community,
  folded: FoldedControl,
  viewer: WriterKeyViewer,
  departures: ReadonlyMap<string, readonly WriterDepartureSpan[]>,
  opts: { pool?: RelayPool } = {},
): Promise<{ adopted: boolean; owed: boolean }> {
  const nip44 = viewer.signer.nip44;
  const self = viewer.pubkey.toLowerCase();
  if (!nip44 || community.relays.length === 0) {
    return { adopted: false, owed: false };
  }
  const held = await readWriterKeys(viewer.pubkey, community.idHex);
  const owed = owedWriterChannels(community, folded, self, held, departures);
  if (owed.length === 0) return { adopted: false, owed: false };

  let adopted = false;
  for (const { channelIdHex, ledger } of owed) {
    let plane: GroupKey;
    try {
      plane = accessGroupKey(
        community.root,
        hexToBytes(channelIdHex),
        community.rootEpoch,
      );
    } catch {
      continue;
    }
    const authority = adoptionAuthority(
      community,
      folded,
      channelIdHex,
      ledger,
      self,
      departures,
    );
    const from = ledger.windows.find(
      (w) => w.epoch === ledger.active?.epoch,
    )?.from;
    const since =
      from !== undefined
        ? Math.max(0, Math.floor(from / 1000) - SINCE_SLACK_SECS)
        : undefined;
    // The plane's own key answers a relay that gates reads on it (NIP-42).
    registerStreamKeys([{ pk: plane.pk, sk: plane.sk }], community.relays);

    const onPage = async (page: NostrEvent[]) => {
      for (const wrap of page) {
        const kept = await receiveDelivery(wrap, plane, channelIdHex, {
          self,
          nip44,
          authority,
        });
        if (!kept) continue;
        if (await storeWriterKey(viewer.pubkey, community.idHex, kept)) {
          adopted = true;
        }
      }
    };

    await Promise.all(
      community.relays.map(async (url) => {
        const filter: Filter = {
          kinds: [KIND_WRAP],
          authors: [plane.pk],
          ...(since !== undefined ? { since } : {}),
        };
        try {
          let out = await pageScope(url, filter, onPage, opts.pool);
          if (
            out.refused ||
            (out.answered && !streamAuthsSettled(url, [plane.pk]))
          ) {
            await whenAuthAnswered(url, [plane.pk]);
            out = await pageScope(url, filter, onPage, opts.pool);
          }
        } catch {
          // One relay's failure is a short read, never a verdict.
        }
      }),
    );
  }
  if (adopted) ring();
  const after = adopted
    ? owedWriterChannels(
        community,
        folded,
        self,
        await readWriterKeys(viewer.pubkey, community.idHex),
        departures,
      )
    : owed;
  return { adopted, owed: after.length > 0 };
}

/** Deliveries already opened and judged this session, by reader standing. */
const judgedWraps = new Set<string>();
const JUDGED_CAP = 4096;

/** Test seam: forget what this session judged. */
export function _resetWriterKeyMemoForTests(): void {
  judgedWraps.clear();
}

/**
 * The facts a verdict on one delivery rests on, for this reader. A change in
 * any of them (the live entry, its certifier, managing, permissions, a stop,
 * membership) judges the wrap again.
 */
function standingOf(a: WriterAdoptionAuthority, self: string): string {
  const active = a.ledger.active;
  const window = a.ledger.windows.find((w) => w.epoch === active?.epoch);
  return [
    active?.epoch,
    active?.writer,
    active?.locked,
    window?.certifier,
    a.rootEpoch,
    a.manages(self),
    a.permissions(self)?.toString() ?? "?",
    window?.stops.has(self),
    a.isMember(self),
    a.isBanned(self),
  ].join("|");
}

/**
 * Open one wrap from the plane and judge what it hands this reader. Every
 * failure is silent and final for this wrap: untrusted input never throws
 * past here.
 */
async function receiveDelivery(
  wrap: NostrEvent,
  plane: GroupKey,
  channelIdHex: string,
  ctx: {
    self: string;
    nip44: { decrypt(pubkey: string, ciphertext: string): Promise<string> };
    authority: WriterAdoptionAuthority;
  },
): Promise<AdoptedWriterKey | undefined> {
  try {
    const opened = openWrap(wrap, plane);
    const delivery = parseWriterDelivery(opened, channelIdHex);
    if (!delivery) return undefined;
    // Cheap checks before the pairwise decrypt (one signer round-trip).
    const active = ctx.authority.ledger.active;
    if (!active || delivery.epoch !== active.epoch) return undefined;
    if (!delivererCanServe(delivery, ctx.authority)) return undefined;
    const blob = blobFor(delivery, ctx.self);
    if (!blob) return undefined;
    // Once a session per delivery and reader standing, remembered BEFORE the
    // signer is asked: a blob that doesn't open, or a prompt the user turned
    // down (NIP-07, NIP-46, NIP-55), is not asked again every poll, and the
    // same wrap served by two relays at once is decrypted once. Keyed by the
    // rumor's recomputed id, never the wrap's: an access plane's wrap
    // signature isn't checked, so a carrier can claim a genuine wrap's id
    // around a junk seal. The rumor id hashes everything the verdict reads
    // and is bound to the deliverer by the verified seal.
    const memo = `${ctx.self}|${opened.rumorId}|${standingOf(ctx.authority, ctx.self)}`;
    if (judgedWraps.has(memo)) return undefined;
    if (judgedWraps.size >= JUDGED_CAP) judgedWraps.clear();
    judgedWraps.add(memo);
    const plaintext = await ctx.nip44.decrypt(delivery.deliverer, blob.wrapped);
    const secret = decodeDeliveredSecret(plaintext, delivery);
    if (!secret) return undefined;
    return judgeWriterDelivery(delivery, secret, ctx.authority);
  } catch {
    return undefined;
  }
}
