/**
 * The Control Plane fold — a set of kind-3308 editions replayed into current
 * state (CORD-04).
 *
 * Ported from armada `bc19d1f` (`src/concord/lib/control.ts`), read half only.
 * The edition BUILDERS, dissolution publishing and the Refounding's compaction
 * are absent — grimoire publishes nothing here.
 *
 * One section of armada's fold is absent, and its absence is safe rather than
 * merely untested: Community Signals (vsk 12). Nothing in grimoire consumes it,
 * and it feeds neither the roster, the channels, the metadata nor the banlist.
 * Signals ship in armada from an UNMERGED spec branch, and an unknown `vsk`
 * folding to nothing is the documented forward-compat contract — the visible
 * consequence is that a paused community will not appear paused here.
 *
 * **`authorizeDelegation` reads as over-engineered and is not.** Do not
 * simplify it. The two freeze latches make the result a function of the edition
 * SET rather than its arrival order, and guarantee termination on a revocation
 * cycle; authority-first sibling ordering stops a grindable rumor-id fork
 * evicting a superior's edition; and the replace-rank rule — a non-owner must
 * outrank what an edition REPLACES, not just what it hands out — is the only
 * thing that stops a revoke being free. A simplified fold produces a DIFFERENT
 * roster than armada's, silently.
 */

import type { WritersView } from "@/lib/concord/writers";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  banlistLocator,
  bytesToHex,
  grantLocator,
  hex32,
  hexToBytes,
  inviteLinksLocator,
  pinsLocator,
} from "@/lib/concord/derive";
import {
  type AuthorityCitation,
  type ParsedEdition,
  parseEdition,
  toFoldEdition,
} from "@/lib/concord/edition";
import {
  VSK_BANLIST,
  VSK_CHANNEL,
  VSK_GRANT,
  VSK_INVITE_REGISTRY,
  VSK_METADATA,
  VSK_PINS,
  VSK_ROLE,
} from "@/lib/concord/kinds";
import {
  emptyRoles,
  grantFromJSON,
  hasPermission,
  highestPosition,
  isAuthorized,
  isAuthorizedIn,
  MAX_ROLES_PER_COMMUNITY,
  outranks,
  outranksMember,
  Permissions,
  permissionsAbove,
  permsContain,
  roleFromJSON,
  type CommunityRoles,
  type MemberGrant,
  type Role,
} from "@/lib/concord/roles";
import type { OpenedEvent } from "@/lib/concord/stream";
import {
  capRelays,
  cutUtf8,
  DESCRIPTION_MAX_BYTES,
  isImagePointer,
  MAX_BANLIST_ENTRIES,
  NAME_MAX_BYTES,
  utf8Len,
  type ChannelCategoryEntity,
  type ChannelMetadata,
  type CommunityMetadata,
} from "@/lib/concord/types";
import {
  foldRolesV2,
  loadRolesV2,
  needsRolesV2,
  type RolesV2Keys,
} from "@/lib/concord/roles-v2";
import { bootstrapHead, fold, type Edition } from "@/lib/concord/version";

// ── Parsing ──────────────────────────────────────────────────────────────────

/** null = "parsed and rejected", so a bad edition is not re-parsed every fold. */
const parsedEditionMemo = new Map<string, ParsedEdition | null>();

/**
 * Parse already-OPENED control events into editions. The wrap decrypt and seal
 * verify happened at ingest; this only extracts the edition machinery.
 */
export function openControlEditions(opened: OpenedEvent[]): ParsedEdition[] {
  const out: ParsedEdition[] = [];
  for (const ev of opened) {
    const cached = parsedEditionMemo.get(ev.rumorId);
    if (cached !== undefined) {
      if (cached) out.push(cached);
      continue;
    }
    let parsed: ParsedEdition | null;
    try {
      parsed = parseEdition(ev);
    } catch {
      parsed = null;
    }
    parsedEditionMemo.set(ev.rumorId, parsed);
    if (parsed) out.push(parsed);
  }
  return out;
}

/** Test seam: forget every parsed edition. */
export function _resetControlMemosForTests(): void {
  parsedEditionMemo.clear();
  foldMemo.clear();
}

// ── The folded shape ─────────────────────────────────────────────────────────

export interface EntityHead {
  version: bigint;
  hash: Uint8Array;
}

/** One channel's folded definition. */
export interface FoldedChannel {
  channelIdHex: string;
  name: string;
  isPrivate: boolean;
  deleted: boolean;
  /** Full metadata, retained so the sidebar conventions can be read off it. */
  metadata: ChannelMetadata;
}

/** The Control Plane replayed into current state. */
export interface FoldedControl {
  roster: CommunityRoles;
  /** The proven owner (from the community_id commitment) — position 0, supreme. */
  ownerHex: string;
  metadata?: CommunityMetadata;
  /** channelIdHex → folded definition (deleted channels included, flagged). */
  channels: Map<string, FoldedChannel>;
  banned: Set<string>;
  /**
   * npub → the `created_at` (SECONDS) of the newest AUTHORIZED banlist edition
   * that named them. A member's Guestbook Join that predates their most recent
   * ban is a stale membership — a ban is a departure the Guestbook never records
   * — so without this an unbanned member's old Join resurfaces as a phantom on
   * the roster. Derived from the same authority gate as `banned`, so a forged
   * banlist can't backdate-suppress a member.
   */
  bannedAt: Map<string, number>;
  /**
   * channelIdHex → the folded Pin List's raw `content` (CORD-04 §7).
   *
   * Raw, because the fold cannot open it: a private Channel's list is sealed
   * under that Channel's key at a named epoch, and the Control Plane fold holds
   * no channel keys. The head is authorized here — PIN_MESSAGES, in the
   * Channel's scope — and the entries are verified where the keys are
   * (`pins.ts`).
   */
  pins: Map<string, string>;
  /**
   * creator npub → the LIVE invite links they publish into the community
   * (CORD-05 §5), each named by its link-signer pubkey.
   *
   * Coordinates only: the Registry deliberately carries no tokens, URLs or
   * signing secrets, so members can see that links exist without being able to
   * use one. The aggregate across creators is the community's Public/Private
   * source of truth — non-empty means a live link exists.
   */
  inviteLinks: Map<string, string[]>;
  /** Per-entity head version + hash (key = eid hex). */
  heads: Map<string, EntityHead>;
  /**
   * Floored entities the served set could not account for: gap-held (the chain
   * to our floor is withheld), or with zero served editions at all. A
   * data-availability signal ONLY — an entity that was served but
   * authority-rejected is deliberately absent, not listed. Non-empty means the
   * next sweep must re-read the whole plane (`markControlPlaneStale`).
   */
  incomplete: string[];
  /**
   * The Community is on Roles v2 (CORD-04 §2) and this fold came from
   * `@applesauce/concord` (`roles-v2.ts`). Absent on the legacy Roster.
   */
  rolesV2?: true;
  /**
   * The live Categories (CORD-03 §4) in sidebar order: deleted ones gone, the
   * 100 lowest ids kept. Folded on Roles v2 only (the library's fold); a
   * legacy Community's Channels therefore render uncategorized when they name
   * one, as a Category the reader does not fold requires.
   */
  categories?: ChannelCategoryEntity[];
  /**
   * channelIdHex → its folded Writers ledger (CORD-03 §1), on Roles v2 only.
   * A Channel absent here keeps no ledger: it posts at its read address.
   */
  writers?: Map<string, WritersView>;
}

// ── Head selection ───────────────────────────────────────────────────────────

function pushEdition(
  m: Map<string, ParsedEdition[]>,
  key: string,
  p: ParsedEdition,
) {
  const list = m.get(key);
  if (list) list.push(p);
  else m.set(key, [p]);
}

/**
 * Fold one entity's editions into an ORDERED candidate list:
 *
 *   1. the chain-verified fold head first (refuse-downgrade, contiguity — the
 *      steady-state answer, and the compaction case too);
 *   2. then EVERY remaining edition, version-DESCENDING (equal versions by
 *      rumor id, the fold's tiebreak winner first) — the candidates a client
 *      may accept when, and only when, a higher-priority candidate fails the
 *      caller's authority gate. "The highest authority-verified head"
 *      (CORD-04 §1) requires gating before choosing, or a forger could suppress
 *      a legit entity with garbage at a higher (or dangling lower) version.
 *
 * Equal-version fork SIBLINGS are all kept: the tiebreak (lower rumor id) is
 * grindable, so evicting the loser here would let an id-mined fork of the chain
 * tip suppress the real edition before any authority gate ever saw it. The
 * tiebreak orders siblings; the gate decides. `tiebreak` is the rumor id
 * unless the caller ranks siblings by authority first (the Banlist does).
 *
 * `floor` is a tracking client's last-accepted head. When the served editions
 * don't link contiguously up to it — a hostile relay withholding the middle of
 * the chain — the fold reports a GAP and holds at the last-known-good head
 * rather than downgrading to the dangling one (CORD-04 §1). A FRESH joiner (no
 * floor) still accepts the highest head despite a dangling `prev`: that is the
 * legitimate compaction bootstrap.
 *
 * `snapshot` is the subset wrapped under the CURRENT epoch's control group,
 * passed once the community has Refounded. A Refounding compacts every head
 * into the new epoch (CORD-06 §3), so readable-but-superseded fragments from
 * older epochs must not outrank it. The snapshot folds by BOOTSTRAP (highest
 * signed version, floor as version-only refuse-downgrade), never the chain walk:
 * behind a compaction dangling `prev`s are normal, and since seal signatures
 * survive a re-wrap, any group-key holder can re-serve a real OLD edition under
 * the current group. Version anchoring bounds that — a re-wrap cannot raise the
 * version inside the signed seal.
 */
function headCandidates(
  editions: ParsedEdition[],
  floor?: EntityHead,
  snapshot?: ParsedEdition[],
  onGap?: () => void,
  tiebreak: (p: ParsedEdition) => Uint8Array = (p) => p.rumorId,
): ParsedEdition[] {
  const toFold = (p: ParsedEdition): Edition => ({
    ...toFoldEdition(p),
    tiebreakId: tiebreak(p),
  });
  const ordered: ParsedEdition[] = [];
  const seenRumors = new Set<string>();
  let gapped = false;

  if (snapshot) {
    // Compaction-era arm. Snapshot presence selects the ARM; version selects
    // the HEAD — over ALL editions, not the subset. Honest paths are identical
    // (the compacted head is >= every readable old-epoch edition), but bounding
    // the bootstrap to the subset would let colluding relays serve only a stale
    // re-wrap and outrank a higher true head sitting in our own store.
    const idx = bootstrapHead(editions.map(toFold), floor?.version ?? 0n);
    if (idx !== null) {
      ordered.push(editions[idx]);
      seenRumors.add(bytesToHex(editions[idx].rumorId));
    } else if (floor !== undefined) {
      // Nothing at/above our floor was served: the head we already accepted
      // vanished from the served set — withheld, fail closed.
      gapped = true;
      onGap?.();
    }
  } else {
    const folds: Edition[] = editions.map(toFold);
    const result = fold(folds, floor?.version ?? 0n, floor?.hash);

    // Tracking client + a gap: the served chain doesn't reach our floor. Refuse
    // to adopt anything above the floor — a withheld-middle attack can't push a
    // higher dangling edition onto a client that already advanced the chain.
    //
    // A null head under a floor is that same withholding by omission: every
    // served edition sat BELOW the floor, so the head we already accepted was
    // not served at all. `fold` reports no gap for it (it skips below-floor
    // editions before it ever looks for a chain), which is why this arm has to
    // name the case itself.
    gapped = floor !== undefined && (result.gap || result.head === null);
    if (gapped) onGap?.();

    if (result.head !== null && !gapped) {
      ordered.push(editions[result.head]);
      seenRumors.add(bytesToHex(editions[result.head].rumorId));
    }
  }

  const rest = editions
    .filter((e) => {
      // A compaction re-wrap carries the same rumor — one candidacy per rumor.
      const id = bytesToHex(e.rumorId);
      if (seenRumors.has(id)) return false;
      seenRumors.add(id);
      // Refuse-to-downgrade (CORD-04 §1): a relay replaying a stale Grant or a
      // lifted Ban is rejected. A below-floor edition is never a candidate —
      // not even as the last one standing, which is exactly the shape that
      // replay takes.
      if (floor !== undefined && e.version < floor.version) return false;
      // Under a gap, suppress every candidate above the floor too: only the
      // floor's own version remains admissible, so the entity never downgrades
      // to a dangling head either.
      if (gapped && e.version > floor!.version) return false;
      return true;
    })
    .sort((a, b) => {
      if (a.version !== b.version) return a.version > b.version ? -1 : 1;
      return bytesToHex(tiebreak(a)) < bytesToHex(tiebreak(b)) ? -1 : 1;
    });
  ordered.push(...rest);
  return ordered;
}

/** Pick the first candidate passing `gate`; record it as the entity's head. */
function pickHead(
  candidates: ParsedEdition[],
  heads: Map<string, EntityHead>,
  gate: (p: ParsedEdition) => boolean,
): ParsedEdition | undefined {
  for (const p of candidates) {
    if (!gate(p)) continue;
    heads.set(bytesToHex(p.entityId), { version: p.version, hash: p.selfHash });
    return p;
  }
  return undefined;
}

/** Order role/grant candidates oldest version first (the admissibility walk). */
function byVersionAsc(
  a: { parsed: ParsedEdition },
  b: { parsed: ParsedEdition },
): number {
  return a.parsed.version < b.parsed.version
    ? -1
    : a.parsed.version > b.parsed.version
      ? 1
      : 0;
}

/** Version-ascending groups; equal-version fork siblings share a group. */
function versionGroups<T extends { parsed: ParsedEdition }>(
  candidates: T[],
): T[][] {
  const groups: T[][] = [];
  for (const c of [...candidates].sort(byVersionAsc)) {
    const last = groups[groups.length - 1];
    if (last && last[0].parsed.version === c.parsed.version) last.push(c);
    else groups.push([c]);
  }
  return groups;
}

/**
 * Whether an actor's `vac` satisfies the CORD-04 §5 sync floor.
 *
 * COMPLETENESS, NOT AUTHORIZATION. It answers "have I synced enough of this
 * actor's Grant to judge them", never "may they act" — the caller still resolves
 * rank against the CURRENT roster, so citing an old-but-once-valid Grant
 * grandfathers nobody and a since-demoted actor is refused regardless.
 *
 * Deliberately mirrors Vector's `authority_citation_satisfied` case for case;
 * the two clients diverging here means one honors a moderation action the other
 * silently ignores, which is invisible to both sides.
 */
export function citationSatisfied(
  folded: Pick<FoldedControl, "heads" | "ownerHex">,
  communityId: Uint8Array,
  actorHex: string,
  citation: AuthorityCitation | undefined,
): boolean {
  // The owner is proven by the community_id itself — no Grant exists to cite.
  if (actorHex === folded.ownerHex) return true;
  if (!citation) return false;
  // It must name the actor's OWN Grant coordinate: citing a foreign edition we
  // happen to hold cannot borrow completeness.
  const eid = bytesToHex(grantLocator(communityId, hex32(actorHex)));
  if (bytesToHex(citation.entityId) !== eid) return false;
  const head = folded.heads.get(eid);
  if (!head) return false;
  // Synced PAST it: the roster check already reflects the later head.
  if (head.version > citation.version) return true;
  // Synced to exactly it: the cited hash must be the edition that won our fold,
  // else they cited a non-canonical fork of their own Grant.
  if (head.version === citation.version) {
    return bytesToHex(head.hash) === bytesToHex(citation.editionHash);
  }
  // BEHIND it — we cannot confirm the authority, so the action parks and
  // self-heals when the Grant arrives. Fail closed.
  return false;
}

// ── The delegation fixpoint ──────────────────────────────────────────────────

/**
 * The delegation fixpoint (CORD-04 §2): start with the owner authorized (their
 * rank comes from the community_id, not any fold), then admit role/grant
 * entities whose signer is authorized to make them, repeating until stable. Per
 * entity the ORDERED candidates are tried in turn and the first authorized one
 * settles it, so a forger's garbage edition can't suppress a legit head.
 * Anything whose signer never becomes authorized is dropped — the
 * self-promotion / forged-delegation defense.
 *
 * Editing is ACTING ON A TARGET (CORD-04 §5): besides outranking what an edition
 * hands out, a non-owner signer must strictly outrank what it REPLACES — the
 * standing role position, or the rank a grant's predecessor conferred — or a
 * revoke (empty role_ids) or demotion would be free to anyone. Each entity's
 * candidates are walked version-ascending so the "standing" state is itself an
 * admissible edition, never a forger's plant.
 *
 * The fold must be a function of the edition SET, never its arrival order:
 * entities are processed in sorted-eid order, and an entity DEFERS while any
 * state its gate reads is still pending. A stalled fixpoint freezes those
 * deferrals one at a time, so it always terminates.
 */
function authorizeDelegation(
  roleCandidates: Map<
    string,
    Array<{ role: Role; author: string; parsed: ParsedEdition }>
  >,
  grantCandidates: Map<
    string,
    Array<{ grant: MemberGrant; author: string; parsed: ParsedEdition }>
  >,
  communityId: Uint8Array,
  ownerHex: string,
  heads: Map<string, EntityHead>,
): CommunityRoles {
  const roster = emptyRoles();
  const settledRoles = new Set<string>();
  const settledGrants = new Set<string>();
  // Deterministic processing order — never keyed to edition arrival.
  const roleEids = [...roleCandidates.keys()].sort();
  const grantEids = [...grantCandidates.keys()].sort();
  // member → their grant entity: the rank source the author-deferral watches.
  const grantEidOfMember = new Map<string, string>();
  for (const [eid, cands] of grantCandidates) {
    if (cands.length > 0) grantEidOfMember.set(cands[0].grant.member, eid);
  }
  // The CORD-04 §5 sync floor, for the delegation chain itself. Which editions
  // must cite is fixed per entity, so readers agree on one that cites nothing:
  // a Role edition, or a Grant that hands out a Role, MAY omit `vac` and is
  // then judged on rank alone, with no floor to wait for (the rank-pending
  // deferral below already settles the author's own Grant first). A citation
  // that IS present binds exactly as on every other edition: the author's own
  // coordinate, block-until-synced, hash-checked at the cited version. A STRIP
  // — a Grant whose `role_ids` resolve to no Role — MUST cite, and an uncited
  // one is never the head. Resolved against the heads settled by THIS pass:
  // owner-rooted grants settle first (the owner cites nothing), which unlocks
  // the admins' citations on a later round, so the fixpoint bootstraps itself.
  const citedOk = (p: ParsedEdition): boolean =>
    citationSatisfied({ heads, ownerHex }, communityId, p.author, p.authority);
  const rankedOrCited = (p: ParsedEdition): boolean =>
    p.authority === undefined || citedOk(p);

  let changed = true;
  // While false, a grant handing out a role that still has unsettled candidates
  // WAITS. Once the fixpoint can settle no more roles the flag flips: any
  // still-unsettled role is provably dead, so grants blocked only on dead roles
  // resolve (and drop) instead of hanging forever.
  let rolesFrozen = false;
  // While false, an entity with a candidate whose author's own grant entity is
  // unsettled WAITS — the author's rank decides admissibility, so settling early
  // would key the roster to edition ARRIVAL order (a real admin's revoke dropped
  // because their grant folded later).
  let ranksFrozen = false;

  const settle = (p: ParsedEdition) => {
    heads.set(bytesToHex(p.entityId), { version: p.version, hash: p.selfHash });
  };

  /** Is a non-owner author's rank still undetermined (their grant pending)? */
  const rankPending = (author: string, selfEid?: string): boolean => {
    if (author === ownerHex) return false;
    const aeid = grantEidOfMember.get(author);
    // An entity never waits on itself: a self-grant's only possible rank source
    // is the entity being decided, which is exactly the self-promotion the
    // fixpoint exists to drop.
    return aeid !== undefined && aeid !== selfEid && !settledGrants.has(aeid);
  };

  /**
   * Equal-version fork siblings, highest authority first: the owner, then rank
   * (lower position), then the fold's rumor-id tiebreak. The id is grindable;
   * authority is not — so a fork can only displace an edition its author could
   * have overwritten anyway.
   */
  const authorityFirst = (
    a: { author: string; parsed: ParsedEdition },
    b: { author: string; parsed: ParsedEdition },
  ): number => {
    const rank = (author: string) =>
      author === ownerHex
        ? -1
        : (highestPosition(roster, author) ?? Number.MAX_SAFE_INTEGER);
    const ra = rank(a.author);
    const rb = rank(b.author);
    if (ra !== rb) return ra - rb;
    const ia = bytesToHex(a.parsed.rumorId);
    const ib = bytesToHex(b.parsed.rumorId);
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  };

  while (changed) {
    changed = false;

    // Roles: the owner may define any role (position >= 1 — the top is not
    // mintable, enforced at parse). A non-owner is judged only on the Roles
    // they hold ranked strictly above everything the edition touches — the
    // position it claims AND the standing position it replaces (no
    // repositioning a role above you) — and through those Roles must hold
    // MANAGE_ROLES and every bit the Role carries: "a Role carries only bits
    // its signer holds" (CORD-04 §3), judged on the edition alone, never
    // against the Role's earlier versions, so a member holding only the head
    // after a compaction reaches the verdict a member holding the whole chain
    // reaches. A signer lacking a bit can't rename, recolour or move a Role
    // that carries it; stripping a bit they lack leaves a Role they could have
    // made, and is fine.
    for (const eid of roleEids) {
      if (settledRoles.has(eid)) continue;
      const candidates = roleCandidates.get(eid)!;
      if (!ranksFrozen && candidates.some((c) => rankPending(c.author))) {
        continue;
      }
      const admissible = new Set<ParsedEdition>();
      let standing: number | undefined; // the admissible predecessor's position
      for (const group of versionGroups(candidates)) {
        for (const { role, author, parsed } of [...group].sort(
          authorityFirst,
        )) {
          // The highest rank the edition touches (lower is higher): what it
          // claims, or what it replaces when that stands higher.
          const touched =
            standing === undefined
              ? role.position
              : Math.min(role.position, standing);
          const ok =
            author === ownerHex ||
            (outranks(roster, author, ownerHex, touched) &&
              permsContain(
                permissionsAbove(roster, author, touched),
                Permissions.MANAGE_ROLES | role.permissions,
              ));
          if (!ok || !rankedOrCited(parsed)) continue;
          admissible.add(parsed);
          standing = role.position;
          break; // one winner per version — a fork sibling can't sidestep it
        }
      }
      // The fold's candidate priority (chain-verified head first), gated.
      const pick = candidates.find((c) => admissible.has(c.parsed));
      if (!pick) continue;
      roster.roles.push(pick.role);
      settledRoles.add(eid);
      settle(pick.parsed);
      changed = true;
    }

    // Grants: a non-owner needs MANAGE_ROLES, must strictly outrank every Role
    // handed out, AND must strictly outrank the target's standing rank — a
    // revoke (empty role_ids) or demotion acts ON the member (CORD-04 §5/§6), so
    // it is never free to a lower rank (or to no rank at all). A Role named
    // that resolves to nothing — deleted, never served, refused, or past the
    // 100-Role cap — hands out nothing and refuses nothing: the Grant stands,
    // handing out the rest (CORD-04 §3), so it never falls back to its
    // predecessor because a Role it names is missing; otherwise demoting a
    // member to a Role only their old rank supported makes each answer imply
    // the other.
    for (const eid of grantEids) {
      if (settledGrants.has(eid)) continue;
      const candidates = grantCandidates.get(eid)!;
      // A referenced role is unresolved iff it still has live role candidates
      // that haven't settled; such a grant waits for a later pass — but only
      // until roles are frozen (past that, an unsettled role is dead).
      const rolePending = (rid: string) =>
        roleCandidates.has(rid) && !settledRoles.has(rid);
      if (
        !rolesFrozen &&
        candidates.some((c) => c.grant.roleIds.some(rolePending))
      ) {
        continue;
      }
      if (!ranksFrozen && candidates.some((c) => rankPending(c.author, eid))) {
        continue;
      }

      const admissible = new Set<ParsedEdition>();
      let standing: number | undefined; // the rank the predecessor conferred
      for (const group of versionGroups(candidates)) {
        for (const { grant, author, parsed } of [...group].sort(
          authorityFirst,
        )) {
          const positions = grant.roleIds
            .map((rid) => roster.roles.find((r) => r.roleId === rid)?.position)
            .filter((p): p is number => p !== undefined);
          const ok =
            author === ownerHex ||
            (hasPermission(roster, author, Permissions.MANAGE_ROLES) &&
              positions.every((pos) =>
                outranks(roster, author, ownerHex, pos),
              ) &&
              (standing === undefined ||
                outranks(roster, author, ownerHex, standing)));
          // A strip — `role_ids` resolving to no Role at all — MUST cite
          // (CORD-04 §5); a Grant handing out a Role may be judged on rank
          // alone.
          const strip = positions.length === 0;
          if (!ok || !(strip ? citedOk(parsed) : rankedOrCited(parsed))) {
            continue;
          }
          admissible.add(parsed);
          standing = positions.length ? Math.min(...positions) : undefined;
          break; // one winner per version
        }
      }
      const pick = candidates.find((c) => admissible.has(c.parsed));
      if (!pick) continue;
      roster.grants.push(pick.grant);
      settledGrants.add(eid);
      settle(pick.parsed);
      changed = true;
    }

    // The fixpoint stalled with deferrals still holding entities back: flip one
    // freeze latch (roles first — a rank source may itself be blocked only on a
    // dead role) and let another round resolve them. Each latch only ever moves
    // its gate later and flips once, so termination is preserved.
    if (!changed && !rolesFrozen) {
      rolesFrozen = true;
      changed = true;
    } else if (!changed && !ranksFrozen) {
      ranksFrozen = true;
      changed = true;
    }
  }

  // Deterministic cap: a Community carries at most 100 Roles — fold the 100
  // lowest role_ids and ignore the rest (CORD-04 §2).
  if (roster.roles.length > MAX_ROLES_PER_COMMUNITY) {
    roster.roles.sort((a, b) =>
      a.roleId < b.roleId ? -1 : a.roleId > b.roleId ? 1 : 0,
    );
    roster.roles = roster.roles.slice(0, MAX_ROLES_PER_COMMUNITY);
  }
  return roster;
}

// ── The fold ─────────────────────────────────────────────────────────────────

/**
 * Make `foldControlState` ready for this edition set: loads the Roles v2 fold
 * (`@applesauce/concord`) when the set may have switched the Community.
 * Every caller awaits this first; the fold itself stays synchronous.
 */
export async function prepareControlFold(
  editions: ParsedEdition[],
  communityId: Uint8Array,
): Promise<void> {
  if (needsRolesV2(editions, communityId)) await loadRolesV2();
}

/**
 * Narrow to the compaction snapshot entity by entity, as `headCandidates`'
 * snapshot arm does: an entity with a re-wrapped edition folds from those
 * alone; one the Refounding has not re-wrapped yet (it is resumable, not
 * atomic — CORD-06 §5) keeps every edition held, so a half-published
 * compaction never strips a Grant, `@everyone` or the Banlist.
 */
function snapshotPerEntity(
  editions: ParsedEdition[],
  snapshotIds: Set<string>,
): ParsedEdition[] {
  const key = (e: ParsedEdition) => `${e.vsk}:${bytesToHex(e.entityId)}`;
  const compacted = new Set<string>();
  for (const e of editions)
    if (snapshotIds.has(e.opened.rumorId)) compacted.add(key(e));
  return editions.filter(
    (e) => !compacted.has(key(e)) || snapshotIds.has(e.opened.rumorId),
  );
}

/**
 * How many times one fold re-settles the Roster to judge Banlist editions
 * (see the Banlist step): once per distinct set of banned Roster authors.
 */
const MAX_BANLIST_ROSTERS = 16;

/**
 * The floors a fold keeps once `gone` authors' editions are taken out of it.
 *
 * "A ban … takes its target's editions out of the chain, …, the settled one
 * included, so the client reads the entity as a reader holding no floor
 * would" (CORD-04 §1). An entity whose settled edition one of them signed
 * therefore loses its floor; left in place, the floor would hold the entity
 * at an edition that is no longer there and the fold would seat nothing.
 * A settled edition that someone else also signed (an unmarked hash names
 * content alone) keeps its floor.
 */
function floorsWithout(
  priorHeads: Map<string, EntityHead> | undefined,
  editions: ParsedEdition[],
  gone: ReadonlySet<string>,
): Map<string, EntityHead> | undefined {
  if (!priorHeads || priorHeads.size === 0 || gone.size === 0) {
    return priorHeads;
  }
  const settledBy = new Map<string, { gone: boolean; kept: boolean }>();
  for (const e of editions) {
    const eid = bytesToHex(e.entityId);
    const floor = priorHeads.get(eid);
    if (
      !floor ||
      floor.version !== e.version ||
      bytesToHex(floor.hash) !== bytesToHex(e.selfHash)
    ) {
      continue;
    }
    const seen = settledBy.get(eid) ?? { gone: false, kept: false };
    if (gone.has(e.author)) seen.gone = true;
    else seen.kept = true;
    settledBy.set(eid, seen);
  }
  const out = new Map(priorHeads);
  for (const [eid, seen] of settledBy) {
    if (seen.gone && !seen.kept) out.delete(eid);
  }
  return out;
}

/** Fold-once memo, keyed on the community + the exact edition set. */
const foldMemo = new Map<string, FoldedControl>();

/**
 * Replay a set of opened control editions into current state. `ownerHex` is the
 * community's proven owner, verified against the id commitment when the
 * membership entry was accepted.
 *
 * Runs in up to two passes: the first resolves the Banlist (itself
 * roster-gated), and if any edition was authored by a banned npub the fold
 * re-runs with those excluded — a banned npub's authority actions are dropped
 * like every other event of theirs (CORD-04 §4). The first pass's Banlist stays
 * the final word: the owner is never bannable, so the anti-roster cannot be used
 * to erase itself.
 */
export function foldControlState(
  editions: ParsedEdition[],
  communityId: Uint8Array,
  ownerHex: string,
  priorHeads?: Map<string, EntityHead>,
  snapshotIds?: Set<string>,
  tracking = false,
  keys?: RolesV2Keys,
): FoldedControl {
  const cidHex = bytesToHex(communityId);
  const floorSig = priorHeads
    ? [...priorHeads.entries()]
        .map(([k, v]) => `${k}@${v.version}`)
        .sort()
        .join(",")
    : "";
  // snapshotIds is part of the key: attribution can change (a re-wrap arriving)
  // without the edition set changing, and must not serve a stale fold.
  const snapSig = snapshotIds ? [...snapshotIds].sort().join(",") : "";
  // Held channel keys open sealed private metadata (CORD-03 §2), so an
  // adopted channel rekey — or a key replaced at the same epoch — must not
  // serve the fold that couldn't open it. A digest, so no key sits in the memo.
  const keySig = (keys?.privateChannels ?? []).length
    ? bytesToHex(
        sha256(
          new TextEncoder().encode(
            keys!
              .privateChannels!.flatMap((ch) =>
                [ch, ...(ch.priors ?? [])].map(
                  (k) => `${bytesToHex(ch.id)}@${k.epoch}:${bytesToHex(k.key)}`,
                ),
              )
              .sort()
              .join(","),
          ),
        ),
      ).slice(0, 32)
    : "";
  const memoKey = `${cidHex}:${ownerHex}:${floorSig}:${snapSig}:${keySig}:${tracking ? "t" : ""}:${editions
    .map((e) => e.opened.rumorId)
    .sort()
    .join(",")}`;
  const hit = foldMemo.get(memoKey);
  if (hit) return hit;

  // A Community on Roles v2 (CORD-04 §2) folds by `@applesauce/concord`, whole:
  // the move changes who is authorized for every entity, not just the Roles,
  // so a mixed fold would have no single answer. The legacy Roster below stays
  // grimoire's own for every Community that never published `@everyone`.
  // A Refounded Community folds its current-epoch snapshot, as the legacy
  // fold's snapshot arm does: older epochs' fragments would anchor a chain
  // the compaction left dangling, seat a stale head and report it incomplete
  // on every sweep (CORD-06 §3).
  const v2 = foldRolesV2(
    snapshotIds ? snapshotPerEntity(editions, snapshotIds) : editions,
    communityId,
    ownerHex,
    tracking,
    keys,
  );
  if (v2) {
    for (const k of foldMemo.keys())
      if (k.startsWith(`${cidHex}:`)) foldMemo.delete(k);
    foldMemo.set(memoKey, v2);
    return v2;
  }

  const first = foldOnce(
    editions,
    communityId,
    ownerHex,
    priorHeads,
    snapshotIds,
  );
  // The owner is "supreme and unremovable" (CORD-04 §2), so a Banlist naming
  // them is honored for everyone it validly names and inert as to them. The
  // filter belongs HERE, on the set every reader consumes, not in each reader:
  // "every honest client drops every event from a banned npub" (§4) is applied
  // by the chat fold, the guestbook and the member list alike, and a rule only
  // some of them apply is one an authorized BAN holder can use to silence the
  // owner in every member's client while the fold still honors their authority.
  const banned = new Set([...first.banned].filter((pk) => pk !== ownerHex));
  let result: FoldedControl =
    banned.size === first.banned.size ? first : { ...first, banned };
  if (banned.size > 0 && editions.some((e) => banned.has(e.author))) {
    // Pass 1 stays authoritative for `incomplete`: pass 2 drops banned authors'
    // editions by SEMANTICS (CORD-04 §4), not data loss — a gap it introduces
    // must not read as "plane unserved".
    result = {
      ...foldOnce(
        editions.filter((e) => !banned.has(e.author)),
        communityId,
        ownerHex,
        floorsWithout(priorHeads, editions, banned),
        snapshotIds,
      ),
      banned,
      bannedAt: first.bannedAt,
      incomplete: first.incomplete,
    };
  }

  // Single entry per community so the memo doesn't grow unbounded.
  for (const k of foldMemo.keys())
    if (k.startsWith(`${cidHex}:`)) foldMemo.delete(k);
  foldMemo.set(memoKey, result);
  return result;
}

/**
 * The first half of a fold: group the editions, order each entity's
 * candidates, and settle the Roster (the owner-rooted fixpoint). Everything
 * gated is judged against what this returns.
 *
 * Its own function because the Banlist asks for it more than once: an edition
 * there is judged on the Roster as it stands WITHOUT the editions of the
 * members its own chain already banned (see the Banlist step).
 */
function foldRoster(
  editions: ParsedEdition[],
  communityId: Uint8Array,
  ownerHex: string,
  priorHeads?: Map<string, EntityHead>,
  snapshotIds?: Set<string>,
) {
  // 1. Group by (vsk, entity).
  const byVsk = new Map<string, Map<string, ParsedEdition[]>>();
  for (const p of editions) {
    let m = byVsk.get(p.vsk);
    if (!m) byVsk.set(p.vsk, (m = new Map()));
    pushEdition(m, bytesToHex(p.entityId), p);
  }

  const heads = new Map<string, EntityHead>();
  const gapHeld = new Set<string>();
  /** Ordered head candidates per entity of one vsk (floored per prior head). */
  const candidatesOf = (
    vsk: string,
    tiebreak?: (p: ParsedEdition) => Uint8Array,
  ): Map<string, ParsedEdition[]> => {
    const out = new Map<string, ParsedEdition[]>();
    for (const [eid, list] of byVsk.get(vsk) ??
      new Map<string, ParsedEdition[]>()) {
      // Current-epoch subset: when any edition of this entity arrived under the
      // current control group, the chain walk anchors there — an entity never
      // re-wrapped keeps full-set semantics.
      const snap = snapshotIds
        ? list.filter((p: ParsedEdition) =>
            snapshotIds.has(bytesToHex(p.rumorId)),
          )
        : [];
      out.set(
        eid,
        headCandidates(
          list,
          priorHeads?.get(eid),
          snap.length > 0 ? snap : undefined,
          () => gapHeld.add(eid),
          tiebreak,
        ),
      );
    }
    return out;
  };

  // 2. Roster (owner-rooted fixpoint) — resolved before any gated entity.
  const roleCandidates = new Map<
    string,
    Array<{ role: Role; author: string; parsed: ParsedEdition }>
  >();
  for (const [eid, candidates] of candidatesOf(VSK_ROLE)) {
    const parsed = candidates
      .map((p) => ({
        role: roleFromJSON(p.content),
        author: p.author,
        parsed: p,
      }))
      // The entity coordinate must be the role's own id (anti-spoofing).
      .filter((c): c is { role: Role; author: string; parsed: ParsedEdition } =>
        Boolean(c.role && bytesToHex(hex32(c.role.roleId)) === eid),
      );
    if (parsed.length > 0) roleCandidates.set(eid, parsed);
  }
  const grantCandidates = new Map<
    string,
    Array<{ grant: MemberGrant; author: string; parsed: ParsedEdition }>
  >();
  for (const [eid, candidates] of candidatesOf(VSK_GRANT)) {
    const parsed = candidates
      .map((p) => ({
        grant: grantFromJSON(p.content),
        author: p.author,
        parsed: p,
      }))
      // The coordinate must be the member's grant locator (anti-spoofing).
      .filter(
        (
          c,
        ): c is { grant: MemberGrant; author: string; parsed: ParsedEdition } =>
          Boolean(
            c.grant &&
            bytesToHex(grantLocator(communityId, hex32(c.grant.member))) ===
              eid,
          ),
      );
    if (parsed.length > 0) grantCandidates.set(eid, parsed);
  }
  const roster = authorizeDelegation(
    roleCandidates,
    grantCandidates,
    communityId,
    ownerHex,
    heads,
  );
  return { byVsk, heads, gapHeld, candidatesOf, roster };
}

function foldOnce(
  editions: ParsedEdition[],
  communityId: Uint8Array,
  ownerHex: string,
  priorHeads?: Map<string, EntityHead>,
  snapshotIds?: Set<string>,
): FoldedControl {
  const cidHex = bytesToHex(communityId);
  const { byVsk, heads, gapHeld, candidatesOf, roster } = foldRoster(
    editions,
    communityId,
    ownerHex,
    priorHeads,
    snapshotIds,
  );

  // The `vac` authority-citation check (CORD-04 §5). A non-owner authority
  // action MUST cite the exact Grant it acts under, pinned by (eid, version,
  // hash); a verifier honors it only once it holds that Grant at >= the cited
  // version with a MATCHING hash. "Synced AT LEAST that Grant" means a LATER
  // head passes — an exact-version index would drop an edition whose cited
  // version has since been superseded, and compaction re-wraps only each
  // entity's head, so after a Refounding every edition citing a superseded
  // version would fall out of the fold. That loses a community's name, or its
  // admins, on rotation.
  const citationOk = (p: ParsedEdition): boolean =>
    citationSatisfied({ heads, ownerHex }, communityId, p.author, p.authority);

  // 3. Metadata (vsk 0): the community's own entity + an authorized actor.
  let metadata: CommunityMetadata | undefined;
  {
    const candidates = candidatesOf(VSK_METADATA).get(cidHex) ?? [];
    const head = pickHead(candidates, heads, (p) => {
      if (
        !isAuthorized(roster, p.author, ownerHex, Permissions.MANAGE_METADATA)
      ) {
        return false;
      }
      if (!citationOk(p)) return false;
      try {
        const parsed = JSON.parse(p.content) as CommunityMetadata;
        // The protocol caps are read-side rules too (CORD-02 §6): an oversize
        // name/description is malformed, not merely impolite.
        if (
          typeof parsed.name !== "string" ||
          utf8Len(parsed.name) > NAME_MAX_BYTES
        ) {
          return false;
        }
        if (
          parsed.description !== undefined &&
          (typeof parsed.description !== "string" ||
            utf8Len(parsed.description) > DESCRIPTION_MAX_BYTES)
        ) {
          return false;
        }
        return true;
      } catch {
        return false;
      }
    });
    if (head) {
      const parsed = JSON.parse(head.content) as CommunityMetadata;
      metadata = {
        ...parsed,
        relays: capRelays(Array.isArray(parsed.relays) ? parsed.relays : []),
        icon: isImagePointer(parsed.icon) ? parsed.icon : undefined,
        banner: isImagePointer(parsed.banner) ? parsed.banner : undefined,
      };
    }
  }

  // 4. Channels (vsk 2), each gated by MANAGE_CHANNELS.
  const channels = new Map<string, FoldedChannel>();
  for (const [eid, candidates] of candidatesOf(VSK_CHANNEL)) {
    const channelGate = (p: ParsedEdition): boolean => {
      if (
        !isAuthorized(roster, p.author, ownerHex, Permissions.MANAGE_CHANNELS)
      ) {
        return false;
      }
      if (!citationOk(p)) return false;
      try {
        const meta = JSON.parse(p.content) as ChannelMetadata;
        // An over-long name is cut, not refused (CORD-03 §2: "A reader cuts
        // a `name` past 64 bytes to the last whole character within 64").
        return typeof meta.name === "string" && meta.name.length > 0;
      } catch {
        return false;
      }
    };
    const head = pickHead(candidates, heads, channelGate);
    if (!head) continue;
    const meta = JSON.parse(head.content) as ChannelMetadata;
    // CORD-03 §2: "Deletion is terminal: the id is never reused, clients drop
    // the Channel from display and may discard its keys." Terminal means the
    // HEAD cannot lift it — an authorized, correctly-chained edition clearing
    // the flag is ignored as to deletion (everything else in it still folds).
    //
    // The key-discard permission is what makes this load-bearing rather than
    // cosmetic: members who honored it can never read a resurrected private
    // channel, members who ignored it can, and no rotation heals the split.
    // Gated by the SAME predicate the head was picked with — an unauthorized
    // author's tombstone is not a deletion, or anyone could erase a channel.
    const everDeleted = candidates.some((p) => {
      if (!channelGate(p)) return false;
      try {
        return (JSON.parse(p.content) as ChannelMetadata).deleted === true;
      } catch {
        return false;
      }
    });
    const name = cutUtf8(meta.name);
    channels.set(eid, {
      channelIdHex: eid,
      name,
      isPrivate: meta.private === true,
      deleted: meta.deleted === true || everDeleted,
      metadata: { ...meta, name, ...(everDeleted ? { deleted: true } : {}) },
    });
  }

  // 5. Banlist (vsk 4): the one anti-roster; unauthorized head → empty.
  const banned = new Set<string>();
  const bannedAt = new Map<string, number>();
  {
    const eid = bytesToHex(banlistLocator(communityId));
    /**
     * The edition's list, or undefined when its content isn't an array of
     * strings — then it is no Banlist edition at all (CORD-04 §4, §1): never a
     * head, so it never reads as an empty list and the fold falls to what
     * stood before it, rather than lifting every ban on a malformed write.
     */
    const banlistOf = (p: ParsedEdition): string[] | undefined => {
      try {
        const list: unknown = JSON.parse(p.content);
        return Array.isArray(list) &&
          list.every((e): e is string => typeof e === "string")
          ? list
          : undefined;
      } catch {
        return undefined;
      }
    };
    /** The Roster an edition is judged on, and the Grant heads it may cite. */
    interface Standing {
      roster: CommunityRoles;
      heads: Map<string, EntityHead>;
    }
    const asFolded: Standing = { roster, heads };
    const banlistGate = (p: ParsedEdition, on: Standing): boolean =>
      isAuthorized(on.roster, p.author, ownerHex, Permissions.BAN) &&
      citationSatisfied(
        { heads: on.heads, ownerHex },
        communityId,
        p.author,
        p.authority,
      ) &&
      banlistOf(p) !== undefined;
    /**
     * The entries of a gated edition that STAND (CORD-04 §4): each only if its
     * signer may ban that member — holding BAN (the gate) and strictly
     * outranking them in the roster as it stands, so a moderator's list bans
     * the members beneath them and nobody else; the owner is never one. An
     * entry the signer cannot ban is skipped, never fatal to the edition, and a
     * reader keeps the first 500 that stand. Judged against THIS pass's roster:
     * pass 1's Banlist stays the final word (`foldControlState`).
     */
    const standingEntries = (p: ParsedEdition, on: Standing): string[] => {
      const out: string[] = [];
      for (const pk of banlistOf(p) ?? []) {
        if (!/^[0-9a-f]{64}$/i.test(pk)) continue;
        const k = pk.toLowerCase();
        if (k === ownerHex) continue;
        if (!outranksMember(on.roster, p.author, ownerHex, k)) continue;
        out.push(k);
        if (out.length >= MAX_BANLIST_ENTRIES) break;
      }
      return out;
    };

    /**
     * Equal-version siblings "converge … authority first, then the lower
     * rumor id" (CORD-04 §1): the owner, then the lowest Role rank, and an
     * edition that would not pass the gate at all last. The id alone is
     * grindable, and here that mattered: a member the owner banned at
     * version N published their own version N with a lower id and an empty
     * list, and the id seated it.
     */
    const siblingKeys = new Map<ParsedEdition, string>();
    const siblingKey = (p: ParsedEdition): string => {
      const known = siblingKeys.get(p);
      if (known !== undefined) return known;
      const rank = !banlistGate(p, asFolded)
        ? 0xffffffff
        : p.author === ownerHex
          ? 0
          : Math.min(
              highestPosition(roster, p.author) ?? 0xfffffffe,
              0xfffffffe,
            );
      const key = rank.toString(16).padStart(8, "0") + bytesToHex(p.rumorId);
      siblingKeys.set(p, key);
      return key;
    };
    const authorityFirst = (p: ParsedEdition): Uint8Array =>
      hexToBytes(siblingKey(p));
    // "0" "parses but never anchors a chain" (§1): it is no Banlist edition
    // a reader can start from, and nothing above genesis links to it.
    const candidates = (
      candidatesOf(VSK_BANLIST, authorityFirst).get(eid) ?? []
    ).filter((c) => c.version > 0n);

    /**
     * "Every honest client drops every event a banned npub publishes — …, or
     * a new authority action" (CORD-04 §4). So a non-owner edition is judged
     * on the Roster as it stands WITHOUT what the members on its held Banlist
     * signed: otherwise a banned moderator mints a Role, hands it to a second
     * key, and that key lifts the ban for them. The owner needs no Roster.
     *
     * One Roster fold per distinct set of banned Roster authors. A plane can
     * be filled with Banlist editions by anyone holding the staff key, so
     * the number is bounded (`force` is for the one the final list needs);
     * past the bound a non-owner edition's authority is not established and
     * it does not head.
     */
    const rosterAuthors = new Set<string>();
    for (const vsk of [VSK_ROLE, VSK_GRANT]) {
      for (const list of byVsk.get(vsk)?.values() ?? []) {
        for (const e of list) rosterAuthors.add(e.author);
      }
    }
    const withoutBanned = new Map<string, Standing>();
    const standingWithout = (
      held: ReadonlySet<string> | undefined,
      force = false,
    ): Standing | undefined => {
      const gone = [...(held ?? [])].filter((pk) => rosterAuthors.has(pk));
      if (gone.length === 0) return asFolded;
      const key = gone.sort().join(",");
      const known = withoutBanned.get(key);
      if (known) return known;
      if (!force && withoutBanned.size >= MAX_BANLIST_ROSTERS) return undefined;
      const out = new Set(gone);
      const stage = foldRoster(
        editions.filter((e) => !out.has(e.author)),
        communityId,
        ownerHex,
        floorsWithout(priorHeads, editions, out),
        snapshotIds,
      );
      const standing = { roster: stage.roster, heads: stage.heads };
      withoutBanned.set(key, standing);
      return standing;
    };
    /** Admit `p` on the list `held` before it; returns its standing entries. */
    const admit = (
      p: ParsedEdition,
      held: ReadonlySet<string> | undefined,
    ): string[] | undefined => {
      if (p.author === ownerHex) {
        return banlistGate(p, asFolded)
          ? standingEntries(p, asFolded)
          : undefined;
      }
      // "A member already on the held Banlist heads it only on a sealed
      // standing" (§4), and a legacy Community has none (Tenure is Roles
      // v2), so there: never.
      if (held?.has(p.author)) return undefined;
      const on = standingWithout(held);
      return on && banlistGate(p, on) ? standingEntries(p, on) : undefined;
    };

    const linkKey = (version: bigint, hash: Uint8Array) =>
      `${version}:${bytesToHex(hash)}`;
    const sameHash = (x: Uint8Array, y: Uint8Array) =>
      bytesToHex(x) === bytesToHex(y);
    const oldestFirst = (list: Iterable<ParsedEdition>) =>
      [...list].sort((x, y) =>
        x.version < y.version ? -1 : x.version > y.version ? 1 : 0,
      );
    /** An edition that may head → its entries that stand. */
    const admitted = new Map<ParsedEdition, string[]>();
    let head: ParsedEdition | undefined;
    const compacted =
      !!snapshotIds &&
      (byVsk.get(VSK_BANLIST)?.get(eid) ?? []).some((p) =>
        snapshotIds.has(bytesToHex(p.rumorId)),
      );

    if (!compacted) {
      /**
       * The chain walk (CORD-04 §1): "from the edition a client holds (or
       * the genesis), it follows every `prev` link upward, through every
       * sibling and through editions the Roster refuses, … and takes the
       * highest version that walk reaches whose signer the Roster admits."
       *
       * An edition the walk does not reach is not a candidate at all. That
       * is what stops a banned member's edition with a made-up `prev` from
       * being seated when the fold falls through a refused head.
       *
       * The walk starts at the edition this reader settled on, or, holding
       * none, at the lowest version served. A settled edition that is not
       * served is not judged past: "only the owner … moves the entity on,
       * and the client refetches".
       */
      const floor = priorHeads?.get(eid);
      let anchors: ParsedEdition[];
      if (floor) {
        const atFloor = candidates.filter((c) => c.version === floor.version);
        if (atFloor.some((c) => sameHash(c.selfHash, floor.hash))) {
          anchors = atFloor;
        } else {
          const past = candidates.filter(
            (c) =>
              c.version === floor.version ||
              (c.version === floor.version + 1n &&
                c.prevHash !== undefined &&
                sameHash(c.prevHash, floor.hash)),
          );
          anchors = past.filter((c) => c.author === ownerHex);
          if (anchors.length < past.length) gapHeld.add(eid);
        }
      } else {
        let lowest: bigint | undefined;
        for (const c of candidates) {
          if (lowest === undefined || c.version < lowest) lowest = c.version;
        }
        anchors = candidates.filter((c) => c.version === lowest);
      }
      const children = new Map<string, ParsedEdition[]>();
      for (const c of candidates) {
        if (c.prevHash === undefined) continue;
        pushEdition(children, linkKey(c.version - 1n, c.prevHash), c);
      }
      const reached = new Set(anchors);
      const queue = [...anchors];
      while (queue.length > 0) {
        const p = queue.pop()!;
        for (const c of children.get(linkKey(p.version, p.selfHash)) ?? []) {
          if (reached.has(c)) continue;
          reached.add(c);
          queue.push(c);
        }
      }
      /**
       * Oldest version first, each judged on the list the versions beneath
       * it left: the entries of the newest version below that seated
       * anyone. Siblings of one version are judged together and the best by
       * authority is that version's seat, so a banned member's branch off a
       * sibling of the edition that banned them goes nowhere: by the next
       * version they are on the held list whatever branch they build on.
       */
      const walk = oldestFirst(reached);
      let held: ReadonlySet<string> = new Set();
      for (let i = 0; i < walk.length;) {
        const version = walk[i].version;
        let seat: ParsedEdition | undefined;
        for (; i < walk.length && walk[i].version === version; i++) {
          const p = walk[i];
          const entries = admit(p, held);
          if (!entries) continue;
          admitted.set(p, entries);
          if (!seat || siblingKey(p) < siblingKey(seat)) seat = p;
        }
        if (seat) {
          head = seat;
          held = new Set(admitted.get(seat));
        }
      }
      if (head) {
        heads.set(eid, { version: head.version, hash: head.selfHash });
      }
    } else {
      /**
       * The compaction arm (CORD-04 §1 "Folding across a Refounding"): a
       * compacted head's `prev` names an edition nobody re-wrapped, so there
       * is no chain to walk and the highest authority-verified head is the
       * baseline. Here the held Banlist is only what an edition's own
       * `prev` links show stood before it; an edition whose predecessor is
       * not held is judged on authority alone, as the fresh joiner §1
       * describes. Judging it against some older list instead would let a
       * relay re-serving a lifted ban unseat the moderator who heads the
       * list today, and the two cannot be told apart from the plane.
       */
      const leaves = new Map<string, Set<string>>();
      for (const p of oldestFirst(candidates)) {
        const held =
          p.prevHash !== undefined
            ? leaves.get(linkKey(p.version - 1n, p.prevHash))
            : undefined;
        const entries = admit(p, held);
        if (entries) admitted.set(p, entries);
        // A refused edition still links: the list beneath it carries on.
        const left = entries ?? (held ? [...held] : undefined);
        if (!left) continue;
        const key = linkKey(p.version, p.selfHash);
        let into = leaves.get(key);
        if (!into) leaves.set(key, (into = new Set()));
        for (const k of left) into.add(k);
      }
      head = pickHead(candidates, heads, (p) => admitted.has(p));
    }
    for (const k of (head && admitted.get(head)) ?? []) banned.add(k);

    // Ban history: the newest edition that may head whose entry for each
    // npub STOOD, so a forged banlist can't backdate-suppress a legit member,
    // nor a moderator their superior. `bannedAt` hides every Join dated
    // before it, so it is read off the Roster the final list leaves: a banned
    // member's editions are dropped (§4), and so is the authority of anyone
    // they seated.
    const final = standingWithout(banned, true);
    for (const p of admitted.keys()) {
      if (banned.has(p.author)) continue;
      const on = p.author === ownerHex ? asFolded : final;
      if (!on || !banlistGate(p, on)) continue;
      for (const k of standingEntries(p, on)) {
        const prev = bannedAt.get(k);
        if (prev === undefined || p.createdAt > prev)
          bannedAt.set(k, p.createdAt);
      }
    }
  }

  // 6. Pin Lists (vsk 11), one per Channel, gated by PIN_MESSAGES in that
  //    Channel's scope. The entity's coordinate is derived from
  //    (community_id, channel_id), so the Channel is recovered by matching the
  //    locator of each folded Channel — an edition at a coordinate no Channel
  //    of ours derives is not addressable here and is ignored.
  const pins = new Map<string, string>();
  {
    const byLocator = new Map<string, string>();
    for (const channelIdHex of channels.keys()) {
      try {
        byLocator.set(
          bytesToHex(pinsLocator(communityId, hexToBytes(channelIdHex))),
          channelIdHex,
        );
      } catch {
        // A channel id that isn't 32 bytes has no coordinate to match.
      }
    }
    for (const [eid, candidates] of candidatesOf(VSK_PINS)) {
      const channelIdHex = byLocator.get(eid);
      if (!channelIdHex) continue;
      const head = pickHead(candidates, heads, (p) => {
        if (
          !isAuthorizedIn(
            roster,
            p.author,
            ownerHex,
            channelIdHex,
            Permissions.PIN_MESSAGES,
          )
        ) {
          return false;
        }
        return citationOk(p);
      });
      if (head) pins.set(channelIdHex, head.content);
    }
  }

  // 7. Invite Registries (vsk 8), one per CREATOR, gated by CREATE_INVITE.
  //
  //    The coordinate binds to the creator, so the eid must be the one the
  //    ACTOR's own npub derives — that is what stops a `CREATE_INVITE` holder
  //    publishing links into somebody else's Registry, which the fold would
  //    otherwise attribute to its owner.
  const inviteLinks = new Map<string, string[]>();
  for (const [eid, candidates] of candidatesOf(VSK_INVITE_REGISTRY)) {
    const head = pickHead(candidates, heads, (p) => {
      if (
        !isAuthorized(roster, p.author, ownerHex, Permissions.CREATE_INVITE)
      ) {
        return false;
      }
      if (!citationOk(p)) return false;
      let mine: string;
      try {
        mine = bytesToHex(inviteLinksLocator(communityId, hex32(p.author)));
      } catch {
        return false;
      }
      if (mine !== eid) return false;
      try {
        return Array.isArray(JSON.parse(p.content));
      } catch {
        return false;
      }
    });
    if (!head) continue;
    const signers = (JSON.parse(head.content) as unknown[]).filter(
      (v): v is string => typeof v === "string" && /^[0-9a-f]{64}$/i.test(v),
    );
    if (signers.length > 0) {
      inviteLinks.set(
        head.author,
        signers.map((s) => s.toLowerCase()),
      );
    }
  }

  // Data-availability roll-up: gap-held entities, plus floored entities with
  // ZERO served editions this fold. A floored entity whose editions were served
  // but authority-rejected is NOT flagged — that's a deliberate drop (a stripped
  // role, a banned author's edition, CORD-04 §4).
  const servedEids = new Set<string>();
  for (const m of byVsk.values())
    for (const eid of m.keys()) servedEids.add(eid);
  const incomplete = [...gapHeld];
  for (const eid of priorHeads?.keys() ?? []) {
    if (!servedEids.has(eid) && !gapHeld.has(eid)) incomplete.push(eid);
  }

  return {
    roster,
    ownerHex,
    metadata,
    channels,
    pins,
    inviteLinks,
    banned,
    bannedAt,
    heads,
    incomplete,
  };
}
