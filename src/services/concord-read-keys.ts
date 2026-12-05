/**
 * Read keys from the access plane: fetch, adopt and hold (CORD-03 §5).
 *
 * A member who becomes entitled to a Private Channel (a Grant, an overwrite,
 * a sync) is owed every key it lacks, and any holder may deliver it on the
 * Channel's access plane as a kind 3303 `["delivery", "access"]` scoped to
 * the Channel's own id. This reads that plane for every Private Channel the
 * fold says this reader may read and whose sealed edition names an epoch it
 * doesn't hold, judges each delivery addressed to it
 * (`judgeReadDelivery`), and keeps what stands beside the keys the rekey
 * walk adopts (`concordAdoptions`), so the Channel opens like any other.
 *
 * Read-only, like the rekey watch beside it: grimoire delivers nothing. A
 * POLL, run from the same hook, after the walk, so the epoch the walk
 * reached is the one judged against.
 *
 * KEY CUSTODY. A delivered key is held exactly like a rotated one: in this
 * account's IndexedDB, never published, never logged (failures log a fixed
 * string), written only while the Community is in the list, and wiped with
 * the account's Concord state on logout and when the Community leaves the
 * list (`pruneAdoptions`).
 */

import type { RelayPool } from "applesauce-relay";
import type { Filter, NostrEvent } from "nostr-tools";

import {
  blobFor,
  decodeDeliveredSecret,
  decodeHistoryBlob,
  historyEpochAdmissible,
  judgeHistoryDelivery,
  judgeReadDelivery,
  parseHistoryDelivery,
  parseReadDelivery,
  READ_DELIVERY_MAX_JUMP,
  readDelivererCanServe,
  readEpochAdmissible,
  readerEntitled,
  type AdoptedHistory,
  type AdoptedReadKey,
  type ReadAdoptionAuthority,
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
import { awayNow, type WriterDepartureSpan } from "@/lib/concord/writers";
import { applyAdoption, readAdoption } from "@/services/concord-adoptions";
import db, { type ConcordAdoptionRow } from "@/services/db";

// ── The reader's facts ──────────────────────────────────────────────────────

/** The sealed edition's epoch for a Private Channel, if the fold has one. */
function advertisedEpochOf(
  folded: FoldedControl,
  channelIdHex: string,
): number | undefined {
  const def = folded.channels.get(channelIdHex);
  const raw = (def?.metadata as { sealedEpoch?: unknown } | undefined)
    ?.sealedEpoch;
  if (typeof raw !== "string" || !/^(0|[1-9][0-9]*)$/.test(raw)) {
    return undefined;
  }
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

/**
 * {@link ReadAdoptionAuthority} for one Channel. `community` is the one the
 * walk left: its list entry with this account's adoptions layered on.
 */
export function readAuthority(
  community: Community,
  folded: FoldedControl,
  channelIdHex: string,
  self: string,
  departures: ReadonlyMap<string, readonly WriterDepartureSpan[]>,
  cuts: ConcordAdoptionRow["cuts"] = [],
  overrides: Partial<Pick<ReadAdoptionAuthority, "permissions">> = {},
): ReadAdoptionAuthority {
  const owner = folded.ownerHex;
  const id = channelIdHex.toLowerCase();
  const isBanned = (m: string) => folded.banned.has(m);
  const isMember = (m: string) =>
    m === owner || !awayNow(departures.get(m) ?? []);
  const def = folded.channels.get(id);
  const held = community.privateChannels.find((c) => bytesToHex(c.id) === id);
  const heldEpoch = held ? Number(held.epoch) : 0;
  const advertisedEpoch = advertisedEpochOf(folded, id);
  const cut = cuts.find((c) => c.idHex.toLowerCase() === id)?.epoch;
  const cutEpoch =
    cut !== undefined && /^(0|[1-9][0-9]*)$/.test(cut)
      ? Number(cut)
      : undefined;
  return {
    self,
    owner,
    permissions: (m) =>
      m === owner
        ? ~0n
        : channelPermissionsOf(folded, id, m, {
            creatorUnknown: "lower-bound",
          }),
    manages: (m) =>
      m === owner ||
      (!isBanned(m) &&
        isMember(m) &&
        isAuthorized(folded.roster, m, owner, Permissions.MANAGE_CHANNELS)),
    isBanned,
    isMember,
    privateChannel: !!def && def.isPrivate && !def.deleted,
    heldEpoch: Number.isSafeInteger(heldEpoch) ? heldEpoch : 0,
    reachedEpoch: Math.max(
      Number.isSafeInteger(heldEpoch) ? heldEpoch : 0,
      advertisedEpoch ?? 0,
    ),
    ...(advertisedEpoch !== undefined ? { advertisedEpoch } : {}),
    ...(cutEpoch !== undefined && Number.isSafeInteger(cutEpoch)
      ? { cutEpoch }
      : {}),
    ...overrides,
  };
}

/** One Channel's plane, and what this reader still looks for on it. */
export interface OwedPlane {
  channelIdHex: string;
  authority: ReadAdoptionAuthority;
  /** Its current key (the sealed edition's epoch isn't held). */
  wantKey: boolean;
  /**
   * Earlier epochs it reads by no key and holds fewer than
   * `MAX_HISTORY_CANDIDATES` read-only planes for (CORD-03 §5).
   */
  missingHistory: number[];
  /** Per such epoch, the deliverers whose plane it already keeps. */
  historyFrom: Map<number, Set<string>>;
}

/**
 * The Private Channels whose access plane this reader has a reason to read,
 * and what for. Roles v2 only: a legacy fold resolves no Channel
 * permissions and seals nothing. The reader must be entitled (VIEW_CHANNEL
 * with READ_MESSAGE_HISTORY) and the fold must define the Channel private
 * and live; then:
 * - the current key, when the sealed edition names an epoch above the held
 *   one (none held counts as 0) that this reader could adopt;
 * - read-only history, for a Channel it holds, of every earlier epoch (at
 *   most 1024 below the held one) it reads by neither key nor history.
 */
export function owedReadChannels(
  community: Community,
  folded: FoldedControl,
  self: string,
  departures: ReadonlyMap<string, readonly WriterDepartureSpan[]>,
  cuts: ConcordAdoptionRow["cuts"] = [],
  overrides: Partial<Pick<ReadAdoptionAuthority, "permissions">> = {},
): OwedPlane[] {
  if (!folded.rolesV2 && !overrides.permissions) return [];
  const out: OwedPlane[] = [];
  for (const def of folded.channels.values()) {
    const id = def.channelIdHex.toLowerCase();
    if (!def.isPrivate || def.deleted || !/^[0-9a-f]{64}$/.test(id)) continue;
    const a = readAuthority(
      community,
      folded,
      id,
      self,
      departures,
      cuts,
      overrides,
    );
    if (!a.privateChannel || !readerEntitled(a)) continue;
    const wantKey =
      a.advertisedEpoch !== undefined &&
      readEpochAdmissible(a.advertisedEpoch, a);
    const missingHistory: number[] = [];
    const historyFrom = new Map<number, Set<string>>();
    const held = community.privateChannels.find((c) => bytesToHex(c.id) === id);
    if (held && a.heldEpoch >= 2) {
      const keyed = new Set<number>([
        a.heldEpoch,
        ...(held.priors ?? []).map((p) => Number(p.epoch)),
      ]);
      // An epoch with one plane is still looked for: the first to answer
      // doesn't get to be the only one (reading 22).
      const planes = new Map<number, Set<string>>();
      for (const h of held.history ?? []) {
        const e = Number(h.epoch);
        const by = planes.get(e) ?? new Set<string>();
        by.add(h.deliverer ?? h.address);
        planes.set(e, by);
      }
      const floor = Math.max(1, a.heldEpoch - READ_DELIVERY_MAX_JUMP);
      for (let e = a.heldEpoch - 1; e >= floor; e--) {
        if (keyed.has(e)) continue;
        const by = planes.get(e);
        if ((by?.size ?? 0) >= MAX_HISTORY_CANDIDATES) continue;
        missingHistory.push(e);
        if (by) historyFrom.set(e, by);
      }
    }
    if (!wantKey && missingHistory.length === 0) continue;
    out.push({
      channelIdHex: id,
      authority: a,
      wantKey,
      missingHistory,
      historyFrom,
    });
  }
  return out;
}

/**
 * Whether the fold can't yet say what this reader may do at some live
 * Private Channel: its permissions there resolve to nothing.
 */
function readUnsettled(
  folded: FoldedControl,
  self: string,
  overrides: Partial<Pick<ReadAdoptionAuthority, "permissions">> = {},
): boolean {
  if (!folded.rolesV2 && !overrides.permissions) return false;
  if (self === folded.ownerHex) return false;
  for (const def of folded.channels.values()) {
    if (!def.isPrivate || def.deleted) continue;
    const id = def.channelIdHex.toLowerCase();
    const p = overrides.permissions
      ? overrides.permissions(self)
      : channelPermissionsOf(folded, id, self, {
          creatorUnknown: "lower-bound",
        });
    if (p === undefined) return true;
  }
  return false;
}

// ── Custody ─────────────────────────────────────────────────────────────────

/**
 * Keep an adopted read key beside the walk's adoptions. The key it steps
 * off (the list's or an earlier adoption's) is retained as a prior, retired
 * at this reader's own clock: the moment it learned the Channel moved on is
 * an upper bound on when it did. Never the delivery's `created_at`, which
 * its deliverer writes: a backdated delivery would hide every message the
 * held key reads. Written only while the Community is in the list, and only
 * forward. Answers whether anything changed.
 */
export async function storeReadKey(
  pubkey: string,
  community: Community,
  adopted: AdoptedReadKey,
): Promise<boolean> {
  const idHex = community.idHex;
  try {
    return await db.transaction(
      "rw",
      db.concordAdoptions,
      db.concordCommunities,
      async () => {
        // A pass that outlived a logout or a leave must not write a key back
        // after the wipe.
        if (!(await db.concordCommunities.get([pubkey, idHex]))) return false;
        const prior = await db.concordAdoptions.get([pubkey, idHex]);
        const channels = [...(prior?.channels ?? [])];
        const at = channels.findIndex(
          (c) => c.idHex.toLowerCase() === adopted.channelIdHex,
        );
        if (at >= 0 && BigInt(channels[at].epoch) >= BigInt(adopted.epoch)) {
          return false;
        }
        // The key held now, wherever it came from: the effective Community
        // already layers this row, so its current key is the one stepped off.
        const held = community.privateChannels.find(
          (c) => bytesToHex(c.id) === adopted.channelIdHex,
        );
        if (held && held.epoch >= BigInt(adopted.epoch)) return false;
        const steppedOff = held
          ? [
              {
                epoch: held.epoch.toString(),
                key: bytesToHex(held.key),
                retiredAt: Math.floor(Date.now() / 1000),
              },
            ]
          : [];
        const seen = new Set<string>();
        const priors = [
          ...steppedOff,
          ...(at >= 0 ? (channels[at].priors ?? []) : []),
        ].filter((p) => !seen.has(p.epoch) && !!seen.add(p.epoch));
        const entry = {
          idHex: adopted.channelIdHex,
          epoch: String(adopted.epoch),
          key: bytesToHex(adopted.key),
          priors,
        };
        if (at >= 0) channels[at] = entry;
        else channels.push(entry);
        await db.concordAdoptions.put({
          pubkey,
          idHex,
          roots: prior?.roots ?? [],
          channels,
          cuts: prior?.cuts ?? [],
          ...(prior?.history?.length ? { history: prior.history } : {}),
          ...(prior?.excludedAtEpoch
            ? { excludedAtEpoch: prior.excludedAtEpoch }
            : {}),
          updatedAt: Date.now(),
        });
        return true;
      },
    );
  } catch {
    return false;
  }
}

// ── The watch ───────────────────────────────────────────────────────────────

export interface ReadKeyViewer {
  pubkey: string;
  signer: {
    nip44?: { decrypt(pubkey: string, ciphertext: string): Promise<string> };
  };
}

/**
 * One pass over every owed Channel's access plane. Answers `adopted` when a
 * key or history was kept (the caller reloads the Community), `owed` while
 * some Channel still has something to look for.
 */
export async function watchReadDeliveries(
  listCommunity: Community,
  folded: FoldedControl,
  viewer: ReadKeyViewer,
  departures: ReadonlyMap<string, readonly WriterDepartureSpan[]>,
  opts: {
    pool?: RelayPool;
    overrides?: Partial<Pick<ReadAdoptionAuthority, "permissions">>;
  } = {},
): Promise<{ adopted: boolean; owed: boolean; unsettled?: true }> {
  const nip44 = viewer.signer.nip44;
  const self = viewer.pubkey.toLowerCase();
  if (!nip44 || listCommunity.relays.length === 0) {
    return { adopted: false, owed: false };
  }
  // The walk may have adopted this very round, before the caller reloaded.
  const row = await readAdoption(viewer.pubkey, listCommunity.idHex);
  const community = applyAdoption(listCommunity, row).community;
  const owed = owedReadChannels(
    community,
    folded,
    self,
    departures,
    row?.cuts,
    opts.overrides,
  );
  if (owed.length === 0) {
    // A fold that can't resolve this reader's permissions somewhere (one
    // rehydrated without its Roles v2 state, say) owes nothing yet, but may
    // in a moment: the caller looks again soon rather than at its slow poll.
    return readUnsettled(folded, self, opts.overrides)
      ? { adopted: false, owed: false, unsettled: true }
      : { adopted: false, owed: false };
  }

  let adopted = false;
  for (const target of owed) {
    const { channelIdHex } = target;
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
    // Several deliveries may answer at once: the newest admissible key wins;
    // per history epoch, the first that stands.
    let best: AdoptedReadKey | undefined;
    const history: AdoptedHistory[] = [];
    /** Per history epoch, the deliverers already kept from this pass. */
    const taken = new Map<number, Set<string>>();
    const ctx = {
      self,
      nip44,
      target,
      budget: { decrypts: MAX_DECRYPTS_PER_CHANNEL },
      taken,
    };
    registerStreamKeys([{ pk: plane.pk, sk: plane.sk }], community.relays);
    const onPage = async (page: NostrEvent[]) => {
      for (const wrap of page) {
        const kept = await receiveDelivery(wrap, plane, ctx);
        if (kept?.kind === "read" && (!best || kept.key.epoch > best.epoch)) {
          best = kept.key;
        }
        if (kept?.kind === "history") {
          const by = taken.get(kept.history.epoch) ?? new Set<string>();
          if (
            !by.has(kept.history.deliverer) &&
            by.size < MAX_HISTORY_CANDIDATES
          ) {
            by.add(kept.history.deliverer);
            taken.set(kept.history.epoch, by);
            history.push(kept.history);
          }
        }
      }
    };
    await Promise.all(
      community.relays.map(async (url) => {
        const filter: Filter = { kinds: [KIND_WRAP], authors: [plane.pk] };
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
    if (best && (await storeReadKey(viewer.pubkey, community, best))) {
      adopted = true;
    }
    if (
      history.length > 0 &&
      (await storeHistory(viewer.pubkey, community, history))
    ) {
      adopted = true;
    }
  }
  if (!adopted) return { adopted: false, owed: true };
  const after = await readAdoption(viewer.pubkey, listCommunity.idHex);
  const still = owedReadChannels(
    applyAdoption(listCommunity, after).community,
    folded,
    self,
    departures,
    after?.cuts,
    opts.overrides,
  );
  return { adopted, owed: still.length > 0 };
}

/**
 * Keep read-only history: per Channel and epoch, the address and
 * conversation key, never a secret. Only for a Channel still held at an
 * epoch above, an epoch read by nothing yet, the first one kept. Each is
 * retired no later than this reader's clock, nor than any later epoch it
 * holds (an earlier epoch retired first). Answers whether anything changed.
 */
export async function storeHistory(
  pubkey: string,
  community: Community,
  entries: AdoptedHistory[],
): Promise<boolean> {
  const idHex = community.idHex;
  try {
    return await db.transaction(
      "rw",
      db.concordAdoptions,
      db.concordCommunities,
      async () => {
        if (!(await db.concordCommunities.get([pubkey, idHex]))) return false;
        const prior = await db.concordAdoptions.get([pubkey, idHex]);
        const kept = [...(prior?.history ?? [])];
        const nowSecs = Math.floor(Date.now() / 1000);
        let changed = false;
        for (const h of entries) {
          const held = community.privateChannels.find(
            (c) => bytesToHex(c.id) === h.channelIdHex,
          );
          if (!held || BigInt(h.epoch) >= held.epoch) continue;
          // An epoch read by a key needs no history.
          const keyed = new Set<string>([
            String(held.epoch),
            ...(held.priors ?? []).map((p) => String(p.epoch)),
          ]);
          if (keyed.has(String(h.epoch))) continue;
          const here = kept.filter(
            (x) => x.idHex === h.channelIdHex && x.epoch === String(h.epoch),
          );
          if (
            here.length >= MAX_HISTORY_CANDIDATES ||
            here.some(
              (x) => x.address === h.address || x.deliverer === h.deliverer,
            )
          ) {
            continue;
          }
          const later = (held.priors ?? [])
            .filter((p) => p.epoch > BigInt(h.epoch))
            .map((p) => p.retiredAt)
            .filter((t): t is number => typeof t === "number");
          kept.push({
            idHex: h.channelIdHex,
            epoch: String(h.epoch),
            address: h.address,
            convKey: bytesToHex(h.convKey),
            deliverer: h.deliverer,
            retiredAt: Math.min(nowSecs, ...later),
          });
          changed = true;
        }
        if (!changed) return false;
        await db.concordAdoptions.put({
          pubkey,
          idHex,
          roots: prior?.roots ?? [],
          channels: prior?.channels ?? [],
          cuts: prior?.cuts ?? [],
          history: kept,
          ...(prior?.excludedAtEpoch
            ? { excludedAtEpoch: prior.excludedAtEpoch }
            : {}),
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
 * Signer round-trips one Channel's pass may spend. Anyone the fold lets hold
 * the Channel can place blobs at this reader's locator; each costs a
 * decrypt (a bunker prompt), so a pass stops asking after this many. What
 * it didn't open waits for the next pass.
 */
const MAX_DECRYPTS_PER_CHANNEL = 8;

/**
 * Read-only planes kept per history epoch, one per deliverer. A history
 * entry is its deliverer's word alone (nothing commits to an earlier
 * epoch's address), so the first to arrive doesn't get to be the only one:
 * an entitled member's junk, or a curated copy, sits beside an honest one
 * instead of shutting it out.
 */
const MAX_HISTORY_CANDIDATES = 4;

/** Wraps already opened and judged this session, by reader standing. */
const judgedWraps = new Set<string>();
const JUDGED_CAP = 4096;

/** Test seam: forget what this session judged. */
export function _resetReadKeyMemoForTests(): void {
  judgedWraps.clear();
}

/** The facts a verdict on one delivery rests on, for this reader. */
function standingOf(a: ReadAdoptionAuthority): string {
  return [
    a.heldEpoch,
    a.reachedEpoch,
    a.advertisedEpoch,
    a.cutEpoch,
    a.privateChannel,
    a.permissions(a.self)?.toString() ?? "?",
    a.isMember(a.self),
    a.isBanned(a.self),
  ].join("|");
}

type Received =
  | { kind: "read"; key: AdoptedReadKey }
  | { kind: "history"; history: AdoptedHistory };

/**
 * Open one wrap from the plane and judge what it hands this reader: its
 * current key, or an earlier epoch's read-only history. Every failure is
 * silent and final for this wrap.
 */
async function receiveDelivery(
  wrap: NostrEvent,
  plane: GroupKey,
  ctx: {
    self: string;
    nip44: { decrypt(pubkey: string, ciphertext: string): Promise<string> };
    target: OwedPlane;
    budget: { decrypts: number };
    taken: ReadonlyMap<number, ReadonlySet<string>>;
  },
): Promise<Received | undefined> {
  try {
    const { authority, channelIdHex } = ctx.target;
    const opened = openWrap(wrap, plane);
    const read = ctx.target.wantKey
      ? parseReadDelivery(opened, channelIdHex)
      : undefined;
    const past = read ? undefined : parseHistoryDelivery(opened, channelIdHex);
    const delivery = read ?? past;
    if (!delivery) return undefined;
    // Cheap checks before the pairwise decrypt (one signer round-trip): a
    // flood sealed by throwaway keys, at epochs this reader would never
    // take, or of history it already reads, costs the signer nothing.
    if (read && !readEpochAdmissible(read.epoch, authority)) return undefined;
    if (
      past &&
      (!historyEpochAdmissible(past.epoch, authority) ||
        !ctx.target.missingHistory.includes(past.epoch) ||
        ctx.target.historyFrom.get(past.epoch)?.has(past.deliverer) ||
        ctx.taken.get(past.epoch)?.has(past.deliverer) ||
        (ctx.taken.get(past.epoch)?.size ?? 0) >= MAX_HISTORY_CANDIDATES)
    ) {
      return undefined;
    }
    if (!readDelivererCanServe(delivery, authority)) return undefined;
    const blob = blobFor(delivery, ctx.self);
    if (!blob) return undefined;
    // Once a session per wrap and reader standing, remembered BEFORE the
    // signer is asked: a blob that doesn't open, or a prompt the user turned
    // down, is not asked again every poll, and the same wrap served by two
    // relays at once is decrypted once. Keyed by the rumor's recomputed id,
    // never the wrap's: an access plane's wrap signature isn't checked, so a
    // carrier can claim a genuine wrap's id around another seal. The rumor id
    // hashes everything the verdict reads and is bound to the deliverer by
    // the verified seal.
    const memo = `${ctx.self}|${opened.rumorId}|${standingOf(authority)}`;
    if (judgedWraps.has(memo)) return undefined;
    if (ctx.budget.decrypts <= 0) return undefined;
    ctx.budget.decrypts--;
    if (judgedWraps.size >= JUDGED_CAP) judgedWraps.clear();
    judgedWraps.add(memo);
    const plaintext = await ctx.nip44.decrypt(delivery.deliverer, blob.wrapped);
    if (read) {
      const key = decodeDeliveredSecret(plaintext, read);
      const adopted = key && judgeReadDelivery(read, key, authority);
      return adopted ? { kind: "read", key: adopted } : undefined;
    }
    const histPlane = decodeHistoryBlob(plaintext, past!);
    const kept = histPlane && judgeHistoryDelivery(past!, histPlane, authority);
    return kept ? { kind: "history", history: kept } : undefined;
  } catch {
    return undefined;
  }
}
