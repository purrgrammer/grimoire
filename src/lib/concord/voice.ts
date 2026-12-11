/**
 * Concord voice — CORD-07. Wire format and pure decisions; no I/O state.
 *
 * Ported from armada `src/concord-v2/lib/voice.ts`. Every Channel is callable:
 * two sub-keys derive from the Channel's own secret and epoch (see `derive.ts`)
 * — `voice_key`, whose pk IS the SFU room name and whose sk signs token grants,
 * and `voice_media_key`, the root every publisher's frame key comes from.
 * Anyone holding the Channel's key can mint a token from a BLIND broker and
 * connect; media is end-to-end encrypted under keys only members derive, so the
 * broker and the SFU forward ciphertext and nothing else.
 *
 * Who is in a call is announced over the Channel itself (§4): ephemeral
 * kind-23313 rumors in 21059 wraps at the Channel's own address, sealed like
 * every Chat rumor, so relays and brokers stay blind. The `broker` tag on live
 * presence is the rendezvous hint (§5).
 *
 * Two shapes here are ARMADA CLIENT EXTENSIONS rather than CORD-07: the `hand`
 * and `react` tags. Both ride additively on the presence rumor (CORD-02 §6), so
 * they spend no frozen kind and a client that does not know them ignores them.
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { finalizeEvent } from "nostr-tools/pure";

import type { GroupKey } from "@/lib/concord/derive";
import { bytesToHex, hexToBytes, random32 } from "@/lib/concord/derive";
import { KIND_VOICE_PRESENCE } from "@/lib/concord/kinds";
import type { OpenedEvent } from "@/lib/concord/stream";
import {
  EMPTY_ROSTER,
  verifiedAuthorOf,
  type CallReaction,
  type CallRoster,
  type ElsewhereEntry,
  type RosterEntry,
} from "@/lib/call/roster";

// ── Protocol constants (CORD-07) ─────────────────────────────────────────────

/** NIP-98-style HTTP-auth event kind — the token grant's carrier (§2). */
export const KIND_HTTP_AUTH = 27235;
/** Publish a `joined` on join and every 30 seconds thereafter (§4). */
export const VOICE_HEARTBEAT_MS = 30_000;
/** A `joined` older than 90s (three missed heartbeats) counts as absent (§4). */
export const VOICE_STALE_MS = 90_000;
/**
 * A presence dated more than 60s ahead of our clock is dropped (§4): it would
 * otherwise outlast its author's next `left`.
 */
export const VOICE_MAX_AHEAD_MS = 60_000;
/**
 * A presence dated more than 5 minutes behind our clock is dropped (§4), so a
 * replay can't stand in for a live member.
 */
export const VOICE_MAX_BEHIND_MS = 5 * 60_000;
/** Bound the broker candidates taken from (untrusted) presence hints (§5). */
export const MAX_VOICE_BROKERS = 3;

/**
 * The delay until the next heartbeat: 80–100% of §4's 30s.
 *
 * Jittered so members who joined together — everyone in a channel remounting
 * after a rekey — don't stay phase-locked and beat the relays in synchronized
 * bursts. DOWNWARD only, and that direction is the point: at or under 30s three
 * missed heartbeats still fit inside the 90s staleness window, so the margin
 * only widens. Jittering above 30s would shrink it to two missed heartbeats and
 * make members flicker out of rosters.
 */
export function heartbeatDelayMs(random: () => number = Math.random): number {
  return VOICE_HEARTBEAT_MS * (0.8 + random() * 0.2);
}

const ASCII = new TextEncoder();

// ── Origins (§5) ─────────────────────────────────────────────────────────────

/**
 * The RFC 6454 ASCII serialization of an https origin: lowercase scheme and
 * host, default port omitted, no path and no trailing slash — one canonical
 * byte-form, or two clients hash different strings for one broker and the §5
 * tie-break never settles. Returns null for anything that is not a clean https
 * origin; a broker endpoint carries a bearer credential, so plaintext http is
 * refused outright.
 */
export function canonicalOrigin(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host) return null;
  const port = url.port && url.port !== "443" ? `:${url.port}` : "";
  return `https://${host}${port}`;
}

/**
 * The §5 tie-break rank of a broker origin for a room:
 * `sha256(voice_room[32] || utf8(origin))`, compared as hex — smallest wins.
 * Grindable by design; that buys an attacker nothing the (already untrusted)
 * hint does not already grant.
 */
export function brokerRank(roomHex: string, origin: string): string {
  const originBytes = ASCII.encode(origin);
  const pre = new Uint8Array(32 + originBytes.length);
  pre.set(hexToBytes(roomHex), 0);
  pre.set(originBytes, 32);
  return bytesToHex(sha256(pre));
}

/** Order candidate origins by the §5 tie-break (canonicalized, deduped). */
export function orderBrokers(roomHex: string, origins: string[]): string[] {
  const canonical = [
    ...new Set(
      origins.map(canonicalOrigin).filter((o): o is string => Boolean(o)),
    ),
  ];
  return canonical.sort((a, b) =>
    brokerRank(roomHex, a) < brokerRank(roomHex, b) ? -1 : 1,
  );
}

// ── The broker (§2) ──────────────────────────────────────────────────────────

/** The broker's capability probe: `GET <origin>/.well-known/concord/av` → 204. */
export function avCapabilityUrl(origin: string): string {
  return `${origin}/.well-known/concord/av`;
}

/** The broker's token endpoint for a room. */
export function avTokenUrl(origin: string, roomHex: string): string {
  return `${origin}/.well-known/concord/av/${roomHex}`;
}

/** A minted SFU token: the JWT, the SFU ws url, and the assigned identity. */
export interface AvToken {
  token: string;
  url: string;
  /** The broker-assigned random SFU identity — announced in presence (§4). */
  identity: string;
  /**
   * The broker origin that actually minted this token. Not always the one the
   * rendezvous picked: when that broker is unreachable we fall through to the
   * next candidate, and it is THIS origin that must ride presence as the §5
   * hint — announcing the one we failed to reach would send everyone else to a
   * broker that is not hosting the call.
   */
  origin: string;
}

/**
 * Sign the token grant (§2): a kind-27235 event self-signed with `voice_key.sk`,
 * so `event.pubkey` equals the room name. The grant lives only in the
 * Authorization header; it never touches a relay.
 *
 * The `nonce` tag carries 32 fresh random bytes. Every member of a Channel
 * derives and signs with the SAME `voice_key.sk`, so without it two members
 * joining one room in the same second build byte-identical events — same id —
 * and the broker's anti-replay set (which keys on the id) rejects whichever
 * arrives second. NIP-98, whose shape this borrows, never needs one: each
 * request there is signed by its own user's key.
 */
export function signAvGrant(voice: GroupKey, url: string): string {
  const event = finalizeEvent(
    {
      kind: KIND_HTTP_AUTH,
      content: "",
      tags: [
        ["u", url],
        ["method", "GET"],
        ["nonce", bytesToHex(random32())],
      ],
      created_at: Math.floor(Date.now() / 1000),
    },
    voice.sk,
  );
  return btoa(JSON.stringify(event));
}

/** How long to wait on a capability probe / a token mint. */
const PROBE_TIMEOUT_MS = 5_000;
const MINT_TIMEOUT_MS = 8_000;

/** Probe a broker's capability endpoint. */
export async function probeAvBroker(
  origin: string,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const res = await fetch(avCapabilityUrl(origin), {
      signal: AbortSignal.any([
        ...(signal ? [signal] : []),
        AbortSignal.timeout(PROBE_TIMEOUT_MS),
      ]),
    });
    return res.status === 204 || res.ok;
  } catch {
    return false;
  }
}

/**
 * Fetch an SFU token from a blind broker (§2). The response shape is validated
 * and the SFU url must be `wss://` — the broker is untrusted rendezvous input,
 * and while E2EE bounds a hostile one to metadata there is no reason to accept
 * a plaintext signaling downgrade.
 */
export async function fetchAvToken(
  origin: string,
  voice: GroupKey,
): Promise<AvToken> {
  const url = avTokenUrl(origin, voice.pk);
  const res = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Concord ${signAvGrant(voice, url)}` },
    signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`voice token request failed: HTTP ${res.status}`);
  }
  const data = (await res.json()) as Record<string, unknown>;
  const token = typeof data.token === "string" ? data.token : "";
  const sfuUrl = typeof data.url === "string" ? data.url : "";
  const identity = typeof data.identity === "string" ? data.identity : "";
  if (!token || !sfuUrl || !identity) {
    throw new Error("voice token response missing token, url, or identity");
  }
  if (!/^wss:\/\//i.test(sfuUrl)) {
    throw new Error("broker returned a non-wss SFU url");
  }
  return { token, url: sfuUrl, identity, origin };
}

/**
 * Mint from the first candidate that answers, in §5 rendezvous order.
 *
 * The capability probe only says a broker was reachable a moment ago; it can
 * still fail to mint — restarting, at capacity, or its SFU gone. Without a
 * fall-through that is a dead end, since a client resolves one broker per join
 * and has nothing to retry against. It is also what lets a broker shed load
 * honestly: refusing a room it does not host now moves the caller on instead of
 * stranding them.
 *
 * Rejections are not sorted by kind — a grant this room's key cannot satisfy
 * fails everywhere, so trying the rest costs a few requests once, while
 * treating a 503 as fatal would cost the call.
 */
export async function fetchAvTokenFromAny(
  origins: string[],
  voice: GroupKey,
): Promise<AvToken> {
  const candidates = [...new Set(origins.filter(Boolean))];
  if (candidates.length === 0) {
    throw new Error("no voice server to request a token from");
  }
  let lastError: unknown;
  for (const origin of candidates) {
    try {
      return await fetchAvToken(origin, voice);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("no reachable voice server");
}

// ── Presence (§4) ────────────────────────────────────────────────────────────

/**
 * What a member is sharing, from the `video` tag (§4): `screen` while they
 * share their screen, `camera` while their camera is on.
 */
export type VoiceVideo = "screen" | "camera";

/** One member's latest presence, as opened from the Channel's stream. */
export interface VoicePresenceEntry {
  author: string;
  status: "joined" | "left";
  /** The broker-assigned SFU identity (a brokered joined only). */
  identity?: string;
  /** The broker origin hint, canonicalized (a brokered joined only). */
  broker?: string;
  /**
   * The transport a joined names in place of `identity`/`broker` (§4
   * Transports), e.g. `iroh`. Absent for a brokered call. Grimoire speaks only
   * the brokered transport, but MUST NOT drop presence for one it doesn't.
   */
  transport?: string;
  /** An iroh EndpointId, 64 lowercase hex (normalized from either case). */
  endpoint?: string;
  /** `["muted"]` — or `["deafened"]`, which implies it (§4). */
  muted?: boolean;
  /** `["deafened"]` (§4). */
  deafened?: boolean;
  /** `["video", "screen" | "camera"]` (§4); empty when sharing nothing. */
  video?: VoiceVideo[];
  /**
   * Whether this member has their hand raised (joined only) — an ARMADA CLIENT
   * EXTENSION, not CORD-07. Sticky state: carried on every heartbeat and healed
   * by the same staleness window, so its absence means lowered.
   */
  hand?: boolean;
  /** Millisecond ordering basis (CORD-02 §4). */
  ms: number;
  /**
   * When this presence ARRIVED, on our own clock. §4 times staleness from
   * this, not from the author's stamp, so a member whose clock runs behind
   * isn't aged out between heartbeats.
   */
  arrived: number;
  /**
   * When this member's CURRENT stay in the call began (§7): the earlier of the
   * stay-opening `joined`'s own date and when we first heard it. Set on a
   * `joined` by the presence service ({@link stayStart}); absent otherwise.
   */
  since?: number;
  /** The rumor id. Kept for dedup; it breaks no tie (§4: no later = nothing). */
  rumorId: string;
}

/**
 * The presence tags a rumor carries beyond the channel/epoch binding. `hand` is
 * the Armada extension; it is emitted only while joined and only when raised.
 */
export function presenceTags(
  status: "joined" | "left",
  identity?: string,
  broker?: string,
  opts?: { hand?: boolean },
): string[][] {
  const tags: string[][] = [];
  if (status === "joined" && identity) tags.push(["identity", identity]);
  if (status === "joined" && broker) tags.push(["broker", broker]);
  if (status === "joined" && opts?.hand) tags.push(["hand", "1"]);
  return tags;
}

/**
 * The max byte length of a reaction's emoji payload, and of an SFU identity /
 * broker hint. All three are untrusted member input on an unstored event, so
 * each is bounded — generously enough for any single emoji (ZWJ sequences
 * included) or a short shortcode.
 */
const MAX_REACTION_LEN = 64;
const MAX_NONCE_LEN = 128;
const MAX_IDENTITY_LEN = 128;
const MAX_BROKER_LEN = 512;

/**
 * A transient in-call emoji reaction, as opened from the Channel's stream.
 *
 * The shape is the neutral one (`src/lib/call/roster.ts`); what is Concord's is
 * that it arrives as a NIP-30 `emoji` tag on a sealed presence rumor rather
 * than stuffed into the `react` tag, so a renderer that already understands
 * chat understands this too.
 */
export type VoiceReactionEntry = CallReaction;

/**
 * The tag an in-call emoji rides — an ARMADA CLIENT EXTENSION. A reaction is
 * fire-and-forget, so it travels as an additive `["react", emoji, nonce]` tag on
 * an off-cycle `joined` (which doubles as a heartbeat). Receivers fire it once
 * per unseen nonce and never fold it into state.
 */
export function reactionTag(emoji: string, nonce: string): string[] {
  return ["react", emoji, nonce];
}

/**
 * The NIP-30 declaration for a custom emoji used in a reaction.
 *
 * `shortcode` is bare — no colons — exactly as NIP-30 spells it; the `react`
 * tag carries the `:shortcode:` form that appears in the text.
 */
export function reactionEmojiTag(shortcode: string, url: string): string[] {
  return ["emoji", shortcode, url];
}

/** How long a custom emoji's URL may be. Untrusted, unstored member input. */
const MAX_EMOJI_URL_LEN = 512;
const MAX_SHORTCODE_LEN = 64;

/**
 * The image a `:shortcode:` reaction names, if the rumor declared one.
 *
 * Only https is accepted: this is a URL a fellow member chose, and it is about
 * to be loaded by every client in the call — an http one would be a mixed-content
 * failure at best and a plaintext beacon at worst.
 */
function reactionCustomEmoji(
  emoji: string,
  tags: string[][],
): { shortcode: string; url: string } | undefined {
  const match = /^:([^\s:]{1,64}):$/.exec(emoji);
  if (!match) return undefined;
  const shortcode = match[1];
  for (const tag of tags) {
    if (tag[0] !== "emoji") continue;
    if (tag[1] !== shortcode) continue;
    const url = tag[2];
    if (typeof url !== "string" || url.length > MAX_EMOJI_URL_LEN) continue;
    if (!/^https:\/\//i.test(url)) continue;
    if (shortcode.length > MAX_SHORTCODE_LEN) continue;
    return { shortcode, url };
  }
  return undefined;
}

/**
 * Parse an opened kind-23313 rumor's reaction tag, or null when it carries none
 * (a plain heartbeat) or a malformed one. The channel/epoch binding is checked
 * by the caller, like every Chat rumor.
 */
export function parseReaction(opened: OpenedEvent): VoiceReactionEntry | null {
  if (opened.kind !== KIND_VOICE_PRESENCE) return null;
  const tag = opened.tags.find((t) => t[0] === "react");
  if (!tag) return null;
  const emoji = tag[1];
  const nonce = tag[2];
  if (typeof emoji !== "string" || emoji.length === 0) return null;
  // Bound the payload — REJECT rather than truncate, so two clients never
  // disagree on what floated.
  if (ASCII.encode(emoji).length > MAX_REACTION_LEN) return null;
  if (
    typeof nonce !== "string" ||
    nonce.length === 0 ||
    nonce.length > MAX_NONCE_LEN
  ) {
    return null;
  }
  const custom = reactionCustomEmoji(emoji, opened.tags);
  return {
    author: opened.author,
    emoji,
    nonce,
    ms: opened.ms,
    ...(custom ? { custom } : {}),
  };
}

/** An iroh EndpointId: 64 hex digits, read in either case (§4). */
const ENDPOINT_RE = /^[0-9a-f]{64}$/i;
const MAX_TRANSPORT_LEN = 32;

/**
 * Parse an opened kind-23313 rumor into a presence entry, or null when it is
 * malformed. The channel/epoch binding is the caller's job.
 *
 * `arrived` is when it reached us, on our clock — the staleness basis (§4).
 *
 * A `joined` names one of two shapes (§4 Transports): a brokered call's
 * `identity` (+ `broker`), or `["transport", <name>]` in their place — iroh
 * with an `endpoint`. A transport grimoire doesn't speak is still presence:
 * the member is in the call elsewhere, and dropping them is what §4 forbids.
 * An iroh `joined` whose endpoint isn't 64 hex digits is dropped (§4).
 */
export function parsePresence(
  opened: OpenedEvent,
  arrived: number = Date.now(),
): VoicePresenceEntry | null {
  if (opened.kind !== KIND_VOICE_PRESENCE) return null;
  if (opened.content !== "joined" && opened.content !== "left") return null;
  const status = opened.content;
  const tag = (name: string) => opened.tags.find((t) => t[0] === name)?.[1];
  const base = {
    author: opened.author,
    status,
    ms: opened.ms,
    arrived,
    rumorId: opened.rumorId,
  } as const;
  if (status === "left") return { ...base, hand: false };

  const rawTransport = tag("transport");
  let identity: string | undefined;
  let broker: string | undefined;
  let transport: string | undefined;
  let endpoint: string | undefined;
  if (rawTransport !== undefined) {
    if (
      typeof rawTransport !== "string" ||
      rawTransport.length === 0 ||
      rawTransport.length > MAX_TRANSPORT_LEN
    ) {
      return null;
    }
    transport = rawTransport.toLowerCase();
    const rawEndpoint = tag("endpoint");
    if (typeof rawEndpoint === "string" && ENDPOINT_RE.test(rawEndpoint)) {
      endpoint = rawEndpoint.toLowerCase();
    }
    // §4: an iroh joined whose endpoint isn't 64 hex digits is dropped.
    if (transport === "iroh" && !endpoint) return null;
  } else {
    const rawIdentity = tag("identity");
    identity =
      typeof rawIdentity === "string" &&
      rawIdentity.length > 0 &&
      rawIdentity.length <= MAX_IDENTITY_LEN
        ? rawIdentity
        : undefined;
    // A brokered `joined` naming no identity claims nothing an SFU participant
    // can be matched against, and names no other transport: not a presence.
    if (!identity) return null;
    const rawBroker = tag("broker");
    broker =
      typeof rawBroker === "string" && rawBroker.length <= MAX_BROKER_LEN
        ? (canonicalOrigin(rawBroker) ?? undefined)
        : undefined;
  }

  // §4: deafened implies muted — a reader treats `["deafened"]` as muted too.
  const deafened = opened.tags.some((t) => t[0] === "deafened");
  const muted = deafened || opened.tags.some((t) => t[0] === "muted");
  const video: VoiceVideo[] = [];
  for (const t of opened.tags) {
    if (t[0] !== "video") continue;
    if ((t[1] === "screen" || t[1] === "camera") && !video.includes(t[1])) {
      video.push(t[1]);
    }
  }
  video.sort();
  const hand = opened.tags.some((t) => t[0] === "hand" && t[1] === "1");
  return {
    ...base,
    ...(identity !== undefined ? { identity } : {}),
    ...(broker !== undefined ? { broker } : {}),
    ...(transport !== undefined ? { transport } : {}),
    ...(endpoint !== undefined ? { endpoint } : {}),
    muted,
    deafened,
    video,
    hand,
  };
}

/**
 * The start of the stay a `joined` belongs to (§7): carried over while the
 * author's held presence is a fresh `joined` (the same stay continuing),
 * otherwise this `joined` begins one — "that stay starting at the earlier of
 * the `joined`'s own date and when the receiver first heard it".
 */
export function stayStart(
  prev: VoicePresenceEntry | undefined,
  next: VoicePresenceEntry,
): number | undefined {
  if (next.status !== "joined") return undefined;
  if (
    prev &&
    prev.status === "joined" &&
    next.arrived - prev.arrived <= VOICE_STALE_MS
  ) {
    return prev.since ?? Math.min(prev.ms, prev.arrived);
  }
  return Math.min(next.ms, next.arrived);
}

/**
 * Whether a presence stamped `ms` may be taken at all, judged on our clock at
 * arrival (§4): not more than 60s ahead, not more than 5 minutes behind.
 */
export function presenceInWindow(ms: number, nowMs: number): boolean {
  return ms <= nowMs + VOICE_MAX_AHEAD_MS && ms >= nowMs - VOICE_MAX_BEHIND_MS;
}

/**
 * A verified-present participant: one fresh `joined` per author.
 *
 * The fold's shape is protocol-neutral (`src/lib/call/roster.ts`) — the stage
 * renders NIP-29 spaces off the same one — so it is defined there and named
 * here. What is CORD-07's own is how the entries are PROVEN: presence rumors,
 * a staleness window, and a claim that can be contested.
 */
export type VoicePresent = RosterEntry;
export type VoiceElsewhere = ElsewhereEntry;
export type VoicePresenceFold = CallRoster;

/** The stable empty fold, so idle callers keep constant props. */
export const EMPTY_VOICE_FOLD: VoicePresenceFold = EMPTY_ROSTER;

/**
 * Fold raw presence entries: per author the latest wins (§4 — strictly later
 * ms; one no later than the held presence changes nothing, so on a tie the
 * first held stays), then a `joined` that ARRIVED longer ago than the
 * staleness window counts as absent.
 *
 * Brokered members land in `present`; a member on a transport grimoire doesn't
 * speak lands in `elsewhere` — still in the call, on another transport, and
 * never a claimant of an SFU identity or a rendezvous hint.
 */
export function foldVoicePresence(
  entries: VoicePresenceEntry[],
  nowMs: number,
): VoicePresenceFold {
  const latest = new Map<string, VoicePresenceEntry>();
  for (const e of entries) {
    const prev = latest.get(e.author);
    if (!prev || newerPresence(e, prev)) latest.set(e.author, e);
  }
  const present: VoicePresent[] = [];
  const elsewhere: VoiceElsewhere[] = [];
  const claims = new Map<string, string[]>();
  for (const e of latest.values()) {
    if (e.status !== "joined") continue;
    if (nowMs - e.arrived > VOICE_STALE_MS) continue;
    const media = {
      muted: e.muted ?? false,
      deafened: e.deafened ?? false,
      video: e.video ?? [],
      since: e.since ?? Math.min(e.ms, e.arrived),
    };
    if (e.transport !== undefined) {
      elsewhere.push({
        author: e.author,
        transport: e.transport,
        ...(e.endpoint !== undefined ? { endpoint: e.endpoint } : {}),
        ...media,
        ms: e.ms,
      });
      continue;
    }
    if (!e.identity) continue;
    present.push({
      author: e.author,
      identity: e.identity,
      ...(e.broker !== undefined ? { broker: e.broker } : {}),
      hand: e.hand ?? false,
      ...media,
      ms: e.ms,
    });
    const list = claims.get(e.identity);
    if (list) list.push(e.author);
    else claims.set(e.identity, [e.author]);
  }
  const order = (a: { ms: number; author: string }, b: typeof a) =>
    a.ms - b.ms || (a.author < b.author ? -1 : 1);
  present.sort(order);
  elsewhere.sort(order);
  return { present, claims, elsewhere };
}

/**
 * Whether `next` supersedes `prev` for one author (§4): only a strictly later
 * ms. "One dated no later than the presence a receiver holds for its author
 * changes nothing" — so an equal-ms presence, whatever its rumor id, does not
 * replace, and a replayed heartbeat cannot refresh its own arrival time.
 */
export function newerPresence(
  next: VoicePresenceEntry,
  prev: VoicePresenceEntry,
): boolean {
  return next.ms > prev.ms;
}

/**
 * The authors a member in the call SHOULD answer with its own `joined` (§4):
 * one it didn't hold as present, or one now on a new identity or endpoint.
 * `self` is never answered.
 */
export function presenceNewcomers(
  prev: VoicePresenceFold,
  next: VoicePresenceFold,
  self: string,
): string[] {
  const held = new Map<string, string>();
  for (const p of prev.present) held.set(p.author, `i:${p.identity}`);
  for (const p of prev.elsewhere ?? []) {
    held.set(p.author, `e:${p.transport}:${p.endpoint ?? ""}`);
  }
  const out: string[] = [];
  const check = (author: string, key: string) => {
    if (author !== self && held.get(author) !== key) out.push(author);
  };
  for (const p of next.present) check(p.author, `i:${p.identity}`);
  for (const p of next.elsewhere ?? []) {
    check(p.author, `e:${p.transport}:${p.endpoint ?? ""}`);
  }
  return out;
}

/** How soon to answer a newcomer: "within a couple of seconds, jittered" (§4). */
export function newcomerAnswerDelayMs(
  random: () => number = Math.random,
): number {
  return 500 + random() * 1_500;
}

/** Every member's current stay start, on any transport (§7). */
export function staysOf(fold: VoicePresenceFold): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of [...fold.present, ...(fold.elsewhere ?? [])]) {
    if (p.since !== undefined) out.set(p.author, p.since);
  }
  return out;
}

/** Everyone a fold shows in the call, on any transport (`voice-count.ts`). */
export { inCallCount } from "@/lib/concord/voice-count";

// The author behind an SFU identity is the neutral roster's question, not
// CORD-07's: NIP-29 asks it too, and gets a single claimant every time because
// the relay minted the identity. Re-exported so §4/§7 code reads unchanged.
export { verifiedAuthorOf };

/**
 * The §5 rendezvous decision: if anyone is present, their brokers (ordered by
 * the tie-break) are the candidates; an empty room falls back to the client's
 * own defaults, in their stated order. Presence hints are untrusted input from
 * fellow members, so they are canonicalized and capped.
 */
export function rendezvousCandidates(
  roomHex: string,
  fold: VoicePresenceFold,
  defaults: string[],
): string[] {
  const occupied = orderBrokers(
    roomHex,
    fold.present.map((p) => p.broker).filter((b): b is string => Boolean(b)),
  ).slice(0, MAX_VOICE_BROKERS);
  const own = defaults
    .map(canonicalOrigin)
    .filter((o): o is string => Boolean(o));
  // Occupied origins first (join the call where it is), own defaults as the
  // fallback when the room is empty or those brokers are unreachable.
  return [...new Set([...occupied, ...own])];
}

/**
 * Whether a call we are connected to on `connected` should migrate to a broker
 * presence shows as occupied (§5 split healing). Two subsets of one call on two
 * brokers — simultaneous joins into an empty room — heal by the same tie-break:
 * whoever is on the losing origin moves.
 *
 * `exclude` is the caller's memory of origins that did NOT work for this call —
 * every origin already tried and abandoned, including the ones a mint fell
 * through. Without it this is a rejoin loop rather than a heal: a broker can
 * probe healthy, appear in a fellow member's hint, and still refuse to mint for
 * us, so we fall back to where we were, see the same winner on the next fold,
 * and drop the call again. It is also the bound on a ground hint — an origin
 * mined to win the tie-break steers an already-connected client exactly once,
 * and never again for this call.
 */
export function migrationTarget(
  roomHex: string,
  fold: VoicePresenceFold,
  connected: string,
  exclude: Iterable<string> = [],
): string | undefined {
  const ours = canonicalOrigin(connected);
  if (!ours) return undefined;
  const barred = new Set(
    [...exclude, connected]
      .map(canonicalOrigin)
      .filter((o): o is string => Boolean(o)),
  );
  const occupied = orderBrokers(
    roomHex,
    fold.present.map((p) => p.broker).filter((b): b is string => Boolean(b)),
  );
  const winner = occupied[0];
  if (!winner || barred.has(winner)) return undefined;
  return brokerRank(roomHex, winner) < brokerRank(roomHex, ours)
    ? winner
    : undefined;
}
