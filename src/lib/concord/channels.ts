/**
 * The runtime channel view — the Control fold plus the keys the member holds.
 *
 * Ported from armada `bc19d1f` (`src/concord/lib/community.ts` `channelsView`,
 * `channelOrder.ts`, `channelCategory.ts`), minus every write path.
 *
 * Ordering and grouping follow CORD-03 §2 and §4: a Channel's `position`,
 * `category`, `topic` and `view`, and the Community's Categories. A Community
 * that carries none of them is arranged by armada's older `custom` conventions
 * (`armada.order`, `armada.category`), so it keeps its positions and groups.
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
  type ChannelView,
  type Community,
  type PrivateChannelKey,
  type VoiceKeys,
} from "@/lib/concord/types";

export const ARMADA_CHANNEL_ORDER_METADATA_KEY = "armada.order";
export const ARMADA_CHANNEL_CATEGORY_METADATA_KEY = "armada.category";

/** CORD-03 §2: a `topic` is at most 1024 bytes. */
export const TOPIC_MAX_BYTES = 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// ── CORD-03 §2 protocol fields ───────────────────────────────────────────────
//
// "A field of the wrong type or form reads as absent." These mirror the
// library's `isChannelTopic` / `isChannelPosition` / `isCategoryId`, which this
// module cannot import: it sits in the eager graph and the library is kept out
// of the entry chunk (`roles-v2.ts`). `library-differential.test.ts` pins the
// two to the same answers.

const RANK_KEY = /^[0-9A-Za-z]{1,32}$/;
const HEX32 = /^[0-9a-f]{64}$/i;

/** A CORD-04 §3 rank key: 1–32 bytes of 0-9A-Za-z, never ending in `0`. */
export function rankKeyOf(value: unknown): string | undefined {
  return typeof value === "string" &&
    RANK_KEY.test(value) &&
    !value.endsWith("0")
    ? value
    : undefined;
}

/** The Channel's `topic`: a non-empty string of at most 1024 bytes. */
export function channelTopic(metadata: ChannelMetadata): string | undefined {
  const { topic } = metadata;
  return typeof topic === "string" &&
    topic.length > 0 &&
    utf8Len(topic) <= TOPIC_MAX_BYTES
    ? topic
    : undefined;
}

/** The Category the Channel names, as lowercase hex: 32 bytes of hex or absent. */
export function channelCategoryId(
  metadata: ChannelMetadata,
): string | undefined {
  const { category } = metadata;
  return typeof category === "string" && HEX32.test(category)
    ? category.toLowerCase()
    : undefined;
}

/**
 * How the Channel presents. `"voice": true` is reserved and reads as
 * `view: "voice"` when `view` is absent; an unknown or malformed `view` MUST
 * render as chat (CORD-03 §2 View).
 */
export function channelView(metadata: ChannelMetadata): ChannelView {
  const { view, voice } = metadata;
  if (view === "forum" || view === "voice") return view;
  if (view === undefined && voice === true) return "voice";
  return "chat";
}

// ── armada's sidebar conventions (fallback) ──────────────────────────────────
//
// Before CORD-03 gave a Channel `position` and `category`, armada kept both in
// `custom` (`armada.order`, `armada.category`). A Community that carries no
// protocol arrangement at all is still arranged by them, so an old Community's
// sidebar doesn't collapse into one alphabetical run.

/** `armada.order`'s position, or undefined when the Channel carries none. */
export function armadaPosition(metadata: ChannelMetadata): number | undefined {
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
 * `armada.category`'s name, or undefined when it names none. Bounded by the
 * same 64 bytes as every other name; an over-long or blank one reads as
 * uncategorized rather than invalidating the Channel.
 */
export function armadaCategory(metadata: ChannelMetadata): string | undefined {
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

/** armada group identity: "Voice" and "voice" are one category, not two. */
export function categoryKey(name: string): string {
  return name.trim().toLowerCase();
}

// ── Sidebar order (CORD-03 §2, §4) ───────────────────────────────────────────

const encoder = new TextEncoder();

/** Byte-wise comparison of two strings' UTF-8 encodings; never locale-aware. */
export function compareUtf8(a: string, b: string): number {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}

/** One entry of a sidebar group: a Channel among its group, or a Category. */
export interface SidebarEntry {
  id: string;
  name?: string;
  position?: string;
}

/**
 * CORD-03 §2: "by `position` compared byte by byte, an entry without one after
 * every entry with one, then by `name` as UTF-8 bytes, then by id". Categories
 * sort the same way among themselves (§4).
 */
export function compareSidebarOrder(a: SidebarEntry, b: SidebarEntry): number {
  if (a.position !== b.position) {
    if (a.position === undefined) return 1;
    if (b.position === undefined) return -1;
    return compareUtf8(a.position, b.position);
  }
  return compareUtf8(a.name ?? "", b.name ?? "") || compareUtf8(a.id, b.id);
}

/**
 * Whether a Community arranges its sidebar by the protocol fields: it folds a
 * Category, or a live Channel carries a well-formed `position` or `category`.
 * Otherwise it is arranged by armada's conventions, if it carries those.
 */
export function usesProtocolArrangement(folded: FoldedControl): boolean {
  if ((folded.categories?.length ?? 0) > 0) return true;
  for (const def of folded.channels.values()) {
    // A sealed Channel this reader can't open says nothing here, or key
    // holders and everyone else would see two different arrangements.
    if (def.deleted || def.metadata.metadataReadable === false) continue;
    if (
      rankKeyOf(def.metadata.position) !== undefined ||
      channelCategoryId(def.metadata) !== undefined
    ) {
      return true;
    }
  }
  return false;
}

/** A Channel's display fields, read off its folded definition. */
export interface ChannelDisplay {
  topic?: string;
  view: ChannelView;
  position?: string;
  category?: { key: string; name: string };
  /** Group rank: -1 uncategorized, else the Category's index (protocol). */
  group: number;
  /** armada's numeric position, for the fallback order only. */
  armadaPosition?: number;
}

/** How one Community's sidebar is arranged: which fields, which Categories. */
export interface SidebarArrangement {
  protocol: boolean;
  categories: Map<string, { index: number; name: string }>;
}

export function sidebarArrangementOf(
  folded: FoldedControl,
): SidebarArrangement {
  const categories = new Map<string, { index: number; name: string }>();
  (folded.categories ?? []).forEach((c, index) =>
    // A Category with no name still renders, under a short id.
    categories.set(c.id, { index, name: c.name ?? c.id.slice(0, 8) }),
  );
  return { protocol: usesProtocolArrangement(folded), categories };
}

/**
 * `metadataReadable: false` is the library's mark for a sealed private Channel
 * this reader cannot open: it is never filed by stale fields (CORD-03 §2).
 */
export function channelDisplayOf(
  metadata: ChannelMetadata | undefined,
  arrangement: SidebarArrangement | undefined,
): ChannelDisplay {
  if (!metadata) return { view: "chat", group: -1 };
  const base = { topic: channelTopic(metadata), view: channelView(metadata) };
  if (!arrangement?.protocol) {
    const name = armadaCategory(metadata);
    return {
      ...base,
      ...(name ? { category: { key: categoryKey(name), name } } : {}),
      group: -1,
      armadaPosition: armadaPosition(metadata),
    };
  }
  const position = rankKeyOf(metadata.position);
  const id =
    metadata.metadataReadable === false
      ? undefined
      : channelCategoryId(metadata);
  // "A Channel whose `category` names no folded Category renders
  // uncategorized" — deleted, capped out, or never folded alike.
  const filed = id !== undefined ? arrangement.categories.get(id) : undefined;
  return {
    ...base,
    position,
    ...(filed && id ? { category: { key: id, name: filed.name } } : {}),
    group: filed ? filed.index : -1,
  };
}

/**
 * Sort a sidebar: uncategorized first, then each Category in its order, each
 * group by {@link compareSidebarOrder}. On a Community without the protocol
 * fields, by `armada.order` then name bytes then id; its categories then appear
 * in order of their first Channel, as armada draws them. Names compare as
 * bytes on that path too (CORD-03 §2), deliberately: an old Community keeps
 * its armada positions and groups, but its unpositioned ties no longer depend
 * on the reader's locale.
 */
export function sortSidebar<T extends { idHex: string; name: string }>(
  channels: T[],
  displayOf: (channel: T) => ChannelDisplay,
): T[] {
  const keyed = channels.map((channel) => ({
    channel,
    display: displayOf(channel),
  }));
  keyed.sort((a, b) => {
    const pa = a.display.armadaPosition ?? Number.MAX_SAFE_INTEGER;
    const pb = b.display.armadaPosition ?? Number.MAX_SAFE_INTEGER;
    return (
      a.display.group - b.display.group ||
      pa - pb ||
      compareSidebarOrder(
        {
          id: a.channel.idHex,
          name: a.channel.name,
          position: a.display.position,
        },
        {
          id: b.channel.idHex,
          name: b.channel.name,
          position: b.display.position,
        },
      )
    );
  });
  return keyed.map((k) => k.channel);
}

/** One rendered group: a heading (or the uncategorized run) and its channels. */
export interface ChannelCategory<T> {
  /** The Category id, or armada's casefolded name; "" for uncategorized. */
  key: string;
  /** The heading to display. */
  name: string;
  channels: T[];
}

/**
 * Partition channels (ALREADY in display order) into the uncategorized run
 * followed by the categories, in order of their first channel.
 *
 * A heading exists exactly while some channel in the list files under it, so a
 * Category the viewer sees none of is never shown (CORD-03 §4), and a private
 * Channel whose key the member lacks is already omitted upstream.
 */
export function groupChannelsByCategory<T>(
  channels: readonly T[],
  categoryOf: (channel: T) => { key: string; name: string } | undefined,
): { uncategorized: T[]; categories: ChannelCategory<T>[] } {
  const uncategorized: T[] = [];
  const categories: ChannelCategory<T>[] = [];
  const byKey = new Map<string, ChannelCategory<T>>();

  for (const channel of channels) {
    const category = categoryOf(channel);
    if (!category?.key) {
      uncategorized.push(channel);
      continue;
    }
    let group = byKey.get(category.key);
    if (!group) {
      group = { key: category.key, name: category.name, channels: [] };
      byKey.set(category.key, group);
      categories.push(group);
    }
    group.channels.push(channel);
  }

  return { uncategorized, categories };
}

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
  const arrangement = folded ? sidebarArrangementOf(folded) : undefined;
  const displays = new Map<string, ChannelDisplay>();
  const display = (idHex: string, metadata?: ChannelMetadata) => {
    const d = channelDisplayOf(metadata, arrangement);
    displays.set(idHex, d);
    return {
      view: d.view,
      ...(d.topic !== undefined ? { topic: d.topic } : {}),
      ...(d.position !== undefined ? { position: d.position } : {}),
      ...(d.category ? { category: d.category } : {}),
    };
  };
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
        ...display(def.channelIdHex, def.metadata),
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
      ...display(def.channelIdHex, def.metadata),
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
      ...display(idHex),
      // No folded metadata yet, so nothing to read an attachment out of.
      repositories: [],
      streams: [stream, ...priorStreams, ...historyStreamsOf(held)],
      current: stream,
      voice: voiceKeysOf(held.key, held.id, held.epoch),
    });
  }

  return sortSidebar(
    withoutCollidingHistory(community, out),
    (channel) => displays.get(channel.idHex) ?? { view: "chat", group: -1 },
  );
}
