/**
 * The runtime channel view — the Control fold plus the keys the member holds.
 *
 * Ported from armada `bc19d1f` (`src/concord/lib/community.ts` `channelsView`,
 * `channelOrder.ts`, `channelCategory.ts`), minus every write path.
 *
 * Ordering and grouping are ARMADA CLIENT CONVENTIONS, not protocol: CORD-03
 * gives a Channel neither an ordering field nor any notion of grouping, so both
 * ride in `custom` (`armada.order`, `armada.category`) and are advisory display
 * data. A client that ignores them loses the arrangement, never a channel — and
 * grimoire honours them so a community's sidebar looks the same in both clients.
 */

import {
  bytesToHex,
  channelGroupKey,
  controlGroupKey,
  guestbookGroupKey,
  hex32,
  voiceGroupKey,
  voiceMediaKey,
  type GroupKey,
} from "@/lib/concord/derive";
import {
  chatModerationOf,
  writerContextOf,
  type OpenedChat,
} from "@/lib/concord/chat";
import type { FoldedControl } from "@/lib/concord/control";
import { KIND_VOICE_PRESENCE } from "@/lib/concord/kinds";
import { isAuthorized, Permissions } from "@/lib/concord/roles";
import { quietSpans, type WriterVerdict } from "@/lib/concord/writers";
import { activeGitRepositories } from "@/lib/concord/git";
import {
  NAME_MAX_BYTES,
  utf8Len,
  type Channel,
  type ChannelMetadata,
  type Community,
  type PrivateChannelKey,
  type VoiceKeys,
} from "@/lib/concord/types";

export const ARMADA_CHANNEL_ORDER_METADATA_KEY = "armada.order";
export const ARMADA_CHANNEL_CATEGORY_METADATA_KEY = "armada.category";

/** Sorts after every positioned channel, without claiming a real position. */
export const UNPOSITIONED = Number.MAX_SAFE_INTEGER;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The channel's sidebar position, or undefined when it carries none. */
/**
 * What a Community's key set reads, as one string: its id, root epoch, every
 * held root epoch, and each private Channel's epoch and retained priors. Two
 * reads of the same keys give the same stamp; an adoption that changes any
 * of them (a Channel rekey, a conversion key, a base rotation) changes it.
 *
 * The hooks that build streams from a `Community` key on this, not on
 * `idHex@rootEpoch`: a Channel rekey leaves `rootEpoch` alone, and keying on
 * it left an open window on the old epoch until the app was reopened. No key
 * material enters the stamp, only epochs.
 */
export function communityKeyStamp(community: Community): string {
  const roots = community.heldRoots.map((r) => String(r.epoch)).join(".");
  const channels = community.privateChannels
    .map(
      (c) =>
        `${bytesToHex(c.id)}:${c.epoch}` +
        (c.priors?.length
          ? `<${c.priors.map((p) => String(p.epoch)).join(".")}`
          : "") +
        // Read-only history (CORD-03 §5) re-points the open window too.
        (c.history?.length
          ? `~${c.history.map((h) => String(h.epoch)).join(".")}`
          : ""),
    )
    .sort()
    .join(",");
  return `${community.idHex}@${community.rootEpoch}|${roots}|${channels}`;
}

export function channelPosition(metadata: ChannelMetadata): number | undefined {
  const extension = isRecord(metadata.custom)
    ? metadata.custom[ARMADA_CHANNEL_ORDER_METADATA_KEY]
    : undefined;
  if (!isRecord(extension)) return undefined;
  const position = extension.position;
  if (
    typeof position !== "number" ||
    !Number.isSafeInteger(position) ||
    position < 0
  ) {
    return undefined;
  }
  return position;
}

/**
 * The channel's category name, or undefined when it belongs to none. Bounded by
 * the same 64 bytes as every other name (CORD-02 §6); an over-long or blank one
 * reads as uncategorized rather than invalidating the channel.
 */
export function channelCategory(metadata: ChannelMetadata): string | undefined {
  const extension = isRecord(metadata.custom)
    ? metadata.custom[ARMADA_CHANNEL_CATEGORY_METADATA_KEY]
    : undefined;
  if (!isRecord(extension) || typeof extension.name !== "string") {
    return undefined;
  }
  const name = extension.name.trim();
  if (!name || utf8Len(name) > NAME_MAX_BYTES) return undefined;
  return name;
}

/** Group identity: "Voice" and "voice" are one category, not two near-duplicates. */
export function categoryKey(name: string): string {
  return name.trim().toLowerCase();
}

/** The display comparator: position first, then name — one order on every client. */
export function compareChannelOrder(
  a: { position?: number; name: string },
  b: { position?: number; name: string },
): number {
  const pa = a.position ?? UNPOSITIONED;
  const pb = b.position ?? UNPOSITIONED;
  return pa - pb || a.name.localeCompare(b.name);
}

/** One rendered group: a heading (or the uncategorized run) and its channels. */
export interface ChannelCategory<T> {
  /** Casefolded identity; empty string for the uncategorized run. */
  key: string;
  /** The spelling to display, taken from the first channel in the group. */
  name: string;
  channels: T[];
}

/**
 * Partition channels (ALREADY in display order) into the uncategorized run
 * followed by the categories.
 *
 * A category is EMERGENT, not an entity: it exists exactly as long as some
 * visible Channel names it. So there is no category list to create, delete or
 * garbage-collect, no way to have a category pointing at a channel that no
 * longer exists, and — since a private channel whose key the member lacks is
 * already omitted — no way for the sidebar to show a heading whose contents are
 * all hidden.
 *
 * Input order does all the work: within a category the channels keep it, and the
 * categories appear in order of their first channel. A category's position is
 * therefore READ OFF its first member rather than settable, so ordering the
 * channels orders the categories too, with no second arrangement to maintain.
 */
export function groupChannelsByCategory<T extends { name: string }>(
  channels: readonly T[],
  categoryOf: (channel: T) => string | undefined,
): { uncategorized: T[]; categories: ChannelCategory<T>[] } {
  const uncategorized: T[] = [];
  const categories: ChannelCategory<T>[] = [];
  const byKey = new Map<string, ChannelCategory<T>>();

  for (const channel of channels) {
    const name = categoryOf(channel)?.trim();
    if (!name) {
      uncategorized.push(channel);
      continue;
    }
    const key = categoryKey(name);
    let group = byKey.get(key);
    if (!group) {
      group = { key, name, channels: [] };
      byKey.set(key, group);
      categories.push(group);
    }
    group.channels.push(channel);
  }

  return { uncategorized, categories };
}

/**
 * Split the pinned channels off the front, both runs keeping display order.
 *
 * A pinned channel leaves its category, which means it escapes a folded one —
 * intended: pinning says "always where I can see it", and a pin that could be
 * folded away would be two arrangements arguing.
 *
 * Grimoire-original. Armada pins messages and direct messages, never channels,
 * so nothing here claims cross-client parity — a pin is invisible to armada and
 * armada's arrangement is unaffected by one.
 */
export function partitionPinned<T>(
  channels: readonly T[],
  isPinned: (channel: T) => boolean,
): { pinned: T[]; rest: T[] } {
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const channel of channels)
    (isPinned(channel) ? pinned : rest).push(channel);
  return { pinned, rest };
}

/**
 * Which channel a sidebar should have open: the explicit pick, else the one this
 * device was last left on, else the first the member can read.
 *
 * Fully derived, so nothing writes state during a render pass and the pane fills
 * the moment the fold lands. Only an explicit pick is ever REMEMBERED — a
 * fallback resolution that persisted itself would record the first channel of a
 * community whose fold had not arrived yet as the one the reader chose.
 */
export function resolveOpenChannel<T extends { idHex: string }>(
  channels: readonly T[],
  explicitIdHex: string | undefined,
  rememberedIdHex?: string,
): T | undefined {
  const at = (wanted: string | undefined): T | undefined =>
    wanted
      ? channels.find((ch) => ch.idHex.toLowerCase() === wanted.toLowerCase())
      : undefined;
  return at(explicitIdHex) ?? at(rememberedIdHex) ?? channels[0];
}

/**
 * A channel's CORD-07 call coordinates, derived on first read (§1).
 *
 * Lazy on purpose: a fold rebuilds every channel of every community, and each
 * `voiceGroupKey` costs an HKDF plus a base-point multiplication (and an ECDH on
 * first `convKey` read). Only an actual join needs either key — presence rides
 * the channel's own stream address — so the sidebar pays nothing.
 */
export function voiceKeysOf(
  secret: Uint8Array,
  channelId: Uint8Array,
  epoch: bigint,
): VoiceKeys {
  let room: GroupKey | undefined;
  let mediaKey: Uint8Array | undefined;
  return {
    get room(): GroupKey {
      return (room ??= voiceGroupKey(secret, channelId, epoch));
    },
    get mediaKey(): Uint8Array {
      return (mediaKey ??= voiceMediaKey(secret, channelId, epoch));
    },
  };
}

/**
 * The writer addresses a Channel's folded Writers ledger names (CORD-03 §1),
 * or undefined when it keeps none. Every window, retired ones too: a post
 * stands by its window, and a reader pages back across all of them.
 */
function writerAddressesOf(
  folded: FoldedControl | undefined,
  channelIdHex: string,
): Channel["writers"] {
  const view = folded?.writers?.get(channelIdHex);
  if (!view || view.windows.length === 0) return undefined;
  return view.windows.map((w) => ({
    epoch: w.epoch,
    pk: w.writer,
    live: w.to === undefined && view.active?.epoch === w.epoch,
  }));
}

/** A Locked Channel's read-address quiet spans (CORD-03 §1), if any. */
function readQuietOf(
  folded: FoldedControl | undefined,
  channelIdHex: string,
): Channel["readQuiet"] {
  const view = folded?.writers?.get(channelIdHex);
  if (!view) return undefined;
  const live = view.active?.locked === true;
  const spans = quietSpans(view);
  if (!live && spans.length === 0) return undefined;
  return { live, spans };
}

/** See `Channel.sealedHistory`. */
function sealedHistoryOf(
  folded: FoldedControl | undefined,
  channelIdHex: string,
): Channel["sealedHistory"] {
  const seal = folded?.writers?.get(channelIdHex)?.seal;
  if (!folded || !seal) return undefined;
  return {
    seal,
    mayVouch: (pubkey) =>
      pubkey === folded.ownerHex ||
      (!folded.banned.has(pubkey) &&
        isAuthorized(
          folded.roster,
          pubkey,
          folded.ownerHex,
          Permissions.MANAGE_CHANNELS,
        )),
  };
}

/** See `Channel.writersStamp`. */
function writersStampOf(
  folded: FoldedControl | undefined,
  channelIdHex: string,
): string | undefined {
  const view = folded?.writers?.get(channelIdHex);
  if (!view) return undefined;
  return JSON.stringify([
    view.windows.map((w) => [
      w.epoch,
      w.from,
      w.to,
      !!w.locked,
      !!w.retired,
      [...w.stops].sort(),
    ]),
    view.openWindows.map((o) => [o.from, o.to]),
    view.active ? [view.active.epoch, view.active.locked] : null,
    view.seal ? [view.seal.run, view.seal.until] : null,
  ]);
}

/**
 * The voice presence judge for a Channel that keeps a Writers ledger
 * (CORD-03 §1): presence at the read address counts as the ledger judges a
 * write there, so in a Locked window only the owner, a manager, or a member
 * with CONNECT inside the move's ten-minute grace shows, and nobody inside a
 * quiet span. Presence at a Locked window's writer address stands on its
 * certificate (a whole `wcert`, or an `rcert` carrying CONNECT). Built on
 * first use: most Channels never open a call.
 */
function presenceJudgeOf(
  community: Community,
  folded: FoldedControl | undefined,
  channelIdHex: string,
): Channel["presenceStands"] {
  if (!folded?.writers?.has(channelIdHex)) return undefined;
  let judge: ((ev: OpenedChat) => WriterVerdict) | undefined | null = null;
  return (author, ms, at) => {
    if (judge === null) {
      judge = chatModerationOf(
        folded,
        community.id,
        channelIdHex,
        undefined,
        undefined,
        writerContextOf(community),
      ).judgeWrite;
    }
    if (!judge) return true;
    const verdict = judge({
      // Keyed by where it came too: the judge memoizes by rumor id.
      rumorId: `presence:${at?.writerAddress ?? "read"}:${author}:${ms}`,
      author,
      kind: KIND_VOICE_PRESENCE,
      createdAt: Math.floor(ms / 1000),
      ms,
      tags: at?.tags ?? [],
      ...(at ? { writerAddress: at.writerAddress } : {}),
      content: "",
      channelIdHex,
      epoch: 0n,
    });
    return verdict === "stands" || verdict === "roster";
  };
}

/**
 * A held Channel's read-only history epochs (CORD-03 §5) as streams: the
 * address and conversation key, NO secret, so nothing can sign or AUTH as
 * them. Last, so `current` is never one. An epoch held by a key wins.
 */
function historyStreamsOf(held: PrivateChannelKey): Channel["streams"] {
  const keyed = new Set([
    held.epoch,
    ...(held.priors ?? []).map((p) => p.epoch),
  ]);
  return (held.history ?? [])
    .filter((h) => h.epoch < held.epoch && !keyed.has(h.epoch))
    .map((h) => ({
      epoch: h.epoch,
      group: { pk: h.address, convKey: h.convKey },
      readOnly: true as const,
      ...(h.retiredAt !== undefined ? { retiredAt: h.retiredAt } : {}),
    }));
}

/**
 * Drop every read-only history stream whose address another plane already
 * uses: any Channel's keyed streams or writer addresses, the Control Plane,
 * the Guestbook, or a second history entry elsewhere. A history address is
 * the deliverer's word alone, and the wire routes and decodes by address, so
 * one aimed at a live plane would claim that plane's wraps (a writer
 * address's posts would stop opening, another Channel's would land here).
 */
function withoutCollidingHistory(
  community: Community,
  channels: Channel[],
): Channel[] {
  if (!channels.some((c) => c.streams.some((s) => s.readOnly))) {
    return channels;
  }
  const reserved = new Set<string>();
  for (const c of channels) {
    for (const s of c.streams) if (!s.readOnly) reserved.add(s.group.pk);
    for (const w of c.writers ?? []) reserved.add(w.pk);
  }
  for (const r of community.heldRoots) {
    try {
      reserved.add(guestbookGroupKey(r.key, community.id, r.epoch).pk);
      reserved.add(
        r.controlPk ?? controlGroupKey(r.key, community.id, r.epoch).pk,
      );
    } catch {
      // A root that derives nothing reserves nothing.
    }
  }
  const owners = new Map<string, Set<string>>();
  for (const c of channels) {
    for (const s of c.streams) {
      if (!s.readOnly) continue;
      const at = owners.get(s.group.pk) ?? new Set<string>();
      at.add(c.idHex);
      owners.set(s.group.pk, at);
    }
  }
  return channels.map((c) => {
    if (!c.streams.some((s) => s.readOnly)) return c;
    const seen = new Set<string>();
    const streams = c.streams.filter((s) => {
      if (!s.readOnly) return true;
      const pk = s.group.pk;
      if (reserved.has(pk) || (owners.get(pk)?.size ?? 0) > 1) return false;
      if (seen.has(pk)) return false;
      seen.add(pk);
      return true;
    });
    return streams.length === c.streams.length ? c : { ...c, streams };
  });
}

/**
 * Assemble the channels the member can actually read, from the Control fold plus
 * the keys they hold:
 *
 * - a PUBLIC channel derives its stream from the community_root per held root
 *   epoch — readable by every member, and it rotates with the base for free;
 * - a PRIVATE channel needs its independent key from the member's join material;
 *   lacking it the channel is omitted rather than teased, since its ciphertext
 *   is unreadable anyway;
 * - a DELETED channel is dropped from display (CORD-03 §2: deletion is
 *   terminal). History stays decryptable to whoever held the keys.
 */
export function channelsView(
  community: Community,
  folded: FoldedControl | undefined,
): Channel[] {
  const out: Channel[] = [];
  const seen = new Set<string>();
  const privateKeysById = new Map(
    community.privateChannels.map((ch) => [bytesToHex(ch.id), ch]),
  );

  for (const def of folded?.channels.values() ?? []) {
    // A folded definition is authoritative even when it is a tombstone. Mark it
    // seen BEFORE dropping deleted channels, so the held-key fallback below
    // cannot resurrect a deleted Private Channel as merely "not yet folded".
    seen.add(def.channelIdHex);
    if (def.deleted) continue;
    const id = hex32(def.channelIdHex);

    // History is not one key. A channel accumulates streams: one per held ROOT
    // epoch (what it wrote while public) and one per held CHANNEL key, current
    // and retained priors (what it wrote under each private epoch). Rendering
    // only the current one is why converting a channel — or simply rotating its
    // key — appeared to erase the conversation.
    const rootStreams = community.heldRoots.map((r) => ({
      epoch: r.epoch,
      group: channelGroupKey(r.key, id, r.epoch),
      ...(r.retiredAt !== undefined ? { retiredAt: r.retiredAt } : {}),
    }));
    const held = privateKeysById.get(def.channelIdHex);
    // The held key's own stream: the write coordinate, never a history one.
    const heldCurrent = held && {
      epoch: held.epoch,
      group: channelGroupKey(held.key, id, held.epoch),
    };
    const channelStreams: Channel["streams"] = heldCurrent
      ? [
          heldCurrent,
          ...(held.priors ?? []).map((p) => ({
            epoch: p.epoch,
            group: channelGroupKey(p.key, id, p.epoch),
            ...(p.retiredAt !== undefined ? { retiredAt: p.retiredAt } : {}),
          })),
          ...historyStreamsOf(held),
        ]
      : [];

    const writers = writerAddressesOf(folded, def.channelIdHex);
    const readQuiet = readQuietOf(folded, def.channelIdHex);
    const presenceStands = presenceJudgeOf(community, folded, def.channelIdHex);
    const writersStamp = writersStampOf(folded, def.channelIdHex);
    const sealedHistory = sealedHistoryOf(folded, def.channelIdHex);
    const lockedFields = {
      ...(readQuiet ? { readQuiet } : {}),
      ...(sealedHistory ? { sealedHistory } : {}),
      ...(presenceStands ? { presenceStands } : {}),
      ...(writersStamp ? { writersStamp } : {}),
    };

    if (!def.isPrivate) {
      out.push({
        id,
        idHex: def.channelIdHex,
        name: def.name,
        isPrivate: false,
        category: channelCategory(def.metadata),
        position: channelPosition(def.metadata),
        repositories: activeGitRepositories(def.metadata),
        // Writes go to the root stream; private-era streams stay readable.
        streams: [...rootStreams, ...channelStreams],
        current: rootStreams[0],
        ...(writers ? { writers } : {}),
        ...lockedFields,
        voice: voiceKeysOf(
          community.heldRoots[0].key,
          id,
          community.heldRoots[0].epoch,
        ),
      });
      continue;
    }

    if (!held) continue; // no key → cannot read; omit rather than tease
    out.push({
      id,
      idHex: def.channelIdHex,
      // A sealed definition this client can't open yet (its seal is at a
      // channel epoch whose key we don't hold) names nothing (CORD-03 §2).
      name: def.name || held.name || def.channelIdHex.slice(0, 8),
      isPrivate: true,
      category: channelCategory(def.metadata),
      position: channelPosition(def.metadata),
      repositories: activeGitRepositories(def.metadata),
      // A Private Channel reads ONLY its channel-key streams — the current key
      // and every retained prior — so a rotation never erases the conversation.
      // It deliberately does NOT fold in the root-derived stream every public
      // channel shares: those messages are world-readable to the whole
      // membership, so surfacing them inside a private channel would present
      // public content as private. Publicising re-folds the root stream via the
      // public branch above; the pre-conversion history is never lost, only
      // absent from the private view.
      streams: channelStreams,
      current: heldCurrent!,
      ...(writers ? { writers } : {}),
      ...lockedFields,
      voice: voiceKeysOf(held.key, id, held.epoch),
    });
  }

  // Private channels held in the join material but not yet folded from the
  // Control Plane still render — the fold may lag a fresh join. The fold's name
  // wins once it lands.
  for (const held of community.privateChannels) {
    const idHex = bytesToHex(held.id);
    if (seen.has(idHex)) continue;
    const stream = {
      epoch: held.epoch,
      group: channelGroupKey(held.key, held.id, held.epoch),
    };
    const priorStreams = (held.priors ?? []).map((p) => ({
      epoch: p.epoch,
      group: channelGroupKey(p.key, held.id, p.epoch),
      ...(p.retiredAt !== undefined ? { retiredAt: p.retiredAt } : {}),
    }));
    out.push({
      id: held.id,
      idHex,
      name: held.name || idHex.slice(0, 8),
      isPrivate: true,
      // No folded metadata yet, so nothing to read an attachment out of.
      repositories: [],
      streams: [stream, ...priorStreams, ...historyStreamsOf(held)],
      current: stream,
      voice: voiceKeysOf(held.key, held.id, held.epoch),
    });
  }

  return withoutCollidingHistory(community, out).sort(compareChannelOrder);
}
