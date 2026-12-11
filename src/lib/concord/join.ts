/**
 * Joining — the first thing grimoire WRITES about membership.
 *
 * Two publishes, in this order, because they have different consequences:
 *
 * 1. **The Community List** (CORD-02 §8) — the member's own vault, encrypted to
 *    themselves. This is what makes the membership survive a reload and reach
 *    their other devices and clients. Everything else is decoration; if this
 *    does not land, the join did not happen.
 * 2. **A Guestbook Join** (CORD-02 §5) — the member's own word that they are
 *    here, self-signed, echoing the invite's attribution when it carries one.
 *    Off-consensus by design: nothing in Control or Chat depends on it, so a
 *    failure here costs visibility in a members list, never access.
 *
 * Possession of the keys IS membership (CORD-02 §2). Neither publish grants
 * anything — the bundle already did.
 *
 * **The List is the member's only copy of their own channel keys**, and §8 is
 * blunt about what a careless writer costs them: dropping a field it does not
 * understand destroys that material on every device its holder owns, with no
 * later upgrade able to recover it. So every write here is a read-modify-write
 * over the newest copy of the fragment being rewritten, and every unknown field
 * rides through verbatim, at every level.
 */

import { bytesToHex } from "@/lib/concord/derive";
import type { ParsedEdition } from "@/lib/concord/edition";
import { KIND_JOIN_LEAVE, VSK_METADATA } from "@/lib/concord/kinds";
import {
  canonical32,
  canonicalSnapshotBytes,
  liveEntries,
  revOf,
  sortChannelsByIdBytes,
} from "@/lib/concord/community-list";
import type {
  CommunityList,
  CommunityListEntry,
  JoinMaterial,
} from "@/lib/concord/community-list";
import type { InviteBundle } from "@/lib/concord/invite";

// ── The genesis anchor (CORD-05 §1) ─────────────────────────────────────────

/**
 * Does this Control Plane, opened under an invite's keys, prove those keys are
 * the Community's?
 *
 * The `community_id` commits to the owner, never to the `community_root` —
 * deliberately, so access can rotate while identity holds still. So a bundle
 * pairing a real Community's `(community_id, owner, owner_salt)` with an
 * attacker-chosen root passes the owner proof and would seat the joiner on
 * planes only the attacker controls, while the client attests the real
 * founder. CORD-05 §1 therefore makes accepting authenticate the root: "a
 * client MUST verify that the owner's genesis metadata edition (`vsk 0`, its
 * `eid` the `community_id`) opens under the delivered keys. A forger can mint
 * no such edition: another Community's genesis carries the wrong `eid`, and
 * this Community's own is unreadable without the real root."
 *
 * At epoch 0 the anchor is that edition itself. On a rotated plane compaction
 * re-wraps each entity's CURRENT head under its original signature, so the
 * owner's genesis metadata need not survive; "there the anchor is a pair — the
 * Community-bound metadata head plus at least one owner-signed edition, both
 * opened under the delivered keys."
 *
 * Only presence is judged here. A verdict drawn from ABSENCE belongs to the
 * caller, which knows whether the plane was read whole: "an empty or
 * unreachable plane defers the join, never waves it through."
 */
export function hasGenesisAnchor(
  editions: readonly ParsedEdition[],
  communityId: Uint8Array,
  ownerHex: string,
  rootEpoch: bigint,
): boolean {
  const cid = bytesToHex(communityId);
  const owner = ownerHex.toLowerCase();
  const boundMetadata = (e: ParsedEdition) =>
    e.vsk === VSK_METADATA && bytesToHex(e.entityId) === cid;
  if (rootEpoch === 0n) {
    return editions.some((e) => boundMetadata(e) && e.author === owner);
  }
  return (
    editions.some(boundMetadata) && editions.some((e) => e.author === owner)
  );
}

/** §8's own advice: pack well under the 65,536-byte refusal line. */
export const LIST_TARGET_BYTES = 56 * 1024;
/** The relay ceiling itself. A fragment at it is a lottery between relays. */
export const LIST_MAX_BYTES = 65_536;
/**
 * An invite's `label` caps at 64 bytes like every name (CORD-05 §1); a joiner
 * echoes a longer one as absent, so a hostile link cannot make its joiners'
 * Joins too large for a relay.
 */
export const INVITE_LABEL_MAX_BYTES = 64;

const utf8 = new TextEncoder();

/** The bundle's label as a joiner may echo it, or undefined when absent. */
export function inviteLabel(bundle: InviteBundle): string | undefined {
  const label = bundle.label;
  if (typeof label !== "string" || !label) return undefined;
  return utf8.encode(label).length <= INVITE_LABEL_MAX_BYTES
    ? label
    : undefined;
}

/**
 * The membership subset of a bundle (CORD-02 §8): keys and coordinates, never
 * the icon (a device folds that from the Control Plane) and never the link
 * fields — expiry and attribution belong to the invite, not the membership.
 */
export function joinMaterialFromBundle(bundle: InviteBundle): JoinMaterial {
  const {
    community_id,
    owner,
    owner_salt,
    community_root,
    root_epoch,
    control_pk,
    channels,
    relays,
    name,
  } = bundle;
  return {
    community_id,
    owner,
    owner_salt,
    community_root,
    root_epoch,
    ...(control_pk ? { control_pk } : {}),
    channels: Array.isArray(channels) ? channels : [],
    relays: Array.isArray(relays) ? relays : [],
    name: typeof name === "string" ? name : "",
  };
}

/**
 * The entry a fresh join adds.
 *
 * `seed` and `current` are the same snapshot at a join: the earliest epoch this
 * member ever held IS the one they were just handed. They diverge later, at the
 * first Refounding.
 */
export function entryFromBundle(
  bundle: InviteBundle,
  addedAtMs = Date.now(),
): CommunityListEntry {
  const jm = joinMaterialFromBundle(bundle);
  const label = inviteLabel(bundle);
  return {
    community_id: bundle.community_id,
    seed: jm,
    current: jm,
    added_at: addedAtMs,
    ...(label ? { invite_ref: label } : {}),
  };
}

// ── Revisions (CORD-02 §8) ──────────────────────────────────────────────────

/**
 * One snapshot's `rev` after a write, given the copy that was read for it.
 *
 * §8: a writer that changes a snapshot's content sets `rev` one past the one it
 * read for that membership's snapshot at that epoch, and keeps the one it read
 * when nothing changed — a snapshot at a new epoch takes one past the copy it
 * replaced. "Changed" is byte equality on the canonical form, the same
 * comparison the merge's tie-break makes. Without this a same-epoch update
 * landed only when it happened to sort lower.
 */
function reviseSnapshot(
  read: JoinMaterial,
  written: JoinMaterial,
  communityId: string,
): JoinMaterial {
  if (
    canonicalSnapshotBytes(read, communityId) ===
    canonicalSnapshotBytes(written, communityId)
  ) {
    return written;
  }
  return { ...written, rev: revOf(read) + 1 };
}

/**
 * Stamp a merged entry's revisions against the copy the writer read.
 *
 * `written` is what the merge produced from every copy read plus the join;
 * `read` is the same merge without the join — the newest state of that
 * membership the writer holds, so its `rev` is the highest at the winning
 * epoch and a bump lands above every copy on every relay. No read copy means a
 * fresh membership: `rev` stays absent, which is the 0 §8 never writes.
 *
 * At one epoch there is one snapshot: when the merged `seed` sits at
 * `current`'s epoch it IS `current` — the earliest epoch held is the one held
 * now — so it is collapsed onto it and §8's omission then drops it from the
 * wire. Left apart, a same-epoch key grant would materialize a `seed` differing
 * from `current` only by the keys granted since: a duplicate of key material
 * carried forever to anchor nothing.
 */
export function reviseEntry(
  read: CommunityListEntry | undefined,
  written: CommunityListEntry,
): CommunityListEntry {
  if (!written.current) return written;
  const id = written.community_id;
  const out: CommunityListEntry = { ...written };
  if (read?.current) {
    out.current = reviseSnapshot(read.current, written.current, id);
  }
  const seed = written.seed ?? written.current;
  if (seed.root_epoch === out.current.root_epoch) {
    out.seed = out.current;
  } else if (written.seed && read?.current) {
    out.seed = reviseSnapshot(read.seed ?? read.current, written.seed, id);
  }
  return out;
}

// ── Serialization ───────────────────────────────────────────────────────────

/** 43 characters of unpadded base64url, the §8 spelling of 32 bytes. */
function hexToB64url(hex: string): string {
  let bin = "";
  for (let i = 0; i < hex.length; i += 2) {
    bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const HEX32 = /^[0-9a-f]{64}$/i;

/** The §8-named 32-byte fields, by the object they appear on. */
const NAMED_ON_MATERIAL = [
  "community_id",
  "owner",
  "owner_salt",
  "community_root",
  "control_pk",
  "control_root",
  "refounder",
];

function encodeField(obj: Record<string, unknown>, key: string) {
  const value = obj[key];
  if (typeof value === "string" && HEX32.test(value)) {
    obj[key] = hexToB64url(value.toLowerCase());
  }
}

function encodeMaterial(jm: Record<string, unknown> | undefined) {
  if (!jm || typeof jm !== "object") return;
  for (const key of NAMED_ON_MATERIAL) encodeField(jm, key);
  for (const ch of Array.isArray(jm.channels) ? jm.channels : []) {
    if (!ch || typeof ch !== "object") continue;
    const channel = ch as Record<string, unknown>;
    encodeField(channel, "id");
    encodeField(channel, "key");
    for (const prior of Array.isArray(channel.priors) ? channel.priors : []) {
      if (prior && typeof prior === "object") {
        encodeField(prior as Record<string, unknown>, "key");
      }
    }
  }
  for (const hr of Array.isArray(jm.held_roots) ? jm.held_roots : []) {
    if (!hr || typeof hr !== "object") continue;
    const root = hr as Record<string, unknown>;
    encodeField(root, "key");
    encodeField(root, "refounder");
    encodeField(root, "control_pk");
  }
}

/**
 * Overwrite `seed`'s cosmetic fields from `current` (CORD-02 §8).
 *
 * `name`, `relays` and each channel's `name` are not the seed's own: it anchors
 * KEYS, and its name was stale the moment a rename landed. Without the rewrite
 * one rename forks the two snapshots forever and re-materializes a duplicate of
 * the key material to remember a label nobody reads. A seed channel `current`
 * no longer names keeps its own.
 */
function inheritCosmetics(seed: JoinMaterial, current: JoinMaterial) {
  if ("name" in current) seed.name = current.name;
  else delete (seed as Record<string, unknown>).name;
  if ("relays" in current) seed.relays = current.relays;
  else delete (seed as Record<string, unknown>).relays;
  const names = new Map<string, unknown>();
  for (const ch of Array.isArray(current.channels) ? current.channels : []) {
    const id = canonical32(ch?.id);
    if (id !== undefined && ch && "name" in ch) names.set(id, ch.name);
  }
  for (const ch of Array.isArray(seed.channels) ? seed.channels : []) {
    const id = canonical32(ch?.id);
    if (id !== undefined && names.has(id)) {
      ch.name = names.get(id) as string;
    }
  }
}

/**
 * Shape one entry as §8 has a fragment writer shape it, in place.
 *
 * Two omissions are MUST, not MAY: an embedded snapshot carries no
 * `community_id` (it inherits the entry's) and `seed` is absent whenever it
 * equals `current` — byte equality on the canonical form, after the cosmetic
 * rewrite that makes it meaningful. And `channels` is ordered by the raw bytes
 * of each `id`. All three for one reason: two devices holding identical state
 * must serialize identical bytes, or the canonical-bytes tie-break flaps
 * between them.
 */
function shapeEntryForFragment(entry: CommunityListEntry) {
  const { current, seed } = entry;
  if (!current || typeof current !== "object") return;
  if (seed && typeof seed === "object") {
    inheritCosmetics(seed, current);
    if (
      canonicalSnapshotBytes(seed, entry.community_id) ===
      canonicalSnapshotBytes(current, entry.community_id)
    ) {
      delete entry.seed;
    }
  }
  for (const jm of [entry.seed, current]) {
    if (!jm || typeof jm !== "object") continue;
    delete jm.community_id;
    if (Array.isArray(jm.channels)) {
      jm.channels = sortChannelsByIdBytes(jm.channels);
    }
  }
}

/**
 * Serialize a List for the wire.
 *
 * Grimoire holds every named 32-byte value as hex internally (`canonical32`),
 * which is a re-SPELLING of what it read, never a re-shaping — so the writer
 * has to put back whichever spelling the target generation expects: §8 fixes
 * unpadded base64url for the fragmented kind, while the retired single-event
 * List predates that rule and is written in hex by the clients that still read
 * it. Fields this build does not know are never touched, so an unknown one
 * keeps its author's encoding exactly as §8 requires.
 *
 * The fragmented kind also gets §8's writer MUSTs — the two required omissions,
 * channel order ({@link shapeEntryForFragment}) and the drop of every entry a
 * tombstone has retired: the tombstone alone carries that state, and a retired
 * entry is whole snapshots with private keys inside, paid on every device on
 * every write. The retired single-event document keeps the shape the clients
 * still reading it expect.
 */
export function serializeCommunityList(
  list: CommunityList,
  spelling: "hex" | "base64url",
): string {
  const copy = structuredClone(list) as CommunityList;
  if (spelling === "base64url") {
    copy.entries = liveEntries(copy);
    for (const entry of copy.entries) {
      shapeEntryForFragment(entry);
      encodeField(entry as unknown as Record<string, unknown>, "community_id");
      encodeMaterial(entry.seed as unknown as Record<string, unknown>);
      encodeMaterial(entry.current as unknown as Record<string, unknown>);
      for (const cut of Array.isArray(entry.channel_cuts)
        ? entry.channel_cuts
        : []) {
        if (cut && typeof cut === "object") {
          encodeField(cut as unknown as Record<string, unknown>, "id");
        }
      }
    }
    for (const tomb of copy.tombstones) {
      if (tomb && typeof tomb === "object") {
        encodeField(tomb as unknown as Record<string, unknown>, "community_id");
      }
    }
  }
  return JSON.stringify(copy);
}

// ── The Guestbook Join (CORD-02 §5) ─────────────────────────────────────────

/**
 * The tags of a Join rumor: optionally the invite's attribution, which is what
 * makes per-link usage counters possible — visible to link-holders alone,
 * since it rides inside the sealed rumor.
 */
export function joinTags(bundle: InviteBundle): string[][] {
  const creator = bundle.creator_npub;
  if (typeof creator !== "string" || !/^[0-9a-f]{64}$/i.test(creator)) {
    return [];
  }
  // Always three elements, "" when unlabelled (CORD-02 §5) — which a label
  // over the cap reads as (CORD-05 §1).
  return [["invite", creator.toLowerCase(), inviteLabel(bundle) ?? ""]];
}

/** The Join rumor's kind and content — the verb IS the content (CORD-02 §5). */
export const JOIN_RUMOR = { kind: KIND_JOIN_LEAVE, content: "join" } as const;

/** The Leave rumor: self-signed, no tags (CORD-02 §5). */
export const LEAVE_RUMOR = { kind: KIND_JOIN_LEAVE, content: "leave" } as const;
