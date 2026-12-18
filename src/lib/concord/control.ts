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
 * tiebreak orders siblings; the gate decides.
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
): ParsedEdition[] {
  const ordered: ParsedEdition[] = [];
  const seenRumors = new Set<string>();
  let gapped = false;

  if (snapshot) {
    // Compaction-era arm. Snapshot presence selects the ARM; version selects
    // the HEAD — over ALL editions, not the subset. Honest paths are identical
    // (the compacted head is >= every readable old-epoch edition), but bounding
    // the bootstrap to the subset would let colluding relays serve only a stale
    // re-wrap and outrank a higher true head sitting in our own store.
    const idx = bootstrapHead(
      editions.map(toFoldEdition),
      floor?.version ?? 0n,
    );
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
    const folds: Edition[] = editions.map(toFoldEdition);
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
      return bytesToHex(a.rumorId) < bytesToHex(b.rumorId) ? -1 : 1;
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

/** Fold-once memo, keyed on the community + the exact edition set. */
const foldMemo = new Map<string, FoldedControl>();

/**
 * Replay a set of opened control editions into current state. `ownerHex` is the
 * community's proven owner, verified against the id commitment when the
 * membership entry was accepted.
 *
 * The legacy Roster folds the Banlist first (`foldBanlist`, itself judged on
 * the Roster) and everything else from the editions the banned members did
 * not sign — a banned npub's authority actions are dropped like every other
 * event of theirs (CORD-04 §4). The owner is never bannable, so the
 * anti-roster cannot be used to erase itself.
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

  const result = foldLegacy(
    editions,
    communityId,
    ownerHex,
    priorHeads,
    snapshotIds,
  );

  // Single entry per community so the memo doesn't grow unbounded.
  for (const k of foldMemo.keys())
    if (k.startsWith(`${cidHex}:`)) foldMemo.delete(k);
  foldMemo.set(memoKey, result);
  return result;
}

/** vsk → entity id → that entity's editions. */
type EditionsByEntity = Map<string, Map<string, ParsedEdition[]>>;

function groupByEntity(editions: ParsedEdition[]): EditionsByEntity {
  const byVsk: EditionsByEntity = new Map();
  for (const p of editions) {
    let m = byVsk.get(p.vsk);
    if (!m) byVsk.set(p.vsk, (m = new Map()));
    pushEdition(m, bytesToHex(p.entityId), p);
  }
  return byVsk;
}

/** Ordered head candidates per entity of one vsk (floored per prior head). */
function candidateLists(
  byVsk: EditionsByEntity,
  vsk: string,
  floors: Map<string, EntityHead> | undefined,
  snapshotIds: Set<string> | undefined,
  onGap: (eid: string) => void,
): Map<string, ParsedEdition[]> {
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
        floors?.get(eid),
        snap.length > 0 ? snap : undefined,
        () => onGap(eid),
      ),
    );
  }
  return out;
}

/**
 * The floors a fold keeps once `gone` authors' editions are taken out of it.
 *
 * "A ban … takes its target's editions out of the chain, …, the settled one
 * included, so the client reads the entity as a reader holding no floor
 * would, falling back to whatever stood before them" (CORD-04 §1). An entity
 * whose settled edition one of them signed therefore loses its floor; left in
 * place, the floor would hold the entity at an edition that is no longer
 * there, the fold would seat nothing, and a reader that had synced further
 * would disagree with a fresh one.
 *
 * Whoever ELSE signed the same bytes does not keep the floor. An unmarked
 * hash names content alone, so anyone holding the staff key can re-sign a
 * copy of the settled edition, and "a copy … proves nothing about the
 * edition it copies" (§1): were a copy enough, one from a key with no rank
 * would pin the entity at an edition nobody admitted signed. A copy whose
 * signer the Roster does admit is seated by the fold without any floor.
 */
function floorsWithout(
  priorHeads: Map<string, EntityHead> | undefined,
  editions: ParsedEdition[],
  gone: ReadonlySet<string>,
): Map<string, EntityHead> | undefined {
  if (!priorHeads || priorHeads.size === 0 || gone.size === 0) {
    return priorHeads;
  }
  let out: Map<string, EntityHead> | undefined;
  for (const e of editions) {
    if (!gone.has(e.author)) continue;
    const eid = bytesToHex(e.entityId);
    const floor = priorHeads.get(eid);
    if (
      !floor ||
      floor.version !== e.version ||
      bytesToHex(floor.hash) !== bytesToHex(e.selfHash)
    ) {
      continue;
    }
    (out ??= new Map(priorHeads)).delete(eid);
  }
  return out ?? priorHeads;
}

/** A settled Roster, and the Role/Grant heads a citation resolves against. */
interface RosterStage {
  roster: CommunityRoles;
  heads: Map<string, EntityHead>;
  gapHeld: Set<string>;
}

/**
 * Settle the Roster (the owner-rooted fixpoint) from one set of Role and Grant
 * editions. Its own function because the Banlist asks for it once per list it
 * judges an edition against (`foldBanlist`), and the rest of the fold then
 * stands on the one the final list leaves.
 */
function settleRoster(
  editions: ParsedEdition[],
  communityId: Uint8Array,
  ownerHex: string,
  floors: Map<string, EntityHead> | undefined,
  snapshotIds: Set<string> | undefined,
): RosterStage {
  const byVsk = groupByEntity(editions);
  const heads = new Map<string, EntityHead>();
  const gapHeld = new Set<string>();
  const candidatesOf = (vsk: string) =>
    candidateLists(byVsk, vsk, floors, snapshotIds, (eid) => gapHeld.add(eid));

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
  return { roster, heads, gapHeld };
}

/** What the Banlist folds to. */
interface FoldedBanlist {
  banned: Set<string>;
  bannedAt: Map<string, number>;
  head?: ParsedEdition;
  /** The served editions don't account for the settled one: re-read the plane. */
  gap: boolean;
}

/**
 * Fold the Banlist (vsk 4, CORD-04 §4), the one anti-roster.
 *
 * It used to be one more gated entity: the newest edition any BAN holder
 * signed, falling through the ones the gate refused. That seated a banned
 * moderator's own lift, and three attempts to patch a held-list check onto it
 * each left a way round (docs/concord-compliance.md, "Plan item 3 outcome"),
 * because the fall-through has no list an edition is judged against: either
 * the edition's own `prev` names it, which its author picks, or the versions
 * beneath it do, and then the order of the fall-through means nothing. So the
 * Banlist is folded the way §1 and §3 describe a chain.
 *
 * **The replay.** Versions oldest first, "replayed from the oldest version a
 * reader holds, below its floor included, so a reader that settled on a
 * version long ago judges it as a reader that never held it does" (§3). Each
 * version is judged on the list "the newest version the Roster admits below
 * it left" — the HELD list — and "never … on what its own `prev` names alone:
 * its author picks that, and could name a branch where nothing stood":
 *
 *   - the owner's edition stands, on no Roster at all;
 *   - "a member already on the held Banlist heads it only on a sealed
 *     standing" (§4), and a legacy Community has none (Tenure is Roles v2), so
 *     there: never;
 *   - anyone else is judged on the Roster as it stands WITHOUT what the held
 *     list's members signed — "every honest client drops every event a banned
 *     npub publishes — …, or a new authority action" (§4) — or a banned
 *     moderator mints a Role, hands it to a second key, and that key lifts the
 *     ban for them. One Roster per distinct set of banned Roster authors,
 *     memoized and NOT capped: a cap is a number a moderator can spend before
 *     they are banned, after which the fold stops honoring bans. Those
 *     Rosters are settled holding no floor, so this reader's verdicts are the
 *     ones a fresh reader reaches.
 *
 * Fork siblings are judged together and the version's seat is the best "by
 * authority first, then the lower rumor id" (§1), so an id ground beneath the
 * banning edition seats nothing, and a branch built off a losing sibling is
 * still judged on the list the seat left.
 *
 * **The head** is the highest version the replay admits. `prev` links are
 * not consulted: every edition the §1 link walk was there to keep out (a
 * made-up `prev`, a branch off a sibling) is one the replay already refuses,
 * and the walk needs a place to start that nobody else chooses. On a plane
 * that begins at a compacted head (§1 "Folding across a Refounding") there is
 * none: one edition at a lower version, from a key with no rank at all, was
 * the lowest served and stranded the whole list, and the banned moderator's
 * own was the lowest wrapped in the current epoch. What it costs is in the
 * ledger: an edition from a BAN holder in good standing is seated even when
 * the editions between it and the rest were never served.
 *
 * A gap in versions is not a clean slate either. A member named on the
 * newest admitted list beneath their edition is on the held list, however
 * many versions lie between: a banned moderator's made-up `prev` above their
 * ban and a once-banned moderator's edition above a lift this reader was
 * never served look the same on the plane, and only one reading keeps a ban.
 *
 * A reader that cannot see the edition it settled on judges nothing past it:
 * "only the owner, who acts whatever the rank, moves the entity on, and the
 * client refetches" (§1).
 */
function foldBanlist(
  served: ParsedEdition[],
  communityId: Uint8Array,
  ownerHex: string,
  floor: EntityHead | undefined,
  snapshotIds: Set<string> | undefined,
  /** The Roster settled without what these members signed. */
  rosterWithout: (gone: ReadonlySet<string>) => RosterStage,
): FoldedBanlist {
  const hexOf = bytesToHex;
  const before = (
    a: { rank: number; id: string },
    b: { rank: number; id: string },
  ) => a.rank < b.rank || (a.rank === b.rank && a.id < b.id);

  // The editions. One whose content isn't an array of strings "is no Banlist
  // edition" (§4): "never a head and links nothing" (§1), so it never reads as
  // an empty list. Version 0 "parses but never anchors a chain" (§1). A
  // compaction re-wrap carries the same rumor: one candidacy per rumor.
  const lists = new Map<ParsedEdition, string[]>();
  const seenRumors = new Set<string>();
  for (const p of served) {
    if (p.version <= 0n) continue;
    const id = hexOf(p.rumorId);
    if (seenRumors.has(id)) continue;
    seenRumors.add(id);
    try {
      const list: unknown = JSON.parse(p.content);
      if (
        Array.isArray(list) &&
        list.every((e): e is string => typeof e === "string")
      ) {
        lists.set(p, list);
      }
    } catch {
      // Not a Banlist edition.
    }
  }
  const all = [...lists.keys()].sort((a, b) =>
    a.version < b.version ? -1 : a.version > b.version ? 1 : 0,
  );

  const compacted =
    snapshotIds !== undefined &&
    all.some((p) => snapshotIds.has(hexOf(p.rumorId)));

  /**
   * The entries of an edition that STAND (§4): each only if its signer may
   * ban that member, strictly outranking them on `roster`, so a moderator's
   * list bans the members beneath them and nobody else; the owner is never
   * one. An entry the signer cannot ban is skipped, never fatal to the
   * edition, and a reader keeps the first 500 that stand.
   */
  const standing = (p: ParsedEdition, roster: CommunityRoles): string[] => {
    const out: string[] = [];
    for (const pk of lists.get(p) ?? []) {
      if (!/^[0-9a-f]{64}$/i.test(pk)) continue;
      const k = pk.toLowerCase();
      if (k === ownerHex) continue;
      if (!outranksMember(roster, p.author, ownerHex, k)) continue;
      out.push(k);
      if (out.length >= MAX_BANLIST_ENTRIES) break;
    }
    return out;
  };
  /** May `p` head the list on this Roster? (BAN, and a cited Grant, §5.) */
  const holdsBan = (p: ParsedEdition, on: RosterStage): boolean =>
    isAuthorized(on.roster, p.author, ownerHex, Permissions.BAN) &&
    citationSatisfied(
      { heads: on.heads, ownerHex },
      communityId,
      p.author,
      p.authority,
    );

  // ── The replay ────────────────────────────────────────────────────────────
  interface Verdict {
    /** The entries that stood, on the Roster the edition was judged on. */
    entries: string[];
    /** Authority among fork siblings: the owner, then the lowest Role rank. */
    rank: number;
    id: string;
  }
  const admitted = new Map<ParsedEdition, Verdict>();
  /** Each version's seat: the editions whose list was the held one. */
  const seats: ParsedEdition[] = [];
  const noRoster = emptyRoles();
  let held: ReadonlySet<string> = new Set();
  for (let i = 0; i < all.length;) {
    const version = all[i].version;
    let on: RosterStage | undefined;
    let seat: ParsedEdition | undefined;
    for (; i < all.length && all[i].version === version; i++) {
      const p = all[i];
      let verdict: Verdict;
      if (p.author === ownerHex) {
        verdict = { entries: standing(p, noRoster), rank: -1, id: "" };
      } else {
        // A non-owner edition MUST cite (§5), which costs no Roster to check.
        if (held.has(p.author) || !p.authority) continue;
        on ??= rosterWithout(held);
        if (!holdsBan(p, on)) continue;
        verdict = {
          entries: standing(p, on.roster),
          rank: highestPosition(on.roster, p.author) ?? Number.MAX_SAFE_INTEGER,
          id: "",
        };
      }
      verdict.id = hexOf(p.rumorId);
      admitted.set(p, verdict);
      if (!seat || before(verdict, admitted.get(seat)!)) seat = p;
    }
    if (seat) {
      seats.push(seat);
      held = new Set(admitted.get(seat)!.entries);
    }
  }

  // ── The head ──────────────────────────────────────────────────────────────
  const sameHash = (x: Uint8Array | undefined, y: Uint8Array) =>
    x !== undefined && hexOf(x) === hexOf(y);
  /** The settled edition is not served: nothing is judged past it (§1). */
  const blind =
    floor !== undefined &&
    !all.some(
      (p) => p.version === floor.version && sameHash(p.selfHash, floor.hash),
    );
  // While blind, only from where the owner moved the entity on: their
  // edition at or above the settled version, and what the replay admits
  // above it (the list the owner left is in hand again).
  let from = 0n;
  if (floor && blind) {
    let moved: bigint | undefined;
    for (const p of all) {
      if (p.author !== ownerHex || p.version < floor.version) continue;
      if (moved === undefined || p.version < moved) moved = p.version;
    }
    from = moved ?? -1n;
  }
  let head: ParsedEdition | undefined;
  for (const p of from < 0n ? [] : all) {
    const verdict = admitted.get(p);
    if (!verdict) continue;
    if (blind && !(p.version > from || p.author === ownerHex)) continue;
    if (
      !head ||
      p.version > head.version ||
      (p.version === head.version && before(verdict, admitted.get(head)!))
    ) {
      head = p;
    }
  }
  // A head BELOW a settled edition that is served is not refused: this
  // reader then reads what a fresh one reads. Either a ban took the settled
  // edition out — "the settled one included, so the client reads the entity
  // as a reader holding no floor would" (§1) — or the Roster as it now stands
  // refuses it, and "the client lets it go for the predecessor". §1 asks for
  // more evidence in the second case (every Role and Grant settled on is
  // served too). Not asked for here, on purpose: the floor is session-only
  // and this fold reads the whole store, so a relay cannot withhold what the
  // floor was minted from, while anyone holding the staff key CAN fake a gap
  // with one dangling Grant edition — and the reader that then refused to
  // step down would read no Banlist at all.
  let gap = blind && !head;
  // A data-availability signal only, for a reader that tracks the chain
  // (behind a Refounding a dangling `prev` is the normal case): an edition
  // the replay admits, above the settled one, built on an edition that was
  // not served. What lies between may change who is on the held list, so
  // re-read the plane.
  if (floor && !compacted && !gap) {
    const served = new Set(all.map((p) => `${p.version}:${hexOf(p.selfHash)}`));
    gap = all.some(
      (p) =>
        p.version > floor.version &&
        p.version > 1n &&
        admitted.has(p) &&
        !(
          p.prevHash !== undefined &&
          served.has(`${p.version - 1n}:${hexOf(p.prevHash)}`)
        ),
    );
  }

  const banned = new Set(head ? admitted.get(head)!.entries : []);

  // Ban history, for dropping a Join that predates a member's ban. Only a
  // list that was HELD counts — a version's seat, or the head — so a losing
  // sibling records nothing; and each entry is read off the Roster the final
  // list leaves, so neither a banned member's edition nor one resting on
  // authority they handed out can date a ban. A forged far-future time would
  // otherwise hide a member who is not banned at all.
  const bannedAt = new Map<string, number>();
  const final = rosterWithout(banned);
  for (const p of new Set(head ? [...seats, head] : seats)) {
    if (banned.has(p.author)) continue;
    let entries = admitted.get(p)!.entries;
    if (p.author !== ownerHex) {
      if (!holdsBan(p, final)) continue;
      entries = entries.filter((k) =>
        outranksMember(final.roster, p.author, ownerHex, k),
      );
    }
    for (const k of entries) {
      const prev = bannedAt.get(k);
      if (prev === undefined || p.createdAt > prev)
        bannedAt.set(k, p.createdAt);
    }
  }
  return { banned, bannedAt, head, gap };
}

/**
 * The legacy Roster's fold (a Community that never published `@everyone`).
 *
 * The Banlist first: "every honest client drops every event a banned npub
 * publishes — …, or a new authority action" (CORD-04 §4), so everything else
 * folds from the editions the banned members did NOT sign, on the Roster
 * those leave. The owner is "supreme and unremovable" (§2) and is never an
 * entry: the filter belongs HERE, on the set every reader consumes — the chat
 * fold, the guestbook and the member list alike — not in each of them.
 */
function foldLegacy(
  editions: ParsedEdition[],
  communityId: Uint8Array,
  ownerHex: string,
  priorHeads?: Map<string, EntityHead>,
  snapshotIds?: Set<string>,
): FoldedControl {
  const cidHex = bytesToHex(communityId);
  const banEid = bytesToHex(banlistLocator(communityId));
  const byVskServed = groupByEntity(editions);

  // 1. The Roster (owner-rooted fixpoint), settled once per set of members
  //    whose editions are out of it. The Banlist is judged on these, and
  //    they hold NO floor: each version "acts on what the newest version the
  //    Roster admits below it left, replayed from the oldest version a reader
  //    holds, below its floor included, so a reader that settled on a version
  //    long ago judges it as a reader that never held it does" (CORD-04 §3).
  //    With the floors left in, a Grant this reader settled on, re-signed by
  //    an admin a since-banned member had seated, sat at an edition nothing
  //    admits, and its moderator's ban was refused for this reader alone.
  const rosterEditions = editions.filter(
    (e) => e.vsk === VSK_ROLE || e.vsk === VSK_GRANT,
  );
  const rosterAuthors = new Set(rosterEditions.map((e) => e.author));
  const rosters = new Map<string, RosterStage>();
  const rosterWithout = (gone: ReadonlySet<string>): RosterStage => {
    const out = [...gone].filter((pk) => rosterAuthors.has(pk)).sort();
    const key = out.join(",");
    let stage = rosters.get(key);
    if (!stage) {
      const outSet = new Set(out);
      stage = settleRoster(
        out.length > 0
          ? rosterEditions.filter((e) => !outSet.has(e.author))
          : rosterEditions,
        communityId,
        ownerHex,
        undefined,
        snapshotIds,
      );
      rosters.set(key, stage);
    }
    return stage;
  };

  // 2. The Banlist.
  const ban = foldBanlist(
    byVskServed.get(VSK_BANLIST)?.get(banEid) ?? [],
    communityId,
    ownerHex,
    priorHeads?.get(banEid),
    snapshotIds,
    rosterWithout,
  );

  // 3. Everything else, without what the banned members signed.
  const dropped = editions.some((e) => ban.banned.has(e.author));
  const byVsk = dropped
    ? groupByEntity(editions.filter((e) => !ban.banned.has(e.author)))
    : byVskServed;
  // This reader's own floors hold for what it renders, as they always did —
  // but for the ones on an edition a banned member signed (`floorsWithout`).
  const floors = floorsWithout(priorHeads, editions, ban.banned);
  const stage =
    floors === undefined || floors.size === 0
      ? rosterWithout(ban.banned)
      : settleRoster(
          dropped
            ? rosterEditions.filter((e) => !ban.banned.has(e.author))
            : rosterEditions,
          communityId,
          ownerHex,
          floors,
          snapshotIds,
        );
  const roster = stage.roster;
  const heads = new Map(stage.heads);
  const gapHeld = new Set(stage.gapHeld);
  const candidatesOf = (vsk: string) =>
    candidateLists(byVsk, vsk, floors, snapshotIds, (eid) => gapHeld.add(eid));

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

  // 5. Banlist (vsk 4): the one anti-roster, folded before everything else
  //    (`foldBanlist`), since what it bans decides which editions fold at all.
  const { banned, bannedAt } = ban;
  if (ban.head) {
    heads.set(bytesToHex(ban.head.entityId), {
      version: ban.head.version,
      hash: ban.head.selfHash,
    });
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
  // role, a banned author's edition, CORD-04 §4). Read off the editions AS
  // SERVED, banned authors' included: dropping those is semantics, not data
  // loss, and a gap it opens must not read as "plane unserved".
  const servedEids = new Set<string>();
  for (const m of byVskServed.values())
    for (const eid of m.keys()) servedEids.add(eid);
  let gaps = gapHeld;
  if (dropped) {
    gaps = new Set<string>();
    for (const vsk of byVskServed.keys()) {
      candidateLists(byVskServed, vsk, priorHeads, snapshotIds, (eid) =>
        gaps.add(eid),
      );
    }
  }
  gaps.delete(banEid);
  if (ban.gap) gaps.add(banEid);
  const incomplete = [...gaps];
  for (const eid of priorHeads?.keys() ?? []) {
    if (!servedEids.has(eid) && !gaps.has(eid)) incomplete.push(eid);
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
