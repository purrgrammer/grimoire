/**
 * Who is in a call, and saying that we are (CORD-07 §4).
 *
 * Presence is announced over the Channel itself — an ephemeral kind-23313 rumor,
 * sealed encrypted, in a 21059 wrap at the Channel's own stream address — so
 * relays and brokers learn nothing about who is talking to whom. It is
 * subscription-only: nothing here is ever written to Dexie or to the rumor
 * store, because a stored heartbeat would outlive the call it described and the
 * plane invariants those stores enforce are all about durable events.
 *
 * The per-channel `author → latest` memory is MODULE-LEVEL and shared. Presence
 * has no history, so a freshly mounted subscriber starts blind and would wait a
 * full 30s heartbeat to learn who is in the room. Inside a call that is not a
 * cosmetic delay: an unverified identity gets a junk media key (§7), so every
 * remote tile would render silent for the opening seconds. Sharing what another
 * subscriber already learned removes the wait entirely.
 */

import type { NostrEvent } from "nostr-tools";

import { openWrap, checkChannelBinding } from "@/lib/concord/stream";
import { buildRumor, sealRumor, wrapSeal } from "@/lib/concord/stream";
import type { OpenedEvent, StreamSigner } from "@/lib/concord/stream";
import {
  KIND_SEAL_ENCRYPTED,
  KIND_VOICE_DIRECTIVE,
  KIND_VOICE_PRESENCE,
} from "@/lib/concord/kinds";
import {
  parseDirective,
  type VoiceDirective,
} from "@/lib/concord/call-moderation";
import { channelBindingTags } from "@/lib/concord/stream";
import type { Channel } from "@/lib/concord/types";
import {
  EMPTY_VOICE_FOLD,
  foldVoicePresence,
  newerPresence,
  parsePresence,
  parseReaction,
  presenceInWindow,
  presenceTags,
  stayStart,
  reactionTag,
  VOICE_MAX_BEHIND_MS,
  VOICE_STALE_MS,
  type VoicePresenceEntry,
  type VoicePresenceFold,
  type VoiceReactionEntry,
} from "@/lib/concord/voice";
import { subscribeEphemeral } from "@/services/concord-ephemeral";
import { publishWrap } from "@/services/concord-publish";
import { announcesPresenceAt } from "@/lib/concord/call-sync";

/** How often the fold is recomputed so stale members age out on their own. */
const DECAY_MS = VOICE_STALE_MS / 6;

/** How long a reaction floats before it is aged out, and the dedup bound. */
const REACTION_TTL_MS = 4_000;
const REACTION_SEEN_MAX = 512;

interface ChannelPresence {
  /** author → their latest presence, shared across every subscriber. */
  latest: Map<string, VoicePresenceEntry>;
  fold: VoicePresenceFold;
  foldWatchers: Set<(fold: VoicePresenceFold) => void>;
  reactionWatchers: Set<(reaction: VoiceReactionEntry) => void>;
  /** CORD-07 §7 directives, delivered on arrival (unjudged by the Roster). */
  directiveWatchers: Set<(directive: VoiceDirective) => void>;
  /** Directive rumor ids already delivered, so a re-wrap fires once. */
  seenDirectives: Set<string>;
  /** Reaction nonces already fired, so a replay never floats twice. */
  seen: Set<string>;
  subscribers: number;
  /**
   * The newest view of the channel a watcher handed in. The shared REQ
   * outlives the watcher that opened it, so ingest judges by this, never by
   * the view captured at subscribe time: a Writers ledger that moves (a lock,
   * a reopen) must reach presence already being listened to.
   */
  channel?: Channel;
  /** The addresses the shared REQ listens at, joined: a lock adds one. */
  addresses?: string;
  release?: () => void;
  decay?: ReturnType<typeof setInterval>;
}

/** Keyed by the channel's CURRENT stream address: the epoch is part of it. */
const channels = new Map<string, ChannelPresence>();

function stateFor(streamPk: string): ChannelPresence {
  let state = channels.get(streamPk);
  if (!state) {
    state = {
      latest: new Map(),
      fold: EMPTY_VOICE_FOLD,
      foldWatchers: new Set(),
      reactionWatchers: new Set(),
      directiveWatchers: new Set(),
      seenDirectives: new Set(),
      seen: new Set(),
      subscribers: 0,
    };
    channels.set(streamPk, state);
  }
  return state;
}

function sameMedia(
  p: { muted?: boolean; deafened?: boolean; video?: string[]; since?: number },
  q: typeof p,
): boolean {
  return (
    p.muted === q.muted &&
    p.deafened === q.deafened &&
    p.since === q.since &&
    (p.video ?? []).join(",") === (q.video ?? []).join(",")
  );
}

function sameFold(a: VoicePresenceFold, b: VoicePresenceFold): boolean {
  if (a.present.length !== b.present.length) return false;
  const ae = a.elsewhere ?? [];
  const be = b.elsewhere ?? [];
  if (ae.length !== be.length) return false;
  return (
    a.present.every((p, i) => {
      const q = b.present[i];
      return (
        p.author === q.author &&
        p.identity === q.identity &&
        p.broker === q.broker &&
        p.hand === q.hand &&
        sameMedia(p, q)
      );
    }) &&
    ae.every((p, i) => {
      const q = be[i];
      return (
        p.author === q.author &&
        p.transport === q.transport &&
        p.endpoint === q.endpoint &&
        sameMedia(p, q)
      );
    })
  );
}

function recompute(state: ChannelPresence): void {
  const now = Date.now();
  // Prune held entries so the shared map stays bounded by live-ish members.
  // Staleness is timed from ARRIVAL (§4) and the fold applies it; the memory
  // itself is kept until the entry is stale by arrival AND its STAMP is past
  // the 5-minute replay bound.
  // Anything it out-ranks is dated no later, so is refused at ingest from then
  // on: dropping it earlier would let a replayed older heartbeat re-assert a
  // member who already left.
  for (const [author, entry] of state.latest) {
    if (
      now - entry.arrived > VOICE_STALE_MS &&
      now - entry.ms > VOICE_MAX_BEHIND_MS
    ) {
      state.latest.delete(author);
    }
  }
  const next = foldVoicePresence([...state.latest.values()], now);
  if (sameFold(state.fold, next)) return;
  state.fold = next;
  for (const watcher of [...state.foldWatchers]) watcher(next);
}

/** The presence known for a channel right now, without subscribing. */
export function voicePresenceOf(streamPk: string): VoicePresenceFold {
  return channels.get(streamPk)?.fold ?? EMPTY_VOICE_FOLD;
}

export interface VoiceWatchers {
  onFold?: (fold: VoicePresenceFold) => void;
  onReaction?: (reaction: VoiceReactionEntry) => void;
  onDirective?: (directive: VoiceDirective) => void;
}

/**
 * Watch one channel's call.
 *
 * Refcounted per channel address: several watchers (a sidebar count, an open
 * call) share one decode pass and one ephemeral subscription. The fold is
 * delivered immediately from the shared memory, then on every change.
 */
export function watchChannelVoice(
  relays: readonly string[],
  channel: Channel,
  watchers: VoiceWatchers,
): () => void {
  const streamPk = channel.current.group.pk;
  const state = stateFor(streamPk);
  state.channel = channel;
  if (watchers.onFold) state.foldWatchers.add(watchers.onFold);
  if (watchers.onReaction) state.reactionWatchers.add(watchers.onReaction);
  if (watchers.onDirective) {
    state.directiveWatchers.add(watchers.onDirective);
  }
  state.subscribers += 1;

  // A Locked window's presence moves to its writer address (CORD-03 §1), so
  // that is listened at too; a newer view that moves the ledger re-subscribes.
  const addresses = presenceAddresses(channel);
  const key = addresses.join(",");
  if (state.subscribers === 1 || state.addresses !== key) {
    state.release?.();
    state.addresses = key;
    state.release = subscribeEphemeral(relays, addresses, (event) =>
      ingest(state, state.channel ?? channel, event),
    );
    state.decay ??= setInterval(() => recompute(state), DECAY_MS);
  }
  // Re-fold against the clock BEFORE seeding. The kept memory can be older than
  // the staleness window — a community reopened an hour later — and the decay
  // interval's first tick is 15 seconds away, so emitting the stored fold
  // verbatim shows a call that ended long ago, in the sidebar and in the roster
  // both.
  recompute(state);
  // Then publish at once rather than waiting for a live event to reveal what
  // the shared memory already knows.
  watchers.onFold?.(state.fold);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (watchers.onFold) state.foldWatchers.delete(watchers.onFold);
    if (watchers.onReaction) state.reactionWatchers.delete(watchers.onReaction);
    if (watchers.onDirective) {
      state.directiveWatchers.delete(watchers.onDirective);
    }
    state.subscribers -= 1;
    if (state.subscribers > 0) return;
    state.release?.();
    state.release = undefined;
    state.addresses = undefined;
    clearInterval(state.decay);
    state.decay = undefined;
    // The `latest` map is deliberately KEPT: it is what lets the next
    // subscriber start warm instead of blind for 30 seconds. It is bounded by
    // the staleness prune, and cleared outright on sign-out.
  };
}

/**
 * Where a channel's call presence is listened for: the read address, and
 * while the live window is Locked its writer address too (CORD-03 §1:
 * presence moves with everything else).
 */
function presenceAddresses(channel: Channel): string[] {
  const out = [channel.current.group.pk];
  if (channel.readQuiet?.live) {
    for (const w of channel.writers ?? []) if (w.live) out.push(w.pk);
  }
  return out;
}

function ingest(
  state: ChannelPresence,
  channel: Channel,
  event: NostrEvent,
): void {
  // A writer address signs its wraps and encrypts under the READ key; the
  // rumor commits that window's `wepoch` (CORD-03 §1, §3).
  const writer =
    event.pubkey === channel.current.group.pk
      ? undefined
      : channel.writers?.find((w) => w.pk === event.pubkey);
  if (event.pubkey !== channel.current.group.pk && !writer) return;
  let opened;
  try {
    opened = openWrap(
      event,
      writer
        ? {
            pk: writer.pk,
            convKey: channel.current.group.convKey,
            restricted: true,
          }
        : channel.current.group,
    );
  } catch {
    return; // not ours, or malformed
  }
  if (
    opened.kind !== KIND_VOICE_PRESENCE &&
    opened.kind !== KIND_VOICE_DIRECTIVE
  ) {
    return;
  }
  try {
    // Same binding every Chat rumor commits: no keyholder can splice one
    // author's presence into a channel or epoch they never claimed.
    checkChannelBinding(
      opened,
      channel.idHex,
      channel.current.epoch,
      writer?.epoch,
    );
  } catch {
    return;
  }

  // Arrival is the staleness basis (§4), so it is read on OUR clock, now.
  const arrived = Date.now();
  if (opened.kind === KIND_VOICE_DIRECTIVE) {
    ingestDirective(state, channel, opened, arrived, writer);
    return;
  }
  const entry = parsePresence(opened, arrived);
  if (!entry) return;
  // §4: drop a presence more than 60s ahead of our clock (a forged future
  // stamp would squat "latest" past its author's next `left`) or more than
  // 5 minutes behind it (a replay standing in for a live member).
  if (!presenceInWindow(entry.ms, arrived)) return;
  // A Locked window's presence is judged like any other write before it is
  // counted (CORD-03 §1): at the read address only the owner, a manager, or
  // a CONNECT holder inside the move's grace shows; at the writer address,
  // only what its certificate covers. A writer address with no judge stands
  // nothing.
  if (writer && !channel.presenceStands) return;
  if (
    channel.presenceStands &&
    !channel.presenceStands(
      entry.author,
      entry.ms,
      writer ? { tags: opened.tags, writerAddress: writer.pk } : undefined,
    )
  ) {
    return;
  }

  const prev = state.latest.get(entry.author);
  if (!prev || newerPresence(entry, prev)) {
    const since = stayStart(prev, entry);
    state.latest.set(
      entry.author,
      since !== undefined ? { ...entry, since } : entry,
    );
    recompute(state);
  }

  if (state.reactionWatchers.size === 0) return;
  const reaction = parseReaction(opened);
  if (!reaction) return;
  if (state.seen.has(reaction.nonce)) return;
  if (Date.now() - reaction.ms > REACTION_TTL_MS) return;
  state.seen.add(reaction.nonce);
  if (state.seen.size > REACTION_SEEN_MAX) {
    state.seen = new Set([...state.seen].slice(-REACTION_SEEN_MAX / 2));
  }
  for (const watcher of [...state.reactionWatchers]) watcher(reaction);
}

/**
 * A voice directive (CORD-07 §7): parsed, held to the §4 clock window, and
 * judged like presence in a Locked window (a writer address stands only what
 * its certificate covers — CONNECT, CORD-03 §1). WHO may direct WHOM is the
 * Roster's question, asked by the call on arrival; this only delivers.
 */
function ingestDirective(
  state: ChannelPresence,
  channel: Channel,
  opened: OpenedEvent,
  arrived: number,
  writer: { pk: string } | undefined,
): void {
  if (state.directiveWatchers.size === 0) return;
  const directive = parseDirective(opened, arrived);
  if (!directive) return;
  if (!presenceInWindow(directive.ms, arrived)) return;
  if (writer && !channel.presenceStands) return;
  if (
    channel.presenceStands &&
    !channel.presenceStands(
      directive.author,
      directive.ms,
      writer ? { tags: opened.tags, writerAddress: writer.pk } : undefined,
    )
  ) {
    return;
  }
  if (state.seenDirectives.has(directive.rumorId)) return;
  state.seenDirectives.add(directive.rumorId);
  if (state.seenDirectives.size > REACTION_SEEN_MAX) {
    state.seenDirectives = new Set(
      [...state.seenDirectives].slice(-REACTION_SEEN_MAX / 2),
    );
  }
  for (const watcher of [...state.directiveWatchers]) watcher(directive);
}

/**
 * Announce our own presence (§4).
 *
 * One signer round-trip per call — the seal — exactly like a chat message. The
 * wrap is ephemeral, so relays broadcast it to whoever is listening and store
 * nothing; a `left` that never lands heals by staleness rather than needing a
 * retry.
 */
export async function publishPresence(opts: {
  relays: string[];
  channel: Channel;
  pubkey: string;
  signer: StreamSigner;
  status: "joined" | "left";
  identity?: string;
  broker?: string;
  hand?: boolean;
  reaction?: { emoji: string; nonce: string };
  /** NIP-30 declarations for any custom emoji the reaction names. */
  emojiTags?: string[][];
}): Promise<void> {
  const { channel } = opts;
  // In a Locked window presence moves to the writer address, which grimoire
  // doesn't write yet: announcing at the read address would be a write the
  // ledger moved away (CORD-03 §1), so nothing is announced at all.
  if (!announcesPresenceAt(channel)) return;
  const rumor = buildRumor({
    kind: KIND_VOICE_PRESENCE,
    content: opts.status,
    tags: [
      ...channelBindingTags(channel.idHex, channel.current.epoch),
      ...presenceTags(opts.status, opts.identity, opts.broker, {
        hand: opts.hand ?? false,
      }),
      ...(opts.reaction
        ? [reactionTag(opts.reaction.emoji, opts.reaction.nonce)]
        : []),
      ...(opts.emojiTags ?? []),
    ],
    pubkey: opts.pubkey,
    ms: Date.now(),
  });
  const seal = await sealRumor(
    rumor,
    KIND_SEAL_ENCRYPTED,
    channel.current.group,
    opts.signer,
  );
  const wrap = wrapSeal(seal, channel.current.group, { ephemeral: true });
  await publishWrap(opts.relays, wrap);
}

/**
 * Drop every remembered presence. Called on sign-out: the memory is keyed by
 * derived stream addresses and names the members of private channels.
 */
export function clearVoicePresence(): void {
  for (const [pk, state] of channels) {
    state.release?.();
    clearInterval(state.decay);
    channels.delete(pk);
  }
}
