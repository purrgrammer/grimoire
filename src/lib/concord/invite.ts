/**
 * Invites — CORD-05, READ HALF ONLY.
 *
 * An invite hands over the keys that make somebody a member. It arrives two
 * ways, and grimoire reads both:
 *
 * - a **link**, `$BASE/invite/<naddr>#<fragment>` — a public locator in the
 *   path naming the addressable bundle `(33301, link_signer, d="")`, and an
 *   off-network secret in the fragment. A fragment is never sent to a server,
 *   so the base domain and the relays see where a bundle sits and can never
 *   open one;
 * - a **Direct Invite** (`direct-invite.ts`), the same bundle giftwrapped
 *   straight to an npub, with no coordinate and nothing to fetch.
 *
 * Trust does not rest on the inviter. The `community_id` is a commitment to the
 * owner's key, so a bundle whose `owner`/`owner_salt` fail to reproduce it is
 * refused — a compromised creator cannot smuggle a false owner or a fake key
 * for a real community. And a bundle is attacker-crafted input reached by
 * following a link, so it is BOUNDED before anything allocates.
 *
 * Ported from armada `efcef385` (`src/concord-v2/lib/invite.ts`), minting,
 * refreshing and revoking left out — grimoire never creates a link.
 */

import {
  decryptBundle,
  INVITE_BUNDLE_MAX_CHANNELS,
  INVITE_BUNDLE_MAX_LABEL_BYTES,
  RELAY_DICTIONARY as LIB_RELAY_DICTIONARY,
  STOCK_RELAYS as LIB_STOCK_RELAYS,
} from "@applesauce/concord/helpers";
import { nip19 } from "nostr-tools";
import { verifyEvent } from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools/pure";

import { verifyCommunityId } from "@/lib/concord/derive";
import {
  KIND_INVITE_BUNDLE,
  VSK_INVITE_LIVE,
  VSK_INVITE_REVOKED,
} from "@/lib/concord/kinds";
import { capRelays, utf8Len, type ImagePointer } from "@/lib/concord/types";

/** The link's unlock token: 16 random bytes (CORD-05 §2). */
export const TOKEN_BYTES = 16;
/** The fragment carries at most 3 bootstrap relays (CORD-05 §3). */
export const MAX_BOOTSTRAP_RELAYS = 3;
/** The fragment format byte, which also selects the dictionary generation. */
export const FRAGMENT_VERSION = 4;
/** A hostile link must not become an unbounded allocation (CORD-05 §1). */
export const MAX_BUNDLE_CHANNELS = INVITE_BUNDLE_MAX_CHANNELS;
/** A link's human label "caps at 64 bytes, like every name" (CORD-05 §1). */
export const LABEL_MAX_BYTES = INVITE_BUNDLE_MAX_LABEL_BYTES;
const HEX32 = /^[0-9a-f]{64}$/i;

/** The keys an invite delivers (CORD-05 §1). */
export interface InviteBundle {
  community_id: string;
  owner: string;
  owner_salt: string;
  community_root: string;
  root_epoch: number;
  /**
   * The Control Plane's signer pubkey at that epoch — subscribe, verify, read;
   * never write. Absent = a legacy, pre-split community (CORD-06 §3).
   */
  control_pk?: string;
  /** The granted PRIVATE channels (public ones derive from the root). */
  channels: Array<{ id: string; key: string; epoch: number; name: string }>;
  relays: string[];
  /** Preview, so a parked invite can render; the Control fold is the authority. */
  name: string;
  icon?: ImagePointer;
  banner?: ImagePointer;
  /** Optional, unix ms: past it the preview still renders, joining refuses. */
  expires_at?: number;
  /** Optional attribution, echoed in the joiner's Guestbook Join. */
  creator_npub?: string;
  label?: string;
  [k: string]: unknown;
}

export class InviteError extends Error {
  constructor(
    public code:
      | "bad-link"
      | "bad-fragment"
      | "bad-bundle"
      | "owner-mismatch"
      | "revoked"
      | "expired"
      | "bounds",
    message: string,
  ) {
    super(message);
    this.name = "InviteError";
  }
}

/** Bound attacker-crafted input before allocating (CORD-05 §1). */
function boundBundle(bundle: InviteBundle): InviteBundle {
  if (!Array.isArray(bundle.channels)) bundle.channels = [];
  if (bundle.channels.length > MAX_BUNDLE_CHANNELS) {
    throw new InviteError(
      "bounds",
      `bundle carries ${bundle.channels.length} channels (cap ${MAX_BUNDLE_CHANNELS})`,
    );
  }
  bundle.relays = capRelays(Array.isArray(bundle.relays) ? bundle.relays : []);
  return bundle;
}

/**
 * Validate a decrypted bundle however it arrived: the §1 bounds, and the
 * self-certifying `community_id` reproducing from (owner, salt).
 *
 * Expiry is deliberately the caller's concern — a parked invite still renders
 * past `expires_at`, and only joining refuses.
 */
export function validateBundle(bundle: InviteBundle): InviteBundle {
  // Not the library's `validateInviteBundle`. It returns `undefined` with no
  // reason, so the `bounds` / `owner-mismatch` codes the join UI shows would be
  // lost; and it reads the bundle differently in ways that matter here
  // (CORD-05 §1): uppercase hex in `community_id` fails its owner proof where
  // this lowercases it, an uppercase `control_pk` is DROPPED — which would turn
  // a split Community into a legacy one whose Control address every member
  // derives — and an `expires_at` that is not a non-negative safe integer is
  // dropped, so a malformed expiry would stop expiring. It also rebuilds the
  // bundle from an allowlist, losing the armada fields grimoire passes through.
  boundBundle(bundle);
  // CORD-05 §1: `community_id`, `owner`, `owner_salt`, `community_root`,
  // `root_epoch` and `name` are required. The first three are proven by the
  // commitment below; the root and epoch have no proof of their own, so the
  // least a reader owes itself is that they are the SHAPE of a key and an
  // epoch — a root that is not 32 bytes would otherwise reach `hex32()` deep
  // inside the join and fail there, after the member has clicked Join.
  for (const field of [
    "community_id",
    "owner",
    "owner_salt",
    "community_root",
  ]) {
    const value = bundle[field];
    if (typeof value !== "string" || !HEX32.test(value)) {
      throw new InviteError(
        "bad-bundle",
        `bundle ${field} is not a 32-byte hex key`,
      );
    }
    bundle[field] = value.toLowerCase();
  }
  if (
    typeof bundle.root_epoch !== "number" ||
    !Number.isSafeInteger(bundle.root_epoch) ||
    bundle.root_epoch < 0
  ) {
    throw new InviteError("bad-bundle", "bundle root_epoch is not an epoch");
  }
  if (typeof bundle.name !== "string") {
    throw new InviteError("bad-bundle", "bundle name is not a string");
  }
  // "A `control_pk` that isn't 64 hex characters reads as absent" — and absent
  // means a legacy, pre-split Community (CORD-06 §3), so it must not be
  // persisted either, or the List would carry a value every reader discards.
  if (bundle.control_pk !== undefined) {
    if (
      typeof bundle.control_pk === "string" &&
      HEX32.test(bundle.control_pk)
    ) {
      bundle.control_pk = bundle.control_pk.toLowerCase();
    } else {
      delete bundle.control_pk;
    }
  }
  // Attribution: "a joiner echoes a longer label, or a `creator_npub` that
  // isn't a 64-hex key, as absent, so a hostile link can't make its joiners'
  // Joins too large for a relay." Dropped here so every consumer — the Join
  // rumor, the List entry, the panel — reads the same bundle.
  if (
    bundle.label !== undefined &&
    (typeof bundle.label !== "string" ||
      utf8Len(bundle.label) > LABEL_MAX_BYTES)
  ) {
    delete bundle.label;
  }
  if (
    bundle.creator_npub !== undefined &&
    (typeof bundle.creator_npub !== "string" ||
      !HEX32.test(bundle.creator_npub))
  ) {
    delete bundle.creator_npub;
  }
  if (
    !verifyCommunityId(bundle.community_id, bundle.owner, bundle.owner_salt)
  ) {
    throw new InviteError(
      "owner-mismatch",
      "this invite's owner does not reproduce its community_id",
    );
  }
  return bundle;
}

/** Whether a bundle's shelf life has run out (`expires_at` is unix ms). */
export function inviteExpired(bundle: InviteBundle, nowMs = Date.now()) {
  return typeof bundle.expires_at === "number" && nowMs > bundle.expires_at;
}

/**
 * Whether an event genuinely sits at a link's coordinate: the bundle kind,
 * signed by the link signer, and carrying the EMPTY `d` identifier.
 *
 * The coordinate is `(33301, link_signer, d="")`, and the `d` is checked here
 * rather than asked of the relay: relays index an empty `d` inconsistently, so
 * a fetcher filters by `kinds` and `authors` only and checks `d` itself
 * (CORD-05 §2). The same signer's events under any OTHER `d` — or none — are
 * not the bundle, whatever they carry.
 */
export function isBundleCoordinateEvent(
  event: NostrEvent,
  expectedSigner: string,
): boolean {
  return (
    event.kind === KIND_INVITE_BUNDLE &&
    event.pubkey === expectedSigner &&
    event.tags.some((t) => t[0] === "d" && t[1] === "") &&
    verifyEvent(event)
  );
}

/** The bundle event's sub-kind marker: live, revoked, or something unknown. */
export function bundleMarker(event: NostrEvent): string | undefined {
  return event.tags.find((t) => t[0] === "vsk")?.[1];
}

/** Whether a coordinate event is the revocation tombstone (CORD-05 §2). */
export function isBundleTombstone(event: NostrEvent): boolean {
  return bundleMarker(event) === VSK_INVITE_REVOKED;
}

/**
 * Verify and decrypt a fetched bundle event.
 *
 * The coordinate is the anti-squat guard — a different author is a different
 * coordinate — but the signature, author and empty `d` are checked anyway, so a
 * relay handing back garbage is refused rather than parsed.
 */
export function parseBundleEvent(
  event: NostrEvent,
  expectedSigner: string,
  token: Uint8Array,
): InviteBundle {
  if (!isBundleCoordinateEvent(event, expectedSigner)) {
    throw new InviteError("bad-bundle", "not a valid invite bundle event");
  }
  const vsk = bundleMarker(event);
  if (vsk === VSK_INVITE_REVOKED) {
    throw new InviteError("revoked", "this invite link has been revoked");
  }
  if (vsk !== VSK_INVITE_LIVE) {
    throw new InviteError("bad-bundle", `unknown bundle marker: ${vsk}`);
  }
  let bundle: InviteBundle;
  try {
    // The library's `decryptBundle`: the same key (`concord/invite-key`) and
    // NIP-44 open, plus the CORD-02 Appendix B plaintext ceiling. Its own
    // `validateInviteBundle` is NOT used — see `validateBundle` above.
    bundle = decryptBundle(event.content, token) as InviteBundle;
  } catch (error) {
    throw new InviteError(
      "bad-bundle",
      `bundle would not decrypt: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return validateBundle(bundle);
}

// ── The fragment codec (CORD-05 §3) ─────────────────────────────────────────

/**
 * The stock relay dictionary, generation 4.
 *
 * `@applesauce/concord`'s table, re-exported: **it is not a relay choice.** A
 * link minted with the stock flag carries ZERO relay bytes —
 * the four primaries are implied by a single bit — so a client without this
 * table cannot decode where the bundle lives. It is protocol data, versioned by
 * the fragment's own format byte, shipped identically by Vector and Soapbox.
 * grimoire connects to these only while fetching that one bundle; nothing else
 * here ever reads them.
 */
export const RELAY_DICTIONARY: Record<number, string> = LIB_RELAY_DICTIONARY;

/** The stock set the flags bit selects (dictionary ids 1–4, in order). */
export const STOCK_RELAYS: string[] = LIB_STOCK_RELAYS;

/** flags bit 0: the stock set is in use, zero relay bytes follow. */
const FLAG_STOCK_SET = 0x01;

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Decode an invite fragment into its token and bootstrap relays.
 *
 * Kept rather than delegated to the library's `decodeFragment`, which differs
 * on inputs this one accepts (CORD-05 §3): it reads strict unpadded base64url
 * where this tolerates padding, the standard alphabet and surrounding space;
 * it drops a decoded relay that is not a `ws(s)://` URL; and it throws plain
 * `Error`s where callers and tests key on `InviteError("bad-fragment")` and the
 * "older link format" message. None of those differences is a §3 rule we
 * could cite to justify refusing a link that opens today.
 */
export function decodeFragment(fragment: string): {
  token: Uint8Array;
  relays: string[];
} {
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(fragment.trim());
  } catch {
    throw new InviteError("bad-fragment", "fragment is not base64url");
  }
  let o = 0;
  const need = (n: number) => {
    if (o + n > bytes.length) {
      throw new InviteError("bad-fragment", "fragment truncated");
    }
  };
  need(2);
  const version = bytes[o++];
  if (version < FRAGMENT_VERSION) {
    // A client MAY refuse a lower version rather than decode it against the
    // wrong dictionary generation (CORD-05 §3).
    throw new InviteError(
      "bad-fragment",
      `this invite uses an older link format (version ${version})`,
    );
  }
  if (version > FRAGMENT_VERSION) {
    throw new InviteError(
      "bad-fragment",
      `this invite uses link format ${version}, newer than this client reads`,
    );
  }
  const flags = bytes[o++];

  const relays: string[] = [];
  if (flags & FLAG_STOCK_SET) {
    relays.push(...STOCK_RELAYS);
  } else {
    need(1);
    const count = bytes[o++];
    if (count > MAX_BOOTSTRAP_RELAYS) {
      throw new InviteError("bad-fragment", "too many bootstrap relays");
    }
    const decoder = new TextDecoder();
    for (let i = 0; i < count; i++) {
      need(1);
      const lead = bytes[o++];
      if (lead >= 1 && lead <= 254) {
        const url = RELAY_DICTIONARY[lead];
        // An unknown dictionary id is SKIPPED rather than fatal: the dictionary
        // grows, and a link naming one relay this build has not heard of still
        // resolves through the others.
        if (url) relays.push(url);
        continue;
      }
      need(1);
      const len = bytes[o++];
      need(len);
      const text = decoder.decode(bytes.slice(o, o + len));
      o += len;
      relays.push(lead === 255 ? text : `wss://${text}`);
    }
  }

  need(TOKEN_BYTES);
  const token = bytes.slice(o, o + TOKEN_BYTES);
  o += TOKEN_BYTES;
  if (o !== bytes.length) {
    throw new InviteError("bad-fragment", "trailing bytes in fragment");
  }
  return { token, relays };
}

// ── The link (CORD-05 §2) ───────────────────────────────────────────────────

export const INVITE_PATH_PREFIX = "/invite/";

/** A parsed invite link: the bundle's coordinate plus the fragment's secrets. */
export interface ParsedInviteLink {
  /** The link signer's pubkey (hex) — the bundle's coordinate author. */
  linkSigner: string;
  token: Uint8Array;
  bootstrapRelays: string[];
  naddr: string;
}

/** The bare naddr of a link signer's bundle coordinate (empty `d`). */
export function bundleNaddr(linkSignerPk: string): string {
  return nip19.naddrEncode({
    kind: KIND_INVITE_BUNDLE,
    pubkey: linkSignerPk,
    identifier: "",
  });
}

/** The link-signer pubkey an naddr names, or undefined if it names no bundle. */
function naddrToSigner(naddr: string): string | undefined {
  try {
    const decoded = nip19.decode(naddr);
    if (decoded.type !== "naddr") return undefined;
    const data = decoded.data;
    if (data.kind !== KIND_INVITE_BUNDLE || data.identifier !== "") {
      return undefined;
    }
    return data.pubkey;
  } catch {
    return undefined;
  }
}

/**
 * Parse an invite from a full URL (`…/invite/<naddr>#<fragment>`) or the
 * domain-agnostic bare form (`<naddr>#<fragment>`).
 *
 * The base is cosmetic: only the naddr and the fragment are protocol, so the
 * same link opens on any deeplink domain. Returns undefined for anything that
 * is not recognizably an invite, so a caller can fall through to other parsers.
 */
export function parseInviteLink(input: string): ParsedInviteLink | undefined {
  const trimmed = input.trim();
  let naddr: string | undefined;
  let fragment: string | undefined;

  if (/^naddr1[a-z0-9]+#.+$/i.test(trimmed)) {
    const [head, ...rest] = trimmed.split("#");
    naddr = head;
    fragment = rest.join("#");
  } else {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return undefined;
    }
    if (!url.pathname.startsWith(INVITE_PATH_PREFIX)) return undefined;
    naddr = decodeURIComponent(
      url.pathname.slice(INVITE_PATH_PREFIX.length),
    ).replace(/\/$/, "");
    fragment = url.hash.replace(/^#/, "");
  }

  if (!naddr || !fragment) return undefined;
  const linkSigner = naddrToSigner(naddr);
  if (!linkSigner) return undefined;
  const { token, relays } = decodeFragment(fragment);
  return { linkSigner, token, bootstrapRelays: relays, naddr };
}

// ── What an invite is worth, given what the member already holds ────────────

/**
 * An invite's standing against the vault:
 *
 * - `new` — a community the member does not hold. The only kind that is an
 *   invitation in the ordinary sense.
 * - `catch-up` — one they DO hold, whose bundle carries something they lack: a
 *   fresher root epoch (an admin healing a stranded member), or a private
 *   channel key they were granted since, or one at a newer channel epoch.
 *   Still worth acting on, and worth counting.
 * - `held` — everything the bundle carries is already in hand. Nothing to do,
 *   so it should not be counted or dressed up as something waiting.
 *
 * A LOWER root epoch is never a catch-up whatever channels it names: it is a
 * stale bundle, and accepting could only move the membership backwards.
 */
export type InviteStanding = "new" | "catch-up" | "held" | "mismatch";

/**
 * CORD-05 §1: "A bundle for a Community the client already holds may only fill
 * gaps, never steer: its `community_root`, `control_pk`, and `root_epoch` MUST
 * match the held entry, or the bundle is refused for that Community." The base
 * advances by exactly one route — a CORD-06 rekey whose `prevcommit` proves it
 * extends the very key held — so a bundle at ANOTHER epoch, higher or lower, is
 * a mismatch rather than a catch-up: an admin healing a stranded member does it
 * with a rotation, and a bundle that could move the root could seat the member
 * on an attacker's planes.
 */
export function bundleMatchesHeld(
  bundle: InviteBundle,
  held: { root: Uint8Array; rootEpoch: bigint; controlPk?: string },
  toHex: (bytes: Uint8Array) => string,
): boolean {
  let bundleEpoch: bigint;
  try {
    bundleEpoch = BigInt(bundle.root_epoch);
  } catch {
    return false;
  }
  if (bundleEpoch !== held.rootEpoch) return false;
  if (
    typeof bundle.community_root !== "string" ||
    bundle.community_root.toLowerCase() !== toHex(held.root).toLowerCase()
  ) {
    return false;
  }
  const offered =
    typeof bundle.control_pk === "string"
      ? bundle.control_pk.toLowerCase()
      : undefined;
  return offered === held.controlPk?.toLowerCase();
}

export function inviteStanding(
  bundle: InviteBundle,
  held:
    | {
        root: Uint8Array;
        rootEpoch: bigint;
        controlPk?: string;
        privateChannels: ReadonlyArray<{ id: Uint8Array; epoch: bigint }>;
      }
    | undefined,
  toHex: (bytes: Uint8Array) => string,
): InviteStanding {
  if (!held) return "new";
  if (!bundleMatchesHeld(bundle, held, toHex)) return "mismatch";

  const heldChannels = new Map(
    held.privateChannels.map((ch) => [toHex(ch.id).toLowerCase(), ch.epoch]),
  );
  for (const channel of Array.isArray(bundle.channels) ? bundle.channels : []) {
    if (!channel || typeof channel.id !== "string") continue;
    // A public grant repeats the root (CORD-05 §1): nothing to catch up on.
    if (
      typeof channel.key === "string" &&
      channel.key.toLowerCase() === bundle.community_root.toLowerCase()
    ) {
      continue;
    }
    const mine = heldChannels.get(channel.id.toLowerCase());
    let offered: bigint;
    try {
      offered = BigInt(channel.epoch);
    } catch {
      continue;
    }
    if (mine === undefined || offered > mine) return "catch-up";
  }
  return "held";
}
