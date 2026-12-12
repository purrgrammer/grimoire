/**
 * The rekey watch — CORD-06 §2, read and adopt only.
 *
 * Ported from armada `bc19d1f` (`src/concord/hooks/useRekey.ts`,
 * `useRekeyWatch` + `useChannelRekeyWatch`), with every mint, publish and
 * invite-refresh dropped: grimoire never rotates and never writes the Community
 * List. Adoption lands in `concord-adoptions.ts` instead.
 *
 * A POLL, not a wire subscription. Rotations are rare, admin-initiated, and
 * their addresses are per-epoch — a standing REQ would have to be rebuilt on
 * every adoption anyway, and armada polls, so this polls.
 *
 * Two halves, and their asymmetry is armada's, not an oversight:
 *
 *   BASE     watches `rootEpoch + 1` only. Authority is BAN (a Refounding).
 *   CHANNELS watch `epoch + 1 … epoch + 8` under EVERY held root. Authority is
 *            MANAGE_CHANNELS or BAN. The window exists because a member who
 *            MISSES a channel rotation is stranded otherwise: the channel moves
 *            on, the address they poll is never published again, and they hold
 *            a key that decrypts nothing while the room still sits in their
 *            sidebar. The base half has no such hole — a missed Refounding is
 *            recovered by a refreshed invite, not by the wire.
 *
 * A Refounding seals its channel rotations under the PRIOR root (CORD-06 §3),
 * so a member who adopted the base rotation first would derive the wrong
 * address from their fresh root alone. Hence every held root.
 */

import type { Filter, NostrEvent } from "nostr-tools";
import type { RelayPool } from "applesauce-relay";
import { rollForwardChannel } from "@applesauce/concord/helpers";
import type { ChannelKey } from "@applesauce/concord";

import {
  baseRekeyGroupKey,
  bytesToHex,
  channelRekeyGroupKey,
  epochKeyCommitment,
  hexToBytes,
  type GroupKey,
} from "@/lib/concord/derive";
import type { FoldedControl } from "@/lib/concord/control";
import { citationSatisfied } from "@/lib/concord/control";
import { KIND_WRAP } from "@/lib/concord/kinds";
import {
  base64ToBytes,
  carriesBlobs,
  CHANNEL_REKEY_LOOKAHEAD,
  checkContinuity,
  decodeWrappedBaseKey,
  decodeWrappedKey,
  findBlob,
  findBlobs,
  groupRotations,
  isStrictlyLowerKey,
  lowerKeyWins,
  myLocator,
  parseRekey,
  retirementSecond,
  ROOT_SCOPE_HEX,
  rotationExcludesMe,
  rotationPublishedAtMs,
  type ParsedRekey,
  type RekeyRotationSet,
} from "@/lib/concord/rekey";
import {
  hasPermission,
  outranksMember,
  Permissions,
} from "@/lib/concord/roles";
import { openWrap, type OpenedWireEvent } from "@/lib/concord/stream";
import { streamAuthsSettled } from "@/lib/concord/stream-auth";
import type { Community } from "@/lib/concord/types";
import { readAdoption, writeAdoption } from "@/services/concord-adoptions";
import { dissolvedAt } from "@/services/concord-dissolution";
import { queryRekeyRounds, writeOpened } from "@/services/concord-rumor-store";
import db, { type ConcordAdoptionRow } from "@/services/db";
import { pageScope, whenAuthAnswered } from "@/lib/concord/plane-sync";

/** Per-request page size. Rotations are rare and small. */
let pageLimit = 200;

/** Test seam: shrink the page so the pager is exercisable with a few chunks. */
export function _configureRekeyPagingForTests(limit: number): void {
  pageLimit = limit;
}
const CURSOR_PREFIX = "rekey-cursor:";

/** What a signer must offer to open a blob — one ECDH, bunker-friendly. */
export interface PairwiseDecryptor {
  nip44?: { decrypt(pubkey: string, ciphertext: string): Promise<string> };
}

export interface RekeyWatchResult {
  /** A rotation handed us a new root or channel key; the caller should reload. */
  adopted: boolean;
  /**
   * A complete rotation published after we joined carried no blob for us: we
   * were kicked or banned. Being excluded is NOT leaving — the membership stays
   * on the list, marked read-only at that epoch.
   */
  excluded: boolean;
  /**
   * STRANDED: a complete, continuity-valid rotation that PREDATES our join and
   * carries no blob for us, advancing past the epoch we hold.
   *
   * Neither an adoption nor an exclusion — it is community history we were
   * never part of, which a stale public invite dropped us onto. The distinction
   * matters because there is no forward path on the wire: the rekey for the
   * epoch we hold was minted before our pubkey existed, so it cannot ever carry
   * our blob. Only a REFRESHED invite link or a Direct Invite heals it, and
   * both are things someone else has to do.
   *
   * Reported so the reader is told their link is out of date, rather than left
   * staring at a community whose current epoch they silently cannot read.
   */
  stranded: boolean;
  /**
   * LEFT OUT: the epoch of a base rotation, newer than the root we hold, that
   * this client can't or won't adopt, when it adopted none this round.
   *
   * Positive evidence only, so a slow load never sets it: the fold accounts
   * for every entity it knows of, the rotation is honored (authorized, cited,
   * extending the root we hold) and COMPLETE, and either
   *
   *   - it is refused under the omission rule (CORD-06 §2: a non-owner base
   *     rotation with no blob for the owner, or for a Grant holder its
   *     Rotator can't act on, "is neither adopted nor read as a removal by
   *     anyone"), while clients that don't apply the rule move on; or
   *   - it carries no blob for us and was published after we joined; or
   *   - the blob at our locator won't open ("never a removal", §2, and not a
   *     key either).
   *
   * A rotation that predates our join is `stranded`, not this. Reported on
   * every round it holds, recorded nowhere: it is what the reader is told,
   * never a verdict anything else acts on.
   */
  leftOut?: bigint;
}

// ── Cursors ─────────────────────────────────────────────────────────────────
//
// PER RELAY, and that is the whole point (armada's issue-#19 family): a fast
// relay must never advance a shared cursor past a chunk a lagging relay still
// owes us. A permanently-skipped chunk leaves its rotation `!complete` forever,
// so the member never adopts and every message under the new epoch stays
// undecryptable — a silent, absorbing failure.

function cursorKey(scope: string, relayUrl: string): string {
  return `${CURSOR_PREFIX}${scope}|${relayUrl}`;
}

async function readCursor(
  scope: string,
  relayUrl: string,
): Promise<number | undefined> {
  try {
    const row = await db.concordKv.get(cursorKey(scope, relayUrl));
    const value = row?.value;
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/** Advance a relay's cursor, clamped to the local clock and monotone. */
async function advanceCursor(
  scope: string,
  relayUrl: string,
  createdAt: number,
): Promise<void> {
  const next = Math.min(createdAt, Math.floor(Date.now() / 1000));
  const prev = (await readCursor(scope, relayUrl)) ?? 0;
  if (next <= prev) return;
  try {
    await db.concordKv.put({ key: cursorKey(scope, relayUrl), value: next });
  } catch {
    // Best effort: a lost cursor costs one re-read, never a missed chunk.
  }
}

/**
 * Drop the cursors of every channel-watch scope this community is no longer
 * watching.
 *
 * The channel scope key names the exact (channel, epoch) set being watched, so
 * every adoption mints a new one and abandons the last — correctly, since the
 * new window must be re-read from the beginning. Nothing collected the old
 * rows, so `concordKv` grew one per rotation per relay forever.
 */
async function pruneChannelCursors(idHex: string, keep: string): Promise<void> {
  try {
    const prefix = `${CURSOR_PREFIX}chan:${idHex}:`;
    const stale = await db.concordKv
      .where("key")
      .startsWith(prefix)
      .primaryKeys();
    const doomed = stale.filter((key) => !String(key).startsWith(keep));
    if (doomed.length > 0) await db.concordKv.bulkDelete(doomed);
  } catch {
    // Housekeeping only — a failure costs a few stale rows, never a read.
  }
}

/** (scope, relay) pairs whose sibling re-read ran in full this session. */
const rereadThisSession = new Set<string>();

/** Test seam: forget every rekey cursor. */
export async function _resetRekeyCursorsForTests(): Promise<void> {
  rereadThisSession.clear();
  await db.concordKv.where("key").startsWith(CURSOR_PREFIX).delete();
}

// ── Fetch ───────────────────────────────────────────────────────────────────

/** A rekey address and the epoch it was derived for (CORD-06 §2). */
interface RekeyAddress {
  key: GroupKey;
  newEpoch: bigint;
}

/**
 * Fetch one rotation address set across every relay, decrypt what opens, and
 * store it.
 *
 * A rumor is kept only if its `newepoch` is the epoch its address was derived
 * for — "a reader drops any other" (CORD-06 §2). The store is read back by
 * (scope, newepoch) TAG, not by address, so without this a rumor published at
 * one epoch's address and claiming another would be read as a rotation at the
 * epoch it claims. Dropping it here is terminal (it is refused identically on
 * every serve), so the cursor may advance over it.
 *
 * The cursor advances only once the rumors are DURABLY STORED, and only if the
 * walk was not truncated. Armada advances it and fire-and-forgets the write;
 * here that is the one thing that cannot be forgiven, because it is exactly the
 * never-adopts failure the per-relay cursor exists to prevent — a chunk dropped
 * behind an advanced `since` is never served again, and its rotation stays
 * incomplete for good.
 *
 * PAGED, unlike armada. A single ask reads the newest page and no deeper, so a
 * rotation with more chunks than a page would advance the cursor over chunks it
 * never fetched — the same permanent loss, arrived at from the other side. One
 * epoch's rekey address carries one rotation, so the depth is unreachable in
 * practice; it is paged anyway because the failure would be silent.
 */
async function fetchRounds(
  community: Community,
  scope: string,
  addresses: Map<string, RekeyAddress>,
  pool?: RelayPool,
  opts: { rereadOncePerSession?: boolean } = {},
): Promise<void> {
  const authors = [...addresses.keys()];
  if (authors.length === 0) return;

  await Promise.all(
    community.relays.map(async (url) => {
      // The sibling re-read asks each relay for the whole address once per
      // session: a sibling can reach a relay late with a `created_at` below
      // the cursor its own epoch's adoption left there (a Refounder that
      // resumes re-publishes the same events, CORD-06 §3).
      const reread =
        opts.rereadOncePerSession === true &&
        !rereadThisSession.has(cursorKey(scope, url));
      const since = reread ? undefined : await readCursor(scope, url);
      const filter: Filter = {
        kinds: [KIND_WRAP],
        authors,
        limit: pageLimit,
        ...(since ? { since } : {}),
      };
      /** Newest wrap stored across every page, and whether all of them stored. */
      let newest = 0;
      let stored = true;
      let served = 0;

      const onPage = async (page: NostrEvent[]) => {
        served += page.length;
        const opened: OpenedWireEvent[] = [];
        for (const wrap of page) {
          const address = addresses.get(wrap.pubkey);
          if (!address) continue;
          try {
            const event = openWrap(wrap, address.key);
            // `parseRekey` also refuses a malformed chunk outright — a
            // `newepoch` that is not `prevepoch + 1`, a bad `sever` mark — so
            // none of those reach the store either.
            if (parseRekey(event).newEpoch !== address.newEpoch) continue;
            opened.push(event);
          } catch {
            // not this address / malformed
          }
        }
        if (opened.length > 0) {
          const written = await writeOpened(community.idHex, opened, "rekey", {
            refounded: community.rootEpoch > 0n,
          });
          if (!written.ok) stored = false;
        }
        newest = Math.max(newest, ...page.map((e) => e.created_at));
      };

      const walk = () => pageScope(url, filter, onPage, pool);

      let out = await walk();
      // The same two routine races the plane sweeps handle: a refused read
      // whose challenge has since been answered, and an empty walk that raced
      // NIP-42 and reads back clean.
      if (
        out.refused ||
        (out.answered && served === 0 && !streamAuthsSettled(url, authors))
      ) {
        await whenAuthAnswered(url, authors);
        // The retry re-walks from the top. Re-storing what the first attempt
        // already stored is free — the rumor store is keyed by rumor id.
        stored = true;
        out = await walk();
      }
      if (out.answered && reread) rereadThisSession.add(cursorKey(scope, url));
      if (!out.answered || served === 0) return;
      // Cursor stays put on either failure — see the docstring. A truncated
      // walk left rotation chunks below the newest page unread, and a `since`
      // past them would never ask for them again.
      if (!stored || out.truncated) return;
      await advanceCursor(scope, url, newest);
    }),
  );
}

/** Parse the stored rounds for a set of targets. */
async function storedRotations(
  communityId: string,
  targets: Array<{ scopeIdHex: string; newEpoch: bigint }>,
): Promise<RekeyRotationSet[]> {
  const parsed: ParsedRekey[] = [];
  for (const opened of await queryRekeyRounds(communityId, targets)) {
    try {
      parsed.push(parseRekey(opened));
    } catch {
      // not a rekey / malformed
    }
  }
  return groupRotations(parsed);
}

// ── The base watch ──────────────────────────────────────────────────────────

/**
 * Is every chunk's citation satisfied? A rotation "cites the Grant it acts
 * under like any authority action" (CORD-06 §3) on each event, and one
 * "without a `vac`, or citing a Grant not yet synced, waits" (§2). One chunk
 * that waits holds the whole rotation: its blobs can't be told from the rest
 * once unioned, and a removal needs every chunk.
 */
function cited(
  set: RekeyRotationSet,
  folded: FoldedControl,
  communityId: Uint8Array,
): boolean {
  return set.authorities.every((authority) =>
    citationSatisfied(folded, communityId, set.rotator, authority),
  );
}

/**
 * Open every blob at our locator and keep the lowest key that decodes. One
 * blob is the rule; two is a rotation re-sent or extended (CORD-06 §2 unions
 * them), and taking the lowest lands every client on the same key.
 */
async function openMine<T>(
  blobs: ReadonlyArray<{ wrapped: string }>,
  open: (wrapped: string) => Promise<T>,
  keyOf: (opened: T) => Uint8Array,
): Promise<T | undefined> {
  let best: T | undefined;
  for (const blob of blobs) {
    try {
      const opened = await open(blob.wrapped);
      if (!best || lowerKeyWins(keyOf(best), keyOf(opened)) === keyOf(opened)) {
        best = opened;
      }
    } catch {
      // "A blob at your locator that won't open is never a removal", and a
      // width this client doesn't understand carries no removal verdict
      // (CORD-06 §1, §2). Not a key either.
    }
  }
  return best;
}

/**
 * Does a NON-OWNER base rotation omit a blob for someone its Rotator has no
 * authority to remove? "A non-owner base rotation with no blob for the owner,
 * or for a Grant holder its Rotator can't act on with `BAN`, is neither adopted
 * nor read as a removal by anyone" (CORD-06 §2), and "the Rotator must
 * strictly outrank every removed target" (§3). Honoring one would let any BAN
 * holder cut the owner, a peer or a superior out of the Community through
 * every other member's client: authority the Roster never gave them.
 *
 * EVERY Grant holder the Rotator does not strictly outrank, whatever bits
 * they hold: the rule is about rank, not about `BAN`. Skipped for the Rotator
 * itself (omitting its own blob locks out nobody else) and for the banned ("a
 * Grant to a banned member is settled as absent outright", CORD-04 §1).
 *
 * GUARD: the library applies this to Roles v2 Communities only; the spec
 * does not scope it, so it is judged here on grimoire's Roster for both.
 *
 * On an incomplete set a required blob may sit in a chunk not held yet, so
 * this reads true and the rotation waits.
 */
function omitsAnUntouchable(
  set: RekeyRotationSet,
  folded: FoldedControl,
): boolean {
  const required = new Set<string>([folded.ownerHex]);
  for (const grant of folded.roster.grants) {
    const member = grant.member;
    if (member === set.rotator || folded.banned.has(member)) continue;
    if (outranksMember(folded.roster, set.rotator, folded.ownerHex, member)) {
      continue;
    }
    required.add(member);
  }
  for (const member of required) {
    const locator = myLocator(
      set.rotator,
      member,
      set.scopeIdHex,
      set.newEpoch,
    );
    if (!findBlob(set, locator)) return true;
  }
  return false;
}

/** A root a base rotation hands this reader, with what rides its blob. */
interface OfferedRoot {
  key: Uint8Array;
  rotator: string;
  publishedAtMs: number;
  controlPk?: string;
  controlRoot?: Uint8Array;
}

/**
 * The base rotations a reader may honor at one continuity point: `prevEpoch`
 * and the root held there.
 *
 * Authorized rotators only: a removed member still holding the prior root can
 * CONSTRUCT a perfect rotation, so authority is the roster, never key
 * possession (CORD-06 §Authority). A banned rotator is dropped outright —
 * every event from a banned npub is, authority actions included (CORD-04 §4).
 */
function honoredBaseRotations(
  sets: RekeyRotationSet[],
  folded: FoldedControl,
  communityId: Uint8Array,
  prevEpoch: bigint,
  prevRoot: Uint8Array,
): RekeyRotationSet[] {
  return sets.filter(
    (set) =>
      set.scopeIdHex === ROOT_SCOPE_HEX &&
      set.consistent &&
      !folded.banned.has(set.rotator) &&
      (set.rotator === folded.ownerHex ||
        hasPermission(folded.roster, set.rotator, Permissions.BAN)) &&
      // CORD-04 §5: a rotation cites the Grant it acts under, so a lagging
      // client never honors a just-demoted admin's Refounding — the whole
      // community's keys turn on this one.
      cited(set, folded, communityId) &&
      checkContinuity(set, prevEpoch, prevRoot).ok,
  );
}

/** Open the root a base rotation carries at our locator, if it carries one. */
async function openOfferedRoot(
  set: RekeyRotationSet,
  mine: ReadonlyArray<{ wrapped: string }>,
  communityId: Uint8Array,
  nip44: NonNullable<PairwiseDecryptor["nip44"]>,
): Promise<OfferedRoot | undefined> {
  const wrapped = await openMine(
    mine,
    async (blob) =>
      decodeWrappedBaseKey(
        base64ToBytes(await nip44.decrypt(set.rotator, blob)),
        communityId,
        set.newEpoch,
      ),
    (opened) => opened.newRoot,
  );
  if (!wrapped) return undefined;
  return {
    key: wrapped.newRoot,
    rotator: set.rotator,
    publishedAtMs: rotationPublishedAtMs(set),
    ...(wrapped.controlPk ? { controlPk: wrapped.controlPk } : {}),
    ...(wrapped.controlRoot ? { controlRoot: wrapped.controlRoot } : {}),
  };
}

/** An offered root as the adoption row keeps it. */
function rootEntry(
  epoch: bigint,
  offered: OfferedRoot,
  retiredAt: number | undefined,
): ConcordAdoptionRow["roots"][number] {
  return {
    epoch: epoch.toString(),
    key: bytesToHex(offered.key),
    ...(offered.controlPk ? { controlPk: offered.controlPk } : {}),
    ...(offered.controlRoot
      ? { controlRoot: bytesToHex(offered.controlRoot) }
      : {}),
    refounder: offered.rotator,
    // The root this rotation steps off is retired at the rotation's own
    // publish time — the hard cutoff past which nothing sealed under it is
    // read again.
    ...(retiredAt !== undefined ? { retiredAt } : {}),
  };
}

/**
 * Re-read the epoch we HOLD for a sibling rotation that reached us after the
 * epoch was adopted, and converge onto it if the spec prefers it.
 *
 * "Two rotations racing to the same epoch converge deterministically: among
 * authorized candidates at the same continuity point, the lexicographically
 * lowest new base key wins … The same-epoch heal is down-only — a held epoch
 * re-converges solely to a strictly lower sibling, so a flaky fetch that
 * returns only the higher sibling can never re-fork a settled epoch" (CORD-06
 * §3). The forward watch looks at `rootEpoch + 1` only, so before this a
 * member who adopted the higher sibling first stayed on it for good while
 * members who saw both took the lower: one epoch, two keys.
 *
 * A sibling is judged exactly as a first adoption is: the same authority,
 * citation, continuity (off the root held at `rootEpoch − 1`, the point both
 * siblings extend), omission rule and blob binding. Nothing is waived for
 * arriving late. What it adds is the down-only test against the held root.
 *
 *   - AUTHORITY IS THE FOLD HELD NOW, not the one held when the epoch was
 *     adopted: a Rotator banned or demoted since is refused. A removed admin
 *     still holds the prior root and can mint an arbitrarily low key at any
 *     time; honoring it on the roster it was removed from would hand the
 *     Community to it.
 *   - A sibling that carries NO blob for us changes nothing: neither a
 *     removal nor a convergence. The forward watch draws the same line when
 *     both siblings are in view (a rotation carrying our blob is adopted).
 *   - A member holding no root at `rootEpoch − 1` (joined at this epoch) can
 *     neither derive the address nor check continuity, and stays put.
 *
 * "A client converging onto a sibling adopts all the sibling's rotation
 * carries, as if it had adopted it first: its control pair … and its Rotator
 * as the epoch's snapshot authority. A client MAY keep the losing fork's key
 * to read what was sent into it": the row keeps both, winner first, and
 * `applyAdoption` holds the loser as a read-only root. The read cutoff on the
 * root both stepped off STAYS where the first adoption put it: the sibling's
 * time is its Rotator's claim, and arriving late must neither reopen a window
 * on a retired root nor hide history already read.
 *
 * @returns `"healed"` when a lower sibling was recorded, `"pending"` when one
 * is recorded but the `community` handed in predates it (the reload has not
 * landed), `"settled"` otherwise.
 */
async function healHeldEpoch(
  community: Community,
  folded: FoldedControl,
  viewer: { pubkey: string },
  nip44: NonNullable<PairwiseDecryptor["nip44"]>,
  pool?: RelayPool,
): Promise<"healed" | "pending" | "settled"> {
  const epoch = community.rootEpoch;
  if (epoch < 1n) return "settled";
  // The first entry at an epoch is the one that epoch converged on.
  const prior = community.heldRoots.find((r) => r.epoch === epoch - 1n);
  if (!prior) return "settled";

  const address = baseRekeyGroupKey(prior.key, community.id, epoch);
  // The scope the forward watch used for this epoch, so its cursor carries on.
  await fetchRounds(
    community,
    `base:${community.idHex}:${epoch}`,
    new Map([[address.pk, { key: address, newEpoch: epoch }]]),
    pool,
    { rereadOncePerSession: true },
  );
  const sets = await storedRotations(community.idHex, [
    { scopeIdHex: ROOT_SCOPE_HEX, newEpoch: epoch },
  ]);

  let lowest: OfferedRoot | undefined;
  for (const set of honoredBaseRotations(
    sets,
    folded,
    community.id,
    epoch - 1n,
    prior.key,
  )) {
    if (!carriesBlobs(set)) continue;
    if (set.rotator !== folded.ownerHex && omitsAnUntouchable(set, folded)) {
      continue;
    }
    const mine = findBlobs(
      set,
      myLocator(set.rotator, viewer.pubkey, set.scopeIdHex, set.newEpoch),
    );
    if (mine.length === 0) continue;
    const offered = await openOfferedRoot(set, mine, community.id, nip44);
    if (!offered) continue;
    // Down-only: strictly below the held root, and the lowest of those.
    if (!isStrictlyLowerKey(community.root, offered.key)) continue;
    if (!lowest || isStrictlyLowerKey(lowest.key, offered.key)) {
      lowest = offered;
    }
  }
  if (!lowest) return "settled";

  const row = await readAdoption(viewer.pubkey, community.idHex);
  const lowestHex = bytesToHex(lowest.key);
  const roots = row?.roots ?? [];
  // Already recorded, and this `community` predates it: nothing changed, and
  // nothing may be adopted off the root it still shows.
  const first = roots.find((r) => BigInt(r.epoch) === epoch);
  if (first?.key === lowestHex) return "pending";

  const ok = await writeAdoption(viewer.pubkey, community.idHex, {
    roots: [
      rootEntry(
        epoch,
        lowest,
        prior.retiredAt ?? retirementSecond(lowest.publishedAtMs),
      ),
      ...roots.filter(
        (r) => !(BigInt(r.epoch) === epoch && r.key === lowestHex),
      ),
    ],
  });
  return ok ? "healed" : "settled";
}

/**
 * Watch the NEXT epoch's base-rekey address and react:
 *
 *   - an authorized, cited, continuity-checked rotation carrying OUR blob →
 *     adopt the new root, retaining the prior for history, and record the
 *     rotator as the new epoch's snapshot authority. "If any chunk contains
 *     your locator and its blob opens … no other chunk is needed" (CORD-06
 *     §2): the set need not be complete, but a non-owner's must already show a
 *     blob for everyone it may not leave out;
 *   - a COMPLETE rotation with NO blob for us across ALL chunks, published
 *     at/after we joined, by a rotator who strictly outranks us → we have been
 *     excluded. A missing chunk is never an exclusion, and neither is a
 *     rotation that predates our join: that is community history a stale invite
 *     dropped us onto.
 *
 * Before any of that, the epoch already held is re-read for a lower sibling
 * (`healHeldEpoch`): a held epoch settles before the next one is looked at,
 * since a rotation minted off the losing sibling extends a root the
 * Community did not converge on.
 */
export async function watchBaseRekey(
  community: Community,
  folded: FoldedControl,
  viewer: { pubkey: string; signer: PairwiseDecryptor },
  joinedAtMs: number,
  opts: { pool?: RelayPool } = {},
): Promise<RekeyWatchResult> {
  const nip44 = viewer.signer.nip44;
  if (!nip44) return { adopted: false, excluded: false, stranded: false };
  // Death wins every race (CORD-02 §9): a Refounding never crosses the owner's
  // tombstone, so no epoch advance past it is honored.
  if ((await dissolvedAt(community.idHex)) !== undefined) {
    return { adopted: false, excluded: false, stranded: false };
  }

  const healed = await healHeldEpoch(
    community,
    folded,
    viewer,
    nip44,
    opts.pool,
  );
  if (healed !== "settled") {
    // A recorded sibling this `community` predates is not re-announced, and
    // the next epoch is not read off the root it supersedes.
    return { adopted: healed === "healed", excluded: false, stranded: false };
  }

  const nextEpoch = community.rootEpoch + 1n;
  const address = baseRekeyGroupKey(community.root, community.id, nextEpoch);
  const scope = `base:${community.idHex}:${nextEpoch}`;
  await fetchRounds(
    community,
    scope,
    new Map([[address.pk, { key: address, newEpoch: nextEpoch }]]),
    opts.pool,
  );

  const sets = await storedRotations(community.idHex, [
    { scopeIdHex: ROOT_SCOPE_HEX, newEpoch: nextEpoch },
  ]);

  const rotations = honoredBaseRotations(
    sets,
    folded,
    community.id,
    community.rootEpoch,
    community.root,
  );
  if (rotations.length === 0)
    return { adopted: false, excluded: false, stranded: false };

  let adopted: OfferedRoot | undefined;
  let sawExcludingRotation = false;
  // A complete rotation PAST our epoch that predates our join and holds no blob
  // for us: a stale invite dropped us onto a superseded epoch.
  let sawStrandingRotation = false;
  // A complete rotation past our epoch that we can't or won't adopt.
  let leftOut: bigint | undefined;

  for (const set of rotations) {
    // "A rotation carrying no blob removes nobody" (CORD-06 §2) — and it hands
    // nobody a key either, so there is nothing here to judge.
    if (!carriesBlobs(set)) continue;
    // CORD-06 §2: a non-owner base rotation that leaves out the owner, or a
    // Grant holder its Rotator can't act on, is neither adopted nor a removal.
    if (set.rotator !== folded.ownerHex && omitsAnUntouchable(set, folded)) {
      // Say so: this member stays on the old epoch while clients that don't
      // apply the rule move on. No key material in the line.
      if (set.complete) {
        console.debug(
          "[concord] base rotation not honored: it leaves out the owner or a Grant holder its Rotator does not outrank",
        );
        leftOut = set.newEpoch;
      }
      continue;
    }
    const mine = findBlobs(
      set,
      myLocator(set.rotator, viewer.pubkey, set.scopeIdHex, set.newEpoch),
    );
    if (mine.length === 0) {
      // "Only once you hold all `n` chunks and none contains your locator
      // have you been removed … A missing chunk is never a removal."
      if (!set.complete) continue;
      // A rotation is our removal only if it could have carried our blob AND
      // its rotator strictly outranks us (CORD-06 §3). The owner and Grant
      // holders were judged above; a roleless member left out can't be told
      // from someone who never joined, so our own removal is the one left.
      const afterJoin = rotationExcludesMe(
        rotationPublishedAtMs(set),
        joinedAtMs,
      );
      // Whoever the Rotator is to us, the epoch moved and we hold no key to
      // it. One that predates our join is the strand below instead.
      if (afterJoin) leftOut = set.newEpoch;
      if (
        afterJoin &&
        outranksMember(
          folded.roster,
          set.rotator,
          folded.ownerHex,
          viewer.pubkey,
        )
      ) {
        sawExcludingRotation = true;
      }
      // Tested on the JOIN TIME alone: a rotation from someone who does not
      // outrank us is not our removal AND not our strand. It is simply not
      // about us, and both flags must stay off, or every peer-rank rotation
      // would tell the user their invite link is stale.
      else if (!afterJoin && set.newEpoch > community.rootEpoch) {
        sawStrandingRotation = true;
      }
      continue;
    }
    const offered = await openOfferedRoot(set, mine, community.id, nip44);
    // A blob at our locator that won't open hands us nothing. Complete sets
    // only: an extension chunk may still carry one that does.
    if (!offered && set.complete) leftOut = set.newEpoch;
    // Racing rotations converge on the lexicographically lowest new BASE key;
    // the control pair rides the winner's blobs, never compared (CORD-06 §3).
    if (
      offered &&
      (!adopted || lowerKeyWins(adopted.key, offered.key) === offered.key)
    ) {
      adopted = offered;
    }
  }
  // Told only on a fold that accounts for every entity: while an edition is
  // still owed (`incomplete`), a Grant or a ban not read yet could make a
  // rotation look refused or look authorized.
  const told =
    leftOut !== undefined && folded.incomplete.length === 0 ? { leftOut } : {};

  if (adopted) {
    const prior = await readAdoption(viewer.pubkey, community.idHex);
    // ALREADY RECORDED → say nothing changed, the same as the channel walk. The
    // base half is normally saved by `rootEpoch` moving on the reload, but a
    // reload that fails (or an adoption the list has already caught up with)
    // would otherwise have this re-announce an adoption on every poll.
    const already = prior?.roots.find(
      (r) =>
        BigInt(r.epoch) === nextEpoch && r.key === bytesToHex(adopted!.key),
    );
    if (already) return { adopted: false, excluded: false, stranded: false };
    const ok = await writeAdoption(viewer.pubkey, community.idHex, {
      roots: [
        ...(prior?.roots ?? []).filter((r) => BigInt(r.epoch) !== nextEpoch),
        rootEntry(nextEpoch, adopted, retirementSecond(adopted.publishedAtMs)),
      ],
    });
    return { adopted: ok, excluded: false, stranded: false };
  }

  if (sawExcludingRotation) {
    const prior = await readAdoption(viewer.pubkey, community.idHex);
    if (prior?.excludedAtEpoch === nextEpoch.toString()) {
      // already recorded
      return { adopted: false, excluded: false, stranded: false, ...told };
    }
    const ok = await writeAdoption(viewer.pubkey, community.idHex, {
      excludedAtEpoch: nextEpoch.toString(),
    });
    return { adopted: false, excluded: ok, stranded: false, ...told };
  }
  return {
    adopted: false,
    excluded: false,
    stranded: sawStrandingRotation,
    ...told,
  };
}

// ── The channel watch ───────────────────────────────────────────────────────

/**
 * Watch each held private channel's next-epoch rekey addresses and react per
 * channel, mirroring the base logic.
 *
 * ADOPTION requires an unbroken chain from the key we already hold: CORD-06 §2
 * makes `prevcommit` the proof that a rotation extends OUR key, and answers a
 * gap by fetching the missing link — never by waiving the check. Waiving it
 * lets one authorized rotator fork a lagging member onto a branch neither can
 * detect.
 *
 * REMOVAL is judged separately and needs no chain: hiding a channel is local
 * and errs safe, so a member whose gap can no longer be fetched still learns
 * the room moved on without them rather than sitting forever on a dead key.
 */
/**
 * Private Channels this reader holds as keyless conversions (CORD-03 §2): "A
 * reader holding the Channel as public that folds a sealed edition for it
 * takes it as private and keyless, and its rekey walk looks for the Channel's
 * key at the sealed edition's own epoch." Only a Roles v2 fold has the sealed
 * form, and a Channel whose key this reader holds is walked as usual.
 */
export function keylessConversions(
  community: Community,
  folded: FoldedControl,
): Array<{ id: Uint8Array; idHex: string; epoch: bigint }> {
  if (!folded.rolesV2) return [];
  const held = new Set(community.privateChannels.map((c) => bytesToHex(c.id)));
  const out: Array<{ id: Uint8Array; idHex: string; epoch: bigint }> = [];
  for (const def of folded.channels.values()) {
    if (!def.isPrivate || def.deleted) continue;
    const idHex = def.channelIdHex.toLowerCase();
    if (held.has(idHex) || !/^[0-9a-f]{64}$/.test(idHex)) continue;
    const raw = (def.metadata as { sealedEpoch?: unknown }).sealedEpoch;
    let epoch: bigint;
    try {
      epoch = BigInt(raw as string | number | bigint);
    } catch {
      continue;
    }
    // A conversion mints at 1 or above (CORD-03 §2); 0 is the root's.
    if (epoch < 1n) continue;
    out.push({ id: hexToBytes(idHex), idHex, epoch });
  }
  return out;
}

/**
 * CORD-06 §2's one continuity exception: "a Channel rotation from the owner
 * or a `MANAGE_CHANNELS` holder, committing to `(prevepoch, root)` where
 * `root` is the `community_root` it is addressed under, is a Public Channel
 * made private (CORD-03 §2), and extends the chain for a holder of an earlier
 * private era's key as well." The root is any one this reader holds: the
 * stored rotation keeps no address, and only an authority it already trusts
 * can write a blob at our locator.
 */
function extendsByConversion(
  set: { prevEpoch: bigint; prevCommit: string; rotator: string },
  chainEpoch: bigint,
  roots: ReadonlyArray<{ key: Uint8Array }>,
  folded: FoldedControl,
): boolean {
  if (set.prevEpoch !== chainEpoch) return false;
  if (
    set.rotator !== folded.ownerHex &&
    !hasPermission(folded.roster, set.rotator, Permissions.MANAGE_CHANNELS)
  ) {
    return false;
  }
  return roots.some(
    (root) =>
      bytesToHex(epochKeyCommitment(chainEpoch, root.key)) === set.prevCommit,
  );
}

/**
 * May this rotator rotate a Channel at all? "A reader honors a Channel
 * rotation from the owner or an unbanned holder of either" `MANAGE_CHANNELS`
 * or `BAN` (CORD-06 §3).
 */
function channelRotator(set: RekeyRotationSet, folded: FoldedControl): boolean {
  if (folded.banned.has(set.rotator)) return false;
  return (
    set.rotator === folded.ownerHex ||
    hasPermission(folded.roster, set.rotator, Permissions.BAN) ||
    hasPermission(folded.roster, set.rotator, Permissions.MANAGE_CHANNELS)
  );
}

export async function watchChannelRekeys(
  community: Community,
  folded: FoldedControl,
  viewer: { pubkey: string; signer: PairwiseDecryptor },
  joinedAtMs: number,
  opts: { pool?: RelayPool } = {},
): Promise<RekeyWatchResult> {
  const nip44 = viewer.signer.nip44;
  const keyless = keylessConversions(community, folded);
  if (
    !nip44 ||
    (community.privateChannels.length === 0 && keyless.length === 0)
  ) {
    return { adopted: false, excluded: false, stranded: false };
  }
  // Death wins every race (CORD-02 §9), channel rotations included.
  if ((await dissolvedAt(community.idHex)) !== undefined) {
    return { adopted: false, excluded: false, stranded: false };
  }

  const roots =
    community.heldRoots.length > 0
      ? community.heldRoots
      : [{ epoch: community.rootEpoch, key: community.root }];
  const addresses = new Map<string, RekeyAddress>();
  for (const channel of community.privateChannels) {
    for (const root of roots) {
      for (let ahead = 1n; ahead <= BigInt(CHANNEL_REKEY_LOOKAHEAD); ahead++) {
        const newEpoch = channel.epoch + ahead;
        const address = channelRekeyGroupKey(root.key, channel.id, newEpoch);
        addresses.set(address.pk, { key: address, newEpoch });
      }
    }
  }
  // A keyless conversion's key sits at the sealed edition's own epoch.
  for (const target of keyless) {
    for (const root of roots) {
      const address = channelRekeyGroupKey(root.key, target.id, target.epoch);
      addresses.set(address.pk, { key: address, newEpoch: target.epoch });
    }
  }

  const watchKey = [
    ...community.privateChannels.map(
      (ch) => `${bytesToHex(ch.id)}:${ch.epoch + 1n}`,
    ),
    ...keyless.map((t) => `${t.idHex}:${t.epoch}`),
  ]
    .sort()
    .join(",");
  const scope = `chan:${community.idHex}:${watchKey}`;
  await fetchRounds(community, scope, addresses, opts.pool);
  void pruneChannelCursors(community.idHex, `${CURSOR_PREFIX}${scope}`);

  // Read back the SAME window the request covered. Reading only `held + 1`
  // would make the window a single-poll affair: the wire hands a rotation over
  // once, `since` advances past it, and the walk it was meant to complete then
  // sees a chain truncated at the first link on every later poll and every
  // restart — which is precisely the stranded member the window exists for.
  const sets = await storedRotations(community.idHex, [
    ...community.privateChannels.flatMap((ch) =>
      Array.from({ length: CHANNEL_REKEY_LOOKAHEAD }, (_, i) => ({
        scopeIdHex: bytesToHex(ch.id),
        newEpoch: ch.epoch + BigInt(i + 1),
      })),
    ),
    ...keyless.map((t) => ({ scopeIdHex: t.idHex, newEpoch: t.epoch })),
  ]);

  const prior = await readAdoption(viewer.pubkey, community.idHex);
  const channels = [...(prior?.channels ?? [])];
  const cuts = [...(prior?.cuts ?? [])];
  let changed = false;
  let adoptedAny = false;
  let excluded = false;

  for (const channel of community.privateChannels) {
    const chIdHex = bytesToHex(channel.id);
    // Authority for a channel rotation: MANAGE_CHANNELS mints a single-channel
    // rekey, BAN mints a Refounding's channel rotations, the owner outranks
    // all. Continuity is deliberately NOT filtered here — it gates ADOPTION
    // epoch by epoch as the chain is walked below. Neither is completeness:
    // a chunk carrying our blob is enough to adopt (CORD-06 §2), and only a
    // removal needs every chunk.
    const rotations = sets.filter(
      (set) =>
        set.scopeIdHex === chIdHex &&
        set.newEpoch > channel.epoch &&
        set.consistent &&
        channelRotator(set, folded) &&
        cited(set, folded, community.id),
    );
    if (rotations.length === 0) continue;

    const byEpoch = new Map<bigint, RekeyRotationSet[]>();
    for (const set of rotations) {
      const at = byEpoch.get(set.newEpoch);
      if (at) at.push(set);
      else byEpoch.set(set.newEpoch, [set]);
    }
    const ascending = [...byEpoch.keys()].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );

    const at = channels.findIndex((c) => c.idHex === chIdHex);
    // The walk's state is the library's `ChannelKey`, stepped by its
    // `rollForwardChannel`: each step retains the key it steps OFF in `held`
    // with the superseding rotation's publish time as its read cutoff, one
    // entry per (epoch, key). Catching up across a gap opens each intermediate
    // epoch's key on the way past, and each reads the history written under
    // it. Seeded with the priors the stored row already carries.
    const start: ChannelKey = {
      id: chIdHex,
      name: channel.name,
      key: bytesToHex(channel.key),
      epoch: Number(channel.epoch),
      held: (at >= 0 ? (channels[at].priors ?? []) : []).map((p) => ({
        epoch: Number(p.epoch),
        key: p.key,
        ...(p.retiredAt !== undefined ? { retired_at: p.retiredAt } : {}),
      })),
    };
    let chain = start;
    let excludedAt: bigint | undefined; // ascending scan → the newest wins

    for (const epoch of ascending) {
      // The library carries epochs as JS numbers; past 2^53 nothing is exact.
      if (!Number.isSafeInteger(Number(epoch))) break;
      const candidates = byEpoch.get(epoch)!;
      const chainEpoch = BigInt(chain.epoch);
      const chainKey = hexToBytes(chain.key);
      let keyHere: Uint8Array | undefined;
      let publishedHereMs: number | undefined;
      let addressedHere = false;

      for (const set of candidates) {
        const mine = findBlobs(
          set,
          myLocator(set.rotator, viewer.pubkey, chIdHex, epoch),
        );
        if (mine.length === 0) continue;
        addressedHere = true;
        // Only a rotation off the key we actually hold can hand us the next
        // one; a fork, or a gap we could not fetch, is not ours to adopt.
        if (
          !checkContinuity(set, chainEpoch, chainKey).ok &&
          !extendsByConversion(set, chainEpoch, roots, folded)
        ) {
          continue;
        }
        // Scope binds INSIDE the ciphertext: a blob minted for another
        // channel (or for the base) can never be spliced onto this one.
        const newKey = await openMine(
          mine,
          async (blob) =>
            decodeWrappedKey(
              base64ToBytes(await nip44.decrypt(set.rotator, blob)),
              channel.id,
              epoch,
            ),
          (key) => key,
        );
        if (!newKey) continue;
        keyHere = keyHere ? lowerKeyWins(keyHere, newKey) : newKey;
        // Retirement is the EARLIEST honored rotation at this epoch — the
        // moment the channel verifiably moved on.
        const published = rotationPublishedAtMs(set);
        publishedHereMs =
          publishedHereMs === undefined
            ? published
            : Math.min(publishedHereMs, published);
      }

      if (keyHere) {
        chain = rollForwardChannel(
          chain,
          bytesToHex(keyHere),
          Number(epoch),
          publishedHereMs !== undefined
            ? retirementSecond(publishedHereMs)
            : undefined,
        );
        continue;
      }
      // Addressed to us, but not off a key we can verify: neither adopt nor
      // remove. The window keeps polling, so if the missing link shows up the
      // chain completes; acting either way on an unproven rotation is how a
      // member ends up on a fork or loses a room they still hold.
      if (addressedHere) continue;
      // Nothing here for us at all. If a COMPLETE rotation at this epoch
      // could have carried our blob and did not, that is the read-cut — but
      // only one that carries blobs at all ("a rotation carrying no blob
      // removes nobody"), from a rotator who STRICTLY OUTRANKS us. A peer's
      // rotation is no more our removal than a forged one.
      if (
        candidates.some(
          (set) =>
            set.complete &&
            carriesBlobs(set) &&
            rotationExcludesMe(rotationPublishedAtMs(set), joinedAtMs) &&
            outranksMember(
              folded.roster,
              set.rotator,
              folded.ownerHex,
              viewer.pubkey,
            ),
        )
      ) {
        excludedAt = epoch;
      }
    }

    // A key addressed to us ABOVE the newest rotation that skipped us is a
    // re-admission; below it, the exclusion is the later word.
    if (
      chain !== start &&
      (excludedAt === undefined || BigInt(chain.epoch) > excludedAt)
    ) {
      // ALREADY RECORDED → nothing changed. Without this the walk re-adopts the
      // same rotation on every poll: the `Community` it reads only advances
      // when the caller reloads the list, so the pre-rotation key keeps coming
      // back. Comparing against what is STORED survives a reload, where a
      // session ref would not.
      if (
        at >= 0 &&
        channels[at].epoch === chain.epoch.toString() &&
        channels[at].key === chain.key
      ) {
        continue;
      }
      const entry = {
        idHex: chIdHex,
        epoch: chain.epoch.toString(),
        key: chain.key,
        priors: (chain.held ?? []).map((p) => ({
          epoch: p.epoch.toString(),
          key: p.key,
          ...(p.retired_at !== undefined ? { retiredAt: p.retired_at } : {}),
        })),
      };
      if (at >= 0) channels[at] = entry;
      else channels.push(entry);
      changed = true;
      adoptedAny = true;
    } else if (excludedAt !== undefined) {
      // Removed from this channel: it is dropped so it visibly disappears
      // (CORD-06 §2). The cut is RECORDED at the epoch that excluded us, so a
      // stale invite bundle carrying the pre-rotation key can never merge the
      // access back.
      const cutAt = cuts.findIndex((c) => c.idHex === chIdHex);
      const entry = { idHex: chIdHex, epoch: excludedAt.toString() };
      if (cutAt >= 0 && cuts[cutAt].epoch === entry.epoch) continue; // already recorded
      if (cutAt >= 0) cuts[cutAt] = entry;
      else cuts.push(entry);
      changed = true;
      excluded = true;
    }
  }

  // Keyless conversions (CORD-03 §2): "A member holding no key for the
  // scope yet has nothing to check continuity against, and adopts on
  // authority and the blob's binding alone" (CORD-06 §2). The rotation must
  // still sit at the sealed head's epoch, one above its `prevepoch`, from a
  // channel-rotation authority (owner, MANAGE_CHANNELS, BAN), cited.
  for (const target of keyless) {
    if (channels.some((c) => c.idHex === target.idHex)) continue;
    const cut = cuts.find((c) => c.idHex === target.idHex);
    if (cut && BigInt(cut.epoch) >= target.epoch) continue;
    let keyHere: Uint8Array | undefined;
    for (const set of sets) {
      if (
        set.scopeIdHex !== target.idHex ||
        set.newEpoch !== target.epoch ||
        !set.consistent ||
        set.prevEpoch !== target.epoch - 1n ||
        !channelRotator(set, folded) ||
        !cited(set, folded, community.id)
      ) {
        continue;
      }
      const newKey = await openMine(
        findBlobs(
          set,
          myLocator(set.rotator, viewer.pubkey, target.idHex, target.epoch),
        ),
        async (blob) =>
          decodeWrappedKey(
            base64ToBytes(await nip44.decrypt(set.rotator, blob)),
            target.id,
            target.epoch,
          ),
        (key) => key,
      );
      if (newKey) keyHere = keyHere ? lowerKeyWins(keyHere, newKey) : newKey;
    }
    if (!keyHere) continue;
    channels.push({
      idHex: target.idHex,
      epoch: target.epoch.toString(),
      key: bytesToHex(keyHere),
      priors: [],
    });
    changed = true;
    adoptedAny = true;
  }

  if (!changed) return { adopted: false, excluded: false, stranded: false };
  const ok = await writeAdoption(viewer.pubkey, community.idHex, {
    channels,
    cuts,
  });
  // BOTH facts, independently. One pass can adopt on one channel and be cut
  // from another, and reporting `adopted: false` there left the caller with no
  // reason to reload — so the adoption never reached the `Community`, and the
  // next poll walked the same rotation again, forever.
  return {
    adopted: ok && adoptedAny,
    excluded: ok && excluded,
    stranded: false,
  };
}

/**
 * One round of both watches.
 *
 * The base runs FIRST: a Refounding rolls the root, and the channel addresses
 * derive from every held root — so adopting the base before walking the
 * channels means the very next round already watches under the fresh root as
 * well as the prior one.
 */
export async function watchRekeys(
  community: Community,
  folded: FoldedControl,
  viewer: { pubkey: string; signer: PairwiseDecryptor },
  joinedAtMs: number,
  opts: { pool?: RelayPool } = {},
): Promise<RekeyWatchResult> {
  const base = await watchBaseRekey(
    community,
    folded,
    viewer,
    joinedAtMs,
    opts,
  ).catch((error: unknown): RekeyWatchResult => {
    console.debug("[concord] base rekey watch failed:", error);
    return { adopted: false, excluded: false, stranded: false };
  });
  const channels = await watchChannelRekeys(
    community,
    folded,
    viewer,
    joinedAtMs,
    opts,
  ).catch((error: unknown) => {
    console.debug("[concord] channel rekey watch failed:", error);
    return { adopted: false, excluded: false, stranded: false };
  });
  return {
    adopted: base.adopted || channels.adopted,
    excluded: base.excluded || channels.excluded,
    stranded: base.stranded,
    ...(base.leftOut !== undefined ? { leftOut: base.leftOut } : {}),
  };
}
