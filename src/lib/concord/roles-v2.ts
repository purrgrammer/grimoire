/**
 * Roles v2 (CORD-04 §1–§3), folded by `@applesauce/concord`.
 *
 * Grimoire's own fold (`control.ts`) reads the legacy Roster only: `vsk 1`
 * Roles ranked by a numeric `position`. A Community whose owner publishes
 * `@everyone` (`vsk 13`) moves to rank-key Roles, marked editions (`eh`/`eb`)
 * and a different authority graph, and the spec calls that move a flag day: a
 * client still folding `vsk 1` drops every action taken under authority it
 * can't see, a Refounding included, and freezes at the next rotation.
 *
 * The library implements that fold (`foldControl`, pinned to spec `7e4eb23`),
 * so this module ADOPTS it rather than re-porting it, and keeps everything
 * around it grimoire's: storage, sync, relay pools, auth, and the
 * `FoldedControl` shape every reader consumes. It does three things:
 *
 *   1. decide whether to fold this Community the Roles v2 way at all;
 *   2. hand the library the editions grimoire already opened and verified;
 *   3. map the library's `CommunityState` back onto `FoldedControl`.
 *
 * Step 3 is the only place a v2 Roster meets grimoire's rank model. Rank keys
 * are strings compared bytewise, grimoire ranks are numeric positions; the
 * mapping assigns each distinct rank key its dense position in sorted order
 * (`"M"` → 1, `"V"` → 2, …), which preserves exactly the two things authority
 * reads off a rank: strict order and equality (peers share a key, so they share
 * a position and neither acts on the other).
 *
 * Only standing authority crosses: a Role or Grant whose support the library
 * left suspended (a cited Grant not yet synced, a gap) maps to nothing, as the
 * library's own `refoundAuthority` reads it. That fails closed — a member
 * whose authority this client cannot verify yet is shown and judged roleless
 * until it can.
 */

import type * as ConcordHelpers from "@applesauce/concord/helpers";
import type {
  CommunityState,
  ControlVerification,
  DecodedEvent,
  JoinMaterial,
} from "@applesauce/concord";

import {
  bytesToHex,
  everyoneLocator,
  grantLocator,
  hex32,
  hexToBytes,
  pinsLocator,
} from "@/lib/concord/derive";
import type { ParsedEdition } from "@/lib/concord/edition";
import type { OpenedEvent } from "@/lib/concord/stream";
import {
  KIND_DELETE,
  KIND_NICKNAME,
  KIND_REACTION,
  KIND_TIMEOUT,
  VSK_CHANNEL,
  VSK_GRANT,
  VSK_INVITE_REGISTRY,
  VSK_PINS,
} from "@/lib/concord/kinds";
import {
  outranksMember,
  permsContain,
  rolesOf,
  type CommunityRoles,
  type MemberGrant,
  type Role,
} from "@/lib/concord/roles";
import type {
  ChannelMetadata,
  CommunityMetadata,
  PrivateChannelKey,
} from "@/lib/concord/types";
import type {
  EntityHead,
  FoldedChannel,
  FoldedControl,
} from "@/lib/concord/control";
import {
  readLedgerSeal,
  type WriterWindowView,
  type WritersView,
} from "@/lib/concord/writers";

type WritersLedgerState =
  NonNullable<ControlVerification["writerLedgers"]> extends ReadonlyMap<
    string,
    infer S
  >
    ? S
    : never;

/** `vsk 13`: a rank-key Role, or `@everyone` at its own coordinate. */
export const VSK_ROLE_V2 = "13";

/** The seal form every Control edition rides in (CORD-02 §5). */
const KIND_SEAL_PLAINTEXT = 20014;
/** The seal form every other plane's rumor rides in. */
const KIND_SEAL_ENCRYPTED = 20013;

/**
 * Whether the served set could move this Community onto Roles v2: some `vsk 13`
 * edition sits at the `@everyone` coordinate.
 *
 * A cheap pre-filter, not the verdict. Anyone holding the control key can
 * publish there; only the library's owner-rooted fold decides whether
 * `@everyone` actually STANDS, and a forged one leaves the Community on the
 * legacy Roster. What this saves is running a second fold over every legacy
 * Community — the overwhelmingly common case — for nothing.
 */
export function mayBeRolesV2(
  editions: ParsedEdition[],
  communityId: Uint8Array,
): boolean {
  let everyone: string | undefined;
  for (const e of editions) {
    if (e.vsk !== VSK_ROLE_V2) continue;
    everyone ??= bytesToHex(everyoneLocator(communityId));
    if (bytesToHex(e.entityId) === everyone) return true;
  }
  return false;
}

/**
 * The library's fold, once loaded.
 *
 * Loaded on demand because the Control fold is in the eager graph (the shell's
 * user menu and command parser reach `concord-state.ts`), and the library is
 * ~76 kB that only a Community on Roles v2 needs — keeping it out of the
 * entry chunk is what `main.eager-imports.test.ts` pins.
 */
let engine:
  | Pick<
      typeof ConcordHelpers,
      | "foldControl"
      | "communityChannelPermissions"
      | "vacVerifier"
      | "refoundAuthority"
      | "hasMalformedMs"
      | "CHANNEL_OVERWRITE_MASK"
    >
  | undefined;

const MODERATE_MEMBERS = 1n << 26n;
/** CORD-02 §5: a Guestbook entry dated more than an hour ahead is dropped. */
const HORIZON_MS = 3_600_000;
/** CORD-04 §8: `until` reads as at most 28 days past the rumor's own time. */
const MAX_TIMEOUT_SECS = 28 * 24 * 60 * 60;

function singleTag(
  rumor: DecodedEvent["rumor"],
  name: string,
): string | undefined {
  const tags = rumor.tags.filter(([t]) => t === name);
  return tags.length === 1 && tags[0].length === 2 ? tags[0][1] : undefined;
}

function citationOf(
  rumor: DecodedEvent["rumor"],
): [string, string, string] | undefined {
  const pins = rumor.tags.filter(([t]) => t === "vac");
  return pins.length === 1 && pins[0].length >= 4
    ? [pins[0][1], pins[0][2], pins[0][3]]
    : undefined;
}

/** A running-or-not Timeout (CORD-04 §8): `[from, until)`, unix seconds. */
export interface MemberTimeout {
  from: number;
  until: number;
}

/**
 * The Timeouts standing in this Guestbook (CORD-04 §8), per target, judged by
 * the library against the Roster as it stands: signer holds MODERATE_MEMBERS,
 * strictly outranks the target, cites their Grant; `until` clamped to 28 days
 * past the rumor; the newest per target wins. Empty when this fold is not on
 * Roles v2 or has no library state — Timeouts exist only on Roles v2.
 */
export function timeoutsOf(
  folded: FoldedControl,
  guestbook: OpenedEvent[],
  nowMs: number = Date.now(),
): Map<string, MemberTimeout> {
  const out = new Map<string, MemberTimeout>();
  const state = states.get(folded);
  if (!state || !engine) return out;
  if (!state.everyone) return out;
  // The Timeout half of the library's `foldGuestbookPolicy`
  // (`helpers/guestbook-policy.ts`, MIT), which its `/helpers` entry does not
  // export. Authority is still the library's own `vacVerifier`.
  const { vacVerifier, hasMalformedMs } = engine;
  const owner = state.material.owner;
  let mayTimeout: ReturnType<typeof vacVerifier>;
  try {
    mayTimeout = vacVerifier(state, MODERATE_MEMBERS);
  } catch {
    return out;
  }
  const newest = new Map<string, DecodedEvent>();
  for (const o of guestbook) {
    if (o.kind !== KIND_TIMEOUT || o.content !== "") continue;
    const event = openedToDecoded(o, KIND_SEAL_ENCRYPTED);
    const { rumor } = event;
    if (state.banlist.has(event.author)) continue;
    if (hasMalformedMs(rumor) || event.ms > nowMs + HORIZON_MS) continue;
    const member = singleTag(rumor, "p")?.toLowerCase();
    if (!member || !/^[0-9a-f]{64}$/.test(member) || member === owner) continue;
    const prior = newest.get(member);
    if (
      prior &&
      !(
        event.ms > prior.ms ||
        (event.ms === prior.ms && rumor.id < prior.rumor.id)
      )
    ) {
      continue;
    }
    if (!mayTimeout(event.author, citationOf(rumor), member)) continue;
    const raw = singleTag(rumor, "until");
    if (!raw || !/^[0-9]+$/.test(raw)) continue;
    const significant = raw.replace(/^0+(?=[0-9])/, "");
    if (significant.length > 20 || BigInt(significant) > MAX_U64) continue;
    const from = Math.floor(event.ms / 1000);
    newest.set(member, event);
    out.set(member, {
      from,
      until: Math.min(Number(significant), from + MAX_TIMEOUT_SECS),
    });
  }
  return out;
}

const MANAGE_NICKNAMES = 1n << 28n;
const CHANGE_NICKNAME = 1n << 29n;
/** CORD-04 §10: a reader cuts a Nickname past 32 Unicode scalar values. */
const NICKNAME_MAX = 32;

/**
 * The Nicknames standing in this Guestbook (CORD-04 §10): target → name.
 *
 * Reader rules, all from the spec:
 * - exactly one `p`, a public key; a control character (`Cc`) drops it, a
 *   name past 32 scalar values is cut to its first 32; `""` clears;
 * - one dated past the one-hour horizon is dropped, a banned signer's names
 *   nobody, and per target the newest by `ms` (lower rumor id on a tie)
 *   among PERMITTED signers decides;
 * - own: `CHANGE_NICKNAME` (`@everyone`'s included) on the bit alone, any
 *   member on a legacy Roster; another's: `MANAGE_NICKNAMES`, strict
 *   outrank and a `vac` citation, and nobody names the owner but the owner;
 * - while a Timeout of theirs runs, a member's OWN Nicknames name nobody.
 *
 * On Roles v2 the authority checks are the library's own (`refoundAuthority`,
 * `vacVerifier`), the rest ports the Nickname half of its
 * `foldGuestbookPolicy` (not exported from `/helpers`). The library's fold
 * does not apply the Timeout rule; this does.
 */
export function nicknamesOf(
  folded: FoldedControl,
  guestbook: OpenedEvent[],
  timeouts: ReadonlyMap<string, MemberTimeout> = new Map(),
  nowMs: number = Date.now(),
): Map<string, string> {
  const out = new Map<string, string>();
  const candidates = guestbook.filter((e) => e.kind === KIND_NICKNAME);
  if (candidates.length === 0) return out;
  const owner = folded.ownerHex;
  const state = folded.rolesV2 ? states.get(folded) : undefined;
  // A v2 fold rehydrated without its state can't judge anyone's bits.
  if (folded.rolesV2 && (!state || !engine)) return out;
  let mayNameSelf: (member: string) => boolean = () => true;
  let mayNameOther: (
    signer: string,
    vac: [string, string, string] | undefined,
    target: string,
  ) => boolean = () => false;
  // With `@everyone` not standing (a tracking reader whose relay withholds
  // it), the library lets every member name themselves and nobody name
  // anyone else; so does this.
  if (state && engine && state.everyone) {
    try {
      mayNameSelf = engine.refoundAuthority(state, CHANGE_NICKNAME);
      mayNameOther = engine.vacVerifier(state, MANAGE_NICKNAMES);
    } catch {
      return out;
    }
  }
  const nowSecs = Math.floor(nowMs / 1000);
  const newest = new Map<string, DecodedEvent>();
  for (const o of candidates) {
    if (/\p{Cc}/u.test(o.content)) continue;
    if (folded.banned.has(o.author)) continue;
    const event = openedToDecoded(o, KIND_SEAL_ENCRYPTED);
    const { rumor } = event;
    if (engine?.hasMalformedMs(rumor) || event.ms > nowMs + HORIZON_MS) {
      continue;
    }
    const member = singleTag(rumor, "p")?.toLowerCase();
    if (!member || !/^[0-9a-f]{64}$/.test(member)) continue;
    const prior = newest.get(member);
    if (
      prior &&
      !(
        event.ms > prior.ms ||
        (event.ms === prior.ms && rumor.id < prior.rumor.id)
      )
    ) {
      continue;
    }
    if (member === event.author) {
      if (!mayNameSelf(member)) continue;
      if (member !== owner && timeoutRunsAt(timeouts.get(member), nowSecs)) {
        continue;
      }
    } else if (
      member === owner ||
      !mayNameOther(event.author, citationOf(rumor), member)
    ) {
      continue;
    }
    newest.set(member, event);
  }
  for (const [member, event] of newest) {
    const name = [...event.rumor.content].slice(0, NICKNAME_MAX).join("");
    // `""` clears; a name of nothing but spaces would render as a blank
    // where a name belongs, so it reads as cleared too.
    if (name.trim() !== "") out.set(member, name);
  }
  return out;
}

/**
 * Who may direct whom in a call (CORD-07 §7): "The signer must hold that bit
 * server-wide and strictly outrank the target", judged "by the Roster as it
 * stands, never waiting on its `vac`". Nobody directs the owner; the owner
 * directs anyone; a banned signer directs nobody.
 *
 * On Roles v2 this is the library's `refoundAuthority(state, bit, target)`:
 * verified, unsuspended, SERVER-WIDE standing (no Channel overwrite) and
 * strict rank — the same rule a Timeout's authority uses, minus the citation.
 * A v2 fold without its library state can't judge anyone, so only the owner
 * stands. On the legacy Roster the bit is read from server-scoped Roles only
 * and rank from the member's highest Role.
 */
export function callDirectiveAuthority(
  folded: FoldedControl,
): (signer: string, target: string, bit: bigint) => boolean {
  const owner = folded.ownerHex;
  const state = folded.rolesV2 ? states.get(folded) : undefined;
  return (signer, target, bit) => {
    if (target === owner) return false;
    if (signer === owner) return true;
    if (folded.banned.has(signer)) return false;
    if (folded.rolesV2) {
      if (!state || !engine) return false;
      try {
        return engine.refoundAuthority(state, bit, target)(signer);
      } catch {
        return false;
      }
    }
    const serverBits = rolesOf(folded.roster, signer).reduce(
      (acc, r) => (r.scope.kind === "server" ? acc | r.permissions : acc),
      0n,
    );
    return (
      permsContain(serverBits, bit) &&
      outranksMember(folded.roster, signer, owner, target)
    );
  };
}

/** Whether `t` runs at `atSecs`: from inclusive, until exclusive. */
export function timeoutRunsAt(
  t: MemberTimeout | undefined,
  atSecs: number,
): boolean {
  return !!t && atSecs >= t.from && atSecs < t.until;
}

/**
 * The library's own state for each Roles v2 fold, beside the `FoldedControl`
 * grimoire's readers consume. Channel permissions (CORD-04 §8) resolve
 * against it, since they read the overwrites, sync and verified support the
 * mapping does not carry.
 *
 * In memory only, keyed by the fold's identity: a fold rehydrated from Dexie
 * has none until the next replay, and every reader treats that as "policy
 * unknown" — reads never block (CORD-04 §5).
 */
const states = new WeakMap<FoldedControl, CommunityState>();

/**
 * Whether a reader collapses posts here by SEND_MESSAGES (CORD-04 §8): only in
 * an OPEN Channel. Where a Writers ledger routes posts (a restricted Channel,
 * CORD-03 §1) the writer key decides at posting time, so a later demotion must
 * not reach back over what was posted — the library's own reader
 * (`messageCollapseReason`) skips the check there too.
 */
export function collapsesPostsIn(
  folded: FoldedControl,
  channelIdHex: string,
): boolean {
  const state = states.get(folded);
  const id = channelIdHex.toLowerCase();
  if (!state || state.controlVerification?.writerLedgers?.has(id)) {
    return false;
  }
  // Nothing is judged where no member can be (see `channelPermissionsOf`).
  if (channelPermissionsOf(folded, id, folded.ownerHex) === undefined) {
    return false;
  }
  // Restricted by policy (CORD-03 §1: `@everyone` lacks SEND_MESSAGES here)
  // even before its ledger is folded: still not an open Channel.
  return channelRestricted(state, folded, id) === false;
}

const SEND_MESSAGES = 1n << 14n;

/**
 * CORD-03 §1: whether `@everyone`'s bits, after its overwrite in the
 * Channel's effective scope, lack SEND_MESSAGES. Visibility plays no part: a
 * Private Channel strips VIEW_CHANNEL from `@everyone`, which says nothing
 * about who may post there. Undefined when `@everyone` does not stand.
 *
 * Ported from the library's `channelRestrictionRequired` (MIT, hzrd149), which
 * its `/helpers` entry does not export. Callers have settled the policy.
 */
function channelRestricted(
  state: CommunityState,
  folded: FoldedControl,
  channelIdHex: string,
): boolean | undefined {
  const everyone = folded.roster.everyone;
  if (everyone === undefined || !engine) return undefined;
  const scope = state.channelSync?.get(channelIdHex) ?? channelIdHex;
  const own = state.channelOverwrites
    ?.get(scope)
    ?.find((o) => o.scope === scope && o.target.kind === "everyone");
  const mask = engine.CHANNEL_OVERWRITE_MASK;
  const bits = own
    ? (everyone & ~(own.deny & mask)) | (own.allow & mask)
    : everyone;
  return (bits & SEND_MESSAGES) === 0n;
}

/** Whether the library opened this Channel's sealed metadata (CORD-03 §2). */
function sealOpened(channel: object): boolean {
  return (channel as { metadataReadable?: unknown }).metadataReadable === true;
}

/**
 * A member's resolved permissions IN one Channel (CORD-04 §8), or undefined
 * when this fold cannot say: not on Roles v2, rehydrated without its state,
 * or the Channel's policy is unsettled. Undefined is never a deny.
 */
export function channelPermissionsOf(
  folded: FoldedControl,
  channelIdHex: string,
  memberHex: string,
  opts: { creatorUnknown?: "lower-bound" } = {},
): bigint | undefined {
  const state = states.get(folded);
  if (!state || !engine) return undefined;
  const id = channelIdHex.toLowerCase();
  const channel = state.channels.find((c) => c.channel_id === id);
  // A Private Channel opens to its sealed `creator` (CORD-04 §8). Only a seal
  // this client opened names one; an unopened seal, or a plain private body
  // (CORD-03 §2 seals v2 private metadata), reads the creator as nobody and
  // the library would deny them. Unknown, not a deny — unless the caller
  // asks for the LOWER BOUND: the creator rule only ever adds VIEW_CHANNEL,
  // so reading the creator as nobody under-grants and never over-grants.
  // The read-key reader (CORD-03 §5) asks for it: a Channel it holds no key
  // for is exactly one whose seal it can't open.
  if (!channel) return undefined;
  if (channel.private && !sealOpened(channel) && !opts.creatorUnknown) {
    return undefined;
  }
  try {
    return engine.communityChannelPermissions(
      state,
      id,
      memberHex.toLowerCase(),
    );
  } catch {
    return undefined;
  }
}

/** Whether this fold resolves Channel permissions (a Roles v2 Community). */
export function isRolesV2Fold(folded: FoldedControl): boolean {
  return states.has(folded) && !!engine;
}

/**
 * CORD-03 §1: where this Channel's writes go. Defined while its Writers
 * ledger's newest moving entry is a writer entry, so a client posts at the
 * writer address it names (`locked`: reactions, deletions and presence move
 * too). Undefined for an open Channel, a legacy Community, or a fold this
 * client cannot read the ledger from.
 */
export function writerRouting(
  folded: FoldedControl,
  channelIdHex: string,
): { locked: boolean } | undefined {
  const active = folded.writers?.get(channelIdHex.toLowerCase())?.active;
  if (!active) return undefined;
  return { locked: active.locked };
}

/**
 * CORD-03 §1: project the library's folded Writers ledger onto the plain
 * {@link WritersView} the reader judges by. Every field is re-checked, since
 * a malformed value must never break a fold (the library validates the
 * ledger, but this mapping must not throw whatever it is handed).
 */
export function writersViewOf(
  ledger: WritersLedgerState,
): WritersView | undefined {
  // `"locked": true` rides the live entry only: "a retired window keeps its
  // address and dates but not its `locked` flag" (CORD-03 §1), so it is read
  // off the head's own entries, never an older edition's.
  const lockedByEpoch = new Map<number, boolean>();
  for (const entry of ledger.head?.ledger ?? []) {
    if (entry.kind !== "writer") continue;
    lockedByEpoch.set(entry.epoch, entry.raw?.locked === true);
  }
  const seal = readLedgerSeal(ledger.head?.rawBody?.seal);
  // The library merges a retired window over its earlier live form, so a
  // retired window can still carry `root`; the head's `retired` list is what
  // says it retired.
  const retiredEpochs = new Set<number>();
  for (const r of ledger.head?.retired ?? []) {
    if (Number.isSafeInteger(r?.epoch)) retiredEpochs.add(r.epoch);
  }
  const windows: WriterWindowView[] = [];
  for (const w of ledger.windows ?? []) {
    if (!Number.isSafeInteger(w.epoch) || typeof w.writer !== "string") {
      continue;
    }
    if (!Number.isSafeInteger(w.from)) continue;
    const stops = new Map<string, number>();
    for (const [member, at] of w.stops ?? []) {
      if (typeof member === "string" && Number.isFinite(at)) {
        stops.set(member.toLowerCase(), at);
      }
    }
    windows.push({
      epoch: w.epoch,
      writer: w.writer.toLowerCase(),
      from: w.from,
      ...(Number.isSafeInteger(w.to) ? { to: w.to } : {}),
      ...(Number.isSafeInteger(w.root) ? { root: w.root } : {}),
      ...(typeof w.certifier === "string"
        ? { certifier: w.certifier.toLowerCase() }
        : {}),
      stops,
      ...(lockedByEpoch.get(w.epoch) ? { locked: true } : {}),
      ...(retiredEpochs.has(w.epoch) ? { retired: true } : {}),
    });
  }
  const openWindows = (ledger.openWindows ?? [])
    .filter(({ from }) => Number.isSafeInteger(from))
    .map(({ from, to }) => ({
      from,
      ...(Number.isSafeInteger(to) ? { to } : {}),
    }));
  const a = ledger.activeWriter;
  const active =
    a && Number.isSafeInteger(a.epoch) && typeof a.writer === "string"
      ? {
          epoch: a.epoch,
          writer: a.writer.toLowerCase(),
          root: a.root,
          locked: a.raw?.locked === true,
          ...(typeof a.by === "string" && /^[0-9a-f]{64}$/i.test(a.by)
            ? { by: a.by.toLowerCase() }
            : {}),
        }
      : undefined;
  return {
    windows,
    openWindows,
    ...(active ? { active } : {}),
    ...(seal ? { seal } : {}),
  };
}

/**
 * What a reader without an account shows in a Channel whose writes move
 * (see {@link writesMoveAway}); a signed-in one is told its own reason.
 */
export const RESTRICTED_POSTING_NOTICE =
  "Sign in to post in this restricted channel.";

/**
 * Whether a chat rumor of `kind` belongs at a writer address in this Channel
 * (CORD-03 §1 "What moves"): everything but reactions and deletions while the
 * window gates posting alone; everything while it is Locked. Such a write
 * goes to the writer address (`routeWriterWrite`); sent to the read address
 * it would stand nowhere.
 */
export function writesMoveAway(
  folded: FoldedControl,
  channelIdHex: string,
  kind: number,
): boolean {
  const routing = writerRouting(folded, channelIdHex);
  if (!routing) return false;
  if (routing.locked) return true;
  return kind !== KIND_REACTION && kind !== KIND_DELETE;
}

/** Load the library's fold. Idempotent; cheap once loaded. */
export async function loadRolesV2(): Promise<void> {
  // eslint-disable-next-line grimoire/no-inline-dynamic-import -- keeps @applesauce/concord out of the entry chunk; only a Community on Roles v2 needs it
  engine ??= await import("@applesauce/concord/helpers");
}

/**
 * Whether folding this set needs the library loaded first: it may switch the
 * Community, or this session already settled on the switch.
 */
export function needsRolesV2(
  editions: ParsedEdition[],
  communityId: Uint8Array,
): boolean {
  return (
    continuity.get(bytesToHex(communityId))?.activation !== undefined ||
    mayBeRolesV2(editions, communityId)
  );
}

/** A grimoire-opened edition, as the library's fold reads one. */
function toDecoded(p: ParsedEdition): DecodedEvent {
  return openedToDecoded(p.opened, KIND_SEAL_PLAINTEXT);
}

/** A grimoire-opened rumor, as the library's folds read one. */
function openedToDecoded(o: OpenedEvent, defaultSeal: number): DecodedEvent {
  // `ms` is grimoire's full ordering time (created_at·1000 + ms tag); the
  // library's `ms` is the same CORD-02 §4 ordering time.
  return {
    rumor: {
      id: o.rumorId,
      pubkey: o.author,
      created_at: o.createdAt,
      kind: o.kind,
      tags: o.tags,
      content: o.content,
    },
    author: o.author,
    // A stored rumor has lost its envelope; the rumor id is unique per rumor,
    // which is all the library uses this for (relay-copy dedupe).
    wrapId: o.wrapId ?? o.rumorId,
    ...(o.streamPk ? { wrapAuthor: o.streamPk } : {}),
    // Ingest fences each plane's seal form (`writeOpened`, `PLANE_RULES`), so
    // a stored rumor's form is its plane's.
    sealKind: o.sealKind ?? defaultSeal,
    ms: o.ms,
    ...(o.seal ? { seal: o.seal } : {}),
  };
}

/**
 * The keys the fold reads besides identity. `community_root` and `root_epoch`
 * are not only the genesis-anchor shape: a Writers ledger (vsk 18) makes the
 * library derive the Control address from them, and an empty root throws.
 */
export interface RolesV2Keys {
  root: Uint8Array;
  rootEpoch: bigint;
  /** The split Control address; absent on a legacy pre-split epoch. */
  controlPk?: string;
  /**
   * Held Private Channel keys, current and retained priors. They open sealed
   * private-channel metadata (CORD-03 §2): a seal opens only under the key
   * of its own channel epoch.
   */
  privateChannels?: readonly PrivateChannelKey[];
}

/**
 * The material the fold needs. Channel keys open sealed private-channel
 * metadata (CORD-03 §2); a channel whose key this client lacks, or holds only
 * at another epoch, reads as private and unopened.
 */
function materialOf(
  communityId: Uint8Array,
  ownerHex: string,
  keys: RolesV2Keys | undefined,
): JoinMaterial {
  return {
    community_id: bytesToHex(communityId),
    owner: ownerHex,
    owner_salt: "",
    community_root: keys ? bytesToHex(keys.root) : "",
    root_epoch: keys ? Number(keys.rootEpoch) : 0,
    ...(keys?.controlPk ? { control_pk: keys.controlPk.toLowerCase() } : {}),
    channels: (keys?.privateChannels ?? []).map((ch) => ({
      id: bytesToHex(ch.id),
      key: bytesToHex(ch.key),
      epoch: Number(ch.epoch),
      name: ch.name,
      held: (ch.priors ?? []).map((p) => ({
        epoch: Number(p.epoch),
        key: bytesToHex(p.key),
      })),
    })),
    relays: [],
    name: "",
  };
}

const MAX_U64 = (1n << 64n) - 1n;

/** CORD-04 §3: a decimal string of ASCII digits, at most 2^64−1. */
function permissionBits(value: unknown): bigint {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) return 0n;
  const bits = BigInt(value);
  return bits <= MAX_U64 ? bits : 0n;
}

/**
 * The standing v2 Roster, in grimoire's rank model. See the module docstring
 * for why rank keys become dense positions and why suspended support maps to
 * nothing.
 */
function rosterOf(
  state: CommunityState,
  communityId: Uint8Array,
): CommunityRoles {
  const v = state.controlVerification;
  const standing = (eid: string, vsk: number) =>
    !!v && !v.suspended.has(eid) && v.heads.get(eid)?.vsk === vsk;

  const live = state.roles.filter(
    (r): r is typeof r & { rank: string } =>
      typeof r.rank === "string" &&
      !r.deleted &&
      standing(r.role_id, Number(VSK_ROLE_V2)),
  );
  const ranks = [...new Set(live.map((r) => r.rank))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const positionOf = new Map(ranks.map((rank, i) => [rank, i + 1]));
  const roles: Role[] = live.map((r) => ({
    roleId: r.role_id.toLowerCase(),
    name: typeof r.name === "string" ? r.name : "",
    position: positionOf.get(r.rank)!,
    permissions: permissionBits(r.permissions),
    scope: { kind: "server" },
    color: typeof r.color === "number" ? r.color : 0,
    ...(r.display === true ? { display: true } : {}),
    ...(r.mentionable === true ? { mentionable: true } : {}),
  }));
  const known = new Set(roles.map((r) => r.roleId));

  const grants: MemberGrant[] = [];
  for (const [member, roleIds] of state.grants) {
    // A banned member's Grant is settled as absent outright (CORD-04 §1).
    if (state.banlist.has(member)) continue;
    let eid: string;
    try {
      eid = bytesToHex(grantLocator(communityId, hex32(member)));
    } catch {
      continue;
    }
    if (!standing(eid, Number(VSK_GRANT))) continue;
    const ids = roleIds
      .map((id) => id.toLowerCase())
      .filter((id) => known.has(id));
    if (ids.length > 0) grants.push({ member, roleIds: ids });
  }

  const everyoneStands =
    !!state.everyone &&
    !!v?.activation &&
    !v.suspended.has(v.activation.witness.eid);
  return {
    roles,
    grants,
    ...(everyoneStands
      ? { everyone: permissionBits(state.everyone!.permissions) }
      : {}),
  };
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

/** The library's state, as the `FoldedControl` grimoire's readers consume. */
function toFoldedControl(
  state: CommunityState,
  communityId: Uint8Array,
  ownerHex: string,
): FoldedControl {
  const v = state.controlVerification;
  const heads = new Map<string, EntityHead>();
  for (const [eid, head] of v?.heads ?? []) {
    heads.set(eid.toLowerCase(), {
      version: BigInt(head.version),
      hash: hexToBytes(head.hash),
    });
  }

  const channels = new Map<string, FoldedChannel>();
  for (const c of state.channels) {
    const { channel_id, ...metadata } = c;
    channels.set(channel_id.toLowerCase(), {
      channelIdHex: channel_id.toLowerCase(),
      name: c.name,
      isPrivate: c.private === true,
      deleted: false,
      metadata: metadata as ChannelMetadata,
    });
  }
  // `state.channels` omits deleted Channels; grimoire's readers expect them
  // flagged (deletion is terminal, CORD-03 §2), so recover them from the heads.
  for (const [eid, head] of v?.heads ?? []) {
    if (head.vsk !== Number(VSK_CHANNEL)) continue;
    const id = eid.toLowerCase();
    if (channels.has(id)) continue;
    const body = parseJson(head.edition.rumor.content) as
      Partial<ChannelMetadata> | undefined;
    if (!body || body.deleted !== true) continue;
    channels.set(id, {
      channelIdHex: id,
      name: typeof body.name === "string" ? body.name : "",
      isPrivate: body.private === true,
      deleted: true,
      metadata: { ...body, name: body.name ?? "", private: !!body.private },
    });
  }

  const pins = new Map<string, string>();
  for (const id of channels.keys()) {
    const head = v?.heads.get(
      bytesToHex(pinsLocator(communityId, hexToBytes(id))),
    );
    if (head && head.vsk === Number(VSK_PINS)) {
      pins.set(id, head.edition.rumor.content);
    }
  }

  const inviteLinks = new Map<string, string[]>();
  for (const head of v?.heads.values() ?? []) {
    if (head.vsk !== Number(VSK_INVITE_REGISTRY)) continue;
    const body = parseJson(head.edition.rumor.content);
    if (!Array.isArray(body)) continue;
    const links = body
      .filter((s): s is string => typeof s === "string")
      .map((s) => s.toLowerCase())
      .filter((s) => state.inviteLinks.has(s));
    if (links.length > 0) inviteLinks.set(head.edition.author, links);
  }

  return {
    roster: rosterOf(state, communityId),
    ownerHex,
    ...(state.metadata
      ? { metadata: state.metadata as unknown as CommunityMetadata }
      : {}),
    channels,
    // The owner is unbannable (CORD-04 §2); see `foldControlState`.
    banned: new Set([...state.banlist].filter((pk) => pk !== ownerHex)),
    bannedAt: new Map(state.bannedAt ?? []),
    pins,
    inviteLinks,
    heads,
    // Entities whose support the fold could not settle from what was served —
    // the re-read signal `incomplete` carries for the legacy fold.
    incomplete: [...(v?.suspended ?? [])],
    rolesV2: true,
    writers: writersOf(v),
    // Already capped, tombstones dropped and in sidebar order (CORD-03 §4).
    categories: (state.categories ?? [])
      .filter((c) => !c.deleted)
      .map((c) => ({
        id: c.id.toLowerCase(),
        ...(c.name !== undefined ? { name: c.name } : {}),
        ...(c.position !== undefined ? { position: c.position } : {}),
      })),
  };
}

function writersOf(
  v: ControlVerification | undefined,
): Map<string, WritersView> {
  const out = new Map<string, WritersView>();
  for (const [id, ledger] of v?.writerLedgers ?? []) {
    try {
      const view = writersViewOf(ledger);
      if (view) out.set(id.toLowerCase(), view);
    } catch (err) {
      // A ledger this mapping can't read routes and judges nothing; the rest
      // of the Community still folds.
      console.warn("[concord] unreadable Writers ledger skipped", err);
    }
  }
  return out;
}

/**
 * Per-community continuity (CORD-04 §1–§2): the verification a tracking reader
 * settled on last, so a relay that withholds `@everyone` or the middle of a
 * chain can't walk this client back to the legacy Roster or a lower head.
 * Session-only, like grimoire's own head floors (`concord-state.ts`).
 */
const continuity = new Map<string, ControlVerification>();

/** Communities whose last Roles v2 fold threw and fell back to legacy. */
const failedFolds = new Set<string>();

/**
 * Whether this Community's last Roles v2 fold threw. Its fold then reads as
 * legacy, which a judge granting more on a legacy Roster must not trust.
 */
export function rolesV2FoldFailed(communityIdHex: string): boolean {
  return failedFolds.has(communityIdHex.toLowerCase());
}

/** Test seam. */
export function _resetRolesV2ForTests(): void {
  continuity.clear();
  failedFolds.clear();
}

/**
 * Fold a Community the Roles v2 way, or say it isn't on Roles v2.
 *
 * `tracking` is a reader that keeps state between folds (grimoire's synced
 * community view). A one-shot reader — the join-time Banlist check — folds
 * fresh, as a joiner holding no floor must (CORD-04 §1).
 *
 * Returns undefined when `@everyone` does not stand, so the caller folds the
 * legacy Roster; once a tracking reader has settled on `@everyone` it stays
 * moved (CORD-04 §2), and the library keeps it there.
 */
export function foldRolesV2(
  editions: ParsedEdition[],
  communityId: Uint8Array,
  ownerHex: string,
  tracking: boolean,
  keys?: RolesV2Keys,
): FoldedControl | undefined {
  const cidHex = bytesToHex(communityId);
  const previous = tracking ? continuity.get(cidHex) : undefined;
  if (!previous?.activation && !mayBeRolesV2(editions, communityId)) {
    return undefined;
  }
  if (!engine) {
    // A caller skipped `prepareControlFold`. Folding the legacy Roster instead
    // would be the flag-day failure this module exists to fix, silently.
    throw new Error("Roles v2 fold requested before the library was loaded");
  }
  let state: CommunityState;
  try {
    state = engine.foldControl(
      editions.map(toDecoded),
      materialOf(communityId, ownerHex, keys),
      previous,
    );
  } catch (err) {
    // The library's folds are meant to be total; one that throws must not
    // take the Community down with it. The legacy fold is what `main` did
    // for every Community, so it is the floor: never worse than before.
    console.warn(
      `[concord] ${cidHex.slice(0, 8)}: Roles v2 fold failed, folding the legacy Roster`,
      err,
    );
    failedFolds.add(cidHex);
    return undefined;
  }
  failedFolds.delete(cidHex);
  if (!state.everyone && !state.controlVerification?.activation) {
    return undefined;
  }
  if (tracking && state.controlVerification) {
    continuity.set(cidHex, state.controlVerification);
  }
  const folded = toFoldedControl(state, communityId, ownerHex);
  states.set(folded, state);
  return folded;
}
