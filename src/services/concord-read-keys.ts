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
  judgeReadDelivery,
  parseReadDelivery,
  readDelivererCanServe,
  readEpochAdmissible,
  readerEntitled,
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

/**
 * The Private Channels whose current key this reader is owed: the fold
 * defines them private and live, their sealed edition names an epoch above
 * the one held (none held counts as 0), that epoch is one this reader could
 * adopt, and the reader is entitled. Roles v2 only: a legacy fold resolves
 * no Channel permissions and seals nothing.
 */
export function owedReadChannels(
  community: Community,
  folded: FoldedControl,
  self: string,
  departures: ReadonlyMap<string, readonly WriterDepartureSpan[]>,
  cuts: ConcordAdoptionRow["cuts"] = [],
  overrides: Partial<Pick<ReadAdoptionAuthority, "permissions">> = {},
): Array<{ channelIdHex: string; authority: ReadAdoptionAuthority }> {
  if (!folded.rolesV2 && !overrides.permissions) return [];
  const out: Array<{
    channelIdHex: string;
    authority: ReadAdoptionAuthority;
  }> = [];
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
    if (a.advertisedEpoch === undefined) continue;
    if (!readEpochAdmissible(a.advertisedEpoch, a)) continue;
    if (!readerEntitled(a)) continue;
    out.push({ channelIdHex: id, authority: a });
  }
  return out;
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
 * key was kept (the caller reloads the Community), `owed` while some
 * Channel's key is still missing.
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
): Promise<{ adopted: boolean; owed: boolean }> {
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
  if (owed.length === 0) return { adopted: false, owed: false };

  let adopted = false;
  for (const { channelIdHex, authority } of owed) {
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
    // Several deliveries may answer at once; the newest admissible wins.
    let best: AdoptedReadKey | undefined;
    const budget = { decrypts: MAX_DECRYPTS_PER_CHANNEL };
    registerStreamKeys([{ pk: plane.pk, sk: plane.sk }], community.relays);
    const onPage = async (page: NostrEvent[]) => {
      for (const wrap of page) {
        const kept = await receiveReadDelivery(wrap, plane, channelIdHex, {
          self,
          nip44,
          authority,
          budget,
        });
        if (kept && (!best || kept.epoch > best.epoch)) best = kept;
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
 * Signer round-trips one Channel's pass may spend. Anyone the fold lets hold
 * the Channel can place blobs at this reader's locator; each costs a
 * decrypt (a bunker prompt), so a pass stops asking after this many. What
 * it didn't open waits for the next pass.
 */
const MAX_DECRYPTS_PER_CHANNEL = 8;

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

/**
 * Open one wrap from the plane and judge what it hands this reader. Every
 * failure is silent and final for this wrap.
 */
async function receiveReadDelivery(
  wrap: NostrEvent,
  plane: GroupKey,
  channelIdHex: string,
  ctx: {
    self: string;
    nip44: { decrypt(pubkey: string, ciphertext: string): Promise<string> };
    authority: ReadAdoptionAuthority;
    budget: { decrypts: number };
  },
): Promise<AdoptedReadKey | undefined> {
  try {
    const opened = openWrap(wrap, plane);
    const delivery = parseReadDelivery(opened, channelIdHex);
    if (!delivery) return undefined;
    // Cheap checks before the pairwise decrypt (one signer round-trip): a
    // flood sealed by throwaway keys, or at epochs this reader would never
    // take, costs the signer nothing.
    if (!readEpochAdmissible(delivery.epoch, ctx.authority)) return undefined;
    if (!readDelivererCanServe(delivery, ctx.authority)) return undefined;
    const blob = blobFor(delivery, ctx.self);
    if (!blob) return undefined;
    // Once a session per wrap and reader standing, remembered BEFORE the
    // signer is asked: a blob that doesn't open, or a prompt the user turned
    // down, is not asked again every poll, and the same wrap served by two
    // relays at once is decrypted once.
    const memo = `${ctx.self}|${wrap.id}|${standingOf(ctx.authority)}`;
    if (judgedWraps.has(memo)) return undefined;
    if (ctx.budget.decrypts <= 0) return undefined;
    ctx.budget.decrypts--;
    if (judgedWraps.size >= JUDGED_CAP) judgedWraps.clear();
    judgedWraps.add(memo);
    const plaintext = await ctx.nip44.decrypt(delivery.deliverer, blob.wrapped);
    const key = decodeDeliveredSecret(plaintext, delivery);
    if (!key) return undefined;
    return judgeReadDelivery(delivery, key, ctx.authority);
  } catch {
    return undefined;
  }
}
