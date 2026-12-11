/**
 * Pins — CORD-04 §7, READ HALF ONLY.
 *
 * A Pin lifts a message onto the Control Plane, where compaction re-wraps it
 * across every rotation — so a pin reaches members who hold none of the chat
 * history it came from. It does not QUOTE the message, it PROVES it: the entry
 * carries the original kind-20013 seal plus that one message's 76-byte NIP-44
 * key expansion, and a reader re-derives the message from them.
 *
 * The disclosure is narrow by construction. NIP-44 v2 derives per-message keys
 * as `hkdf-expand(conversation_key, nonce)`, one-way, so the 76 bytes open this
 * message and nothing else — not the conversation key, not the epoch, not the
 * author's other traffic.
 *
 * Grimoire never publishes a Pin List, so none of §7's curator duties are here
 * (no republish, no re-heal, no deletion-omission edition). What is here is the
 * verification a reader owes the entry, and it is exhaustive: an entry that
 * fails any step is DROPPED, never rendered as "probably fine".
 */

import {
  describePinList,
  PIN_LIST_MAX_BYTES,
  PIN_LIST_MAX_ENTRIES,
  verifyPinEntry as libVerifyPinEntry,
  type PinEntry,
} from "@applesauce/concord/helpers";
import { nip44 } from "nostr-tools";
import type { NostrEvent } from "nostr-tools/pure";

import { KIND_DELETE, KIND_EDIT } from "@/lib/concord/kinds";
import { resolveMs } from "@/lib/concord/stream";

// The proof check itself (§7 steps 1–5: seal kind and signature, MAC with the
// disclosed `hmac_key`, decrypt and unpad, the author / kind / Channel binding,
// the recomputed id) and the form of a list are `@applesauce/concord`'s
// (`verifyPinEntry`, `describePinList`). Both are stricter than the reader this
// replaced, in the ways §7 and the CORD-01 encoding rules require: `keys` is
// "76 bytes lowercase hex, read in lowercase only", the `channel` tag is
// "strict-equal to this list's Channel", the rumor's author must equal the
// seal's byte for byte, and a sealed list's `epoch` is a canonical decimal.
// What stays here is grimoire's shape around them, and the amend pass.

/** §7's two caps. A list breaching either reads as EMPTY, never as refused. */
export const PIN_MAX_ENTRIES = PIN_LIST_MAX_ENTRIES;
export const PIN_MAX_CONTENT_BYTES = PIN_LIST_MAX_BYTES;

/** One entry as it rides the wire: a proof, not a quotation. */
export interface PinProof {
  /** The original kind-20013 seal, its content string unaltered. */
  seal: NostrEvent;
  /** 76 bytes hex: chacha_key[32] ‖ chacha_nonce[12] ‖ hmac_key[32]. */
  keys: string;
  /** Unverifiable locator hint for jump-to-context. Never trusted. */
  wrap?: string;
  /** The newest provable Edit of the same message, same proof shape. */
  edit?: { seal: NostrEvent; keys: string };
}

/** A pin that passed every check, ready to render. */
export interface VerifiedPin {
  /** Recomputed from the decrypted bytes — an embedded `id` is never trusted. */
  rumorId: string;
  /** The seal's pubkey, which the rumor had to match: the proven author. */
  authorHex: string;
  kind: number;
  content: string;
  /** The author's own signed timestamp, in seconds. */
  createdAt: number;
  tags: string[][];
  /**
   * The Edit shown: the entry's proven bundle, or a newer one this client
   * holds on the Chat plane (`local`, see {@link amendPins}).
   */
  edited?: {
    content: string;
    createdAt: number;
    rumorId: string;
    local?: boolean;
  };
  /** Untrusted locator hint (§7): detected by mismatch, never relied on. */
  wrapHint?: string;
}

/** A tag's single value, or undefined. */
function tagValue(tags: string[][], name: string): string | undefined {
  const tag = tags.find((t) => Array.isArray(t) && t[0] === name);
  return typeof tag?.[1] === "string" ? tag[1] : undefined;
}

/**
 * Verify one entry, returning what it proves — or undefined, meaning drop it.
 *
 * `channelIdHex` is the Pin List's OWN channel, taken from the coordinate the
 * list folded at, never from the entry.
 */
export function verifyPinEntry(
  entry: unknown,
  channelIdHex: string,
): VerifiedPin | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  const proof = entry as PinProof;
  let verified: ReturnType<typeof libVerifyPinEntry>;
  try {
    // The library clones the entry it returns, outside its own guard: a
    // misshapen entry is dropped alone, never thrown through the list.
    verified = libVerifyPinEntry(proof as PinEntry, channelIdHex);
  } catch {
    return undefined;
  }
  if (!verified) return undefined;
  const { rumor, edit } = verified;
  return {
    rumorId: rumor.id,
    authorHex: rumor.pubkey.toLowerCase(),
    kind: rumor.kind,
    content: rumor.content,
    createdAt: rumor.created_at,
    tags: rumor.tags,
    ...(typeof proof.wrap === "string" ? { wrapHint: proof.wrap } : {}),
    // The Edit bundle passed the same five steps with kind 3302, by the same
    // author, naming this rumor's recomputed id.
    ...(edit
      ? {
          edited: {
            content: edit.content,
            createdAt: edit.created_at,
            rumorId: edit.id,
          },
        }
      : {}),
  };
}

/**
 * A Pin List's content in whichever of its two self-describing forms it
 * arrived. A reader accepts either regardless of the channel's folded type.
 */
export type PinListContent =
  | { form: "public"; entries: unknown[] }
  | { form: "sealed"; epoch: bigint; sealed: string }
  /** Present but unreadable — shown as unavailable, never as an empty list. */
  | { form: "unreadable" };

/**
 * Parse an edition's `content`, applying §7's caps.
 *
 * A violating edition is NOT refused from the fold — refusing would fork the
 * version chain between implementations — so it folds and chains like any
 * other, and every reader treats its content as an EMPTY list. The byte cap is
 * judged on the exact carried bytes, by every reader, member of the Channel or
 * not.
 */
export function parsePinListContent(content: string): PinListContent {
  if (new TextEncoder().encode(content).length > PIN_MAX_CONTENT_BYTES) {
    return { form: "public", entries: [] };
  }
  const described = describePinList(content);
  if (described.form === "invalid") return { form: "unreadable" };
  // `describePinList` has parsed it already, so this cannot throw.
  const obj = JSON.parse(content) as { sealed?: string; entries?: unknown[] };
  if (described.form === "sealed") {
    return {
      form: "sealed",
      epoch: BigInt(described.epoch),
      sealed: obj.sealed as string,
    };
  }
  const entries = obj.entries as unknown[];
  return {
    form: "public",
    entries: entries.length > PIN_MAX_ENTRIES ? [] : entries,
  };
}

/**
 * Open a sealed list with the Channel's conversation key at the named epoch.
 *
 * A member who never held that epoch cannot open it — correctly. That is
 * "unavailable", which a client must render as such rather than as no pins.
 */
export function openSealedPinList(
  sealed: string,
  convKey: Uint8Array,
): unknown[] | undefined {
  try {
    const json = nip44.decrypt(sealed, convKey);
    const parsed = JSON.parse(json) as { entries?: unknown };
    if (!Array.isArray(parsed.entries)) return undefined;
    return parsed.entries.length > PIN_MAX_ENTRIES ? [] : parsed.entries;
  } catch {
    return undefined;
  }
}

/**
 * Verify a list's entries, dropping every one that fails and deduplicating by
 * proven rumor id (the entry's identity, §7 step 5).
 */
export function verifyPinEntries(
  entries: unknown[],
  channelIdHex: string,
): VerifiedPin[] {
  const seen = new Map<string, VerifiedPin>();
  for (const entry of entries.slice(0, PIN_MAX_ENTRIES)) {
    const verified = verifyPinEntry(entry, channelIdHex);
    if (verified && !seen.has(verified.rumorId)) {
      seen.set(verified.rumorId, verified);
    }
  }
  return [...seen.values()];
}

/** A Chat-plane rumor this client holds that may amend a pin. */
export interface PinAmendment {
  rumorId: string;
  author: string;
  kind: number;
  content: string;
  tags: string[][];
  createdAt: number;
  ms: number;
}

export interface PinAmendOptions {
  /** Banned authors: a pin of theirs is suppressed like their posts. */
  banned?: ReadonlySet<string>;
  /** Whether a moderator's delete of `author`'s message stands (§5, `vac`). */
  canDelete?: (
    deleter: string,
    author: string,
    action: { ms: number; tags: string[][] },
  ) => boolean;
  /** A dissolved Community honors nothing new but a self-delete (CORD-02 §9). */
  dissolvedAtMs?: number;
}

/** The newest-first ms a proof shows: its Edit's, else the original's. */
function proofMs(pin: VerifiedPin): number {
  // The bundle's Edit carries no `ms` here, so the whole second stands for
  // it: a local Edit has to be strictly newer than anything in that second.
  if (pin.edited) return pin.edited.createdAt * 1000 + 999;
  try {
    return resolveMs(pin.createdAt, pin.tags);
  } catch {
    return pin.createdAt * 1000;
  }
}

/**
 * Apply the Chat-plane rumors this client holds to verified pins (CORD-04 §7).
 *
 * - "A reader holding the delete MUST hide the entry immediately": a kind 5
 *   whose `e` names the entry's recomputed id, signed by its proven author.
 * - "A client that can apply an Edit locally MUST do so", and one "holding an
 *   Edit newer than the entry's proof MUST mark the pin as edited": the
 *   author's newest Edit of it (by `ms`, the lower id breaking a tie) replaces
 *   the text when it is newer than the proof, and is marked `local`.
 * - "Moderation suppression SHOULD extend to the pin entry": a banned author's
 *   pin, and one an authorized moderator deleted, are hidden too.
 *
 * Pure; the order of `local` is irrelevant.
 */
export function amendPins(
  pins: VerifiedPin[],
  local: PinAmendment[],
  opts: PinAmendOptions = {},
): VerifiedPin[] {
  if (pins.length === 0) return pins;
  const byId = new Map(pins.map((p) => [p.rumorId, p]));
  const hidden = new Set<string>();
  const edits = new Map<string, PinAmendment>();
  const dead = opts.dissolvedAtMs;

  for (const ev of local) {
    if (ev.kind === KIND_DELETE) {
      for (const t of ev.tags) {
        if (t[0] !== "e" || !t[1]) continue;
        const pin = byId.get(t[1].toLowerCase());
        if (!pin) continue;
        const author = ev.author.toLowerCase();
        if (author === pin.authorHex) {
          hidden.add(pin.rumorId); // self-erasure, even past a dissolution
        } else if (
          !opts.banned?.has(author) &&
          (dead === undefined || ev.ms <= dead) &&
          opts.canDelete?.(author, pin.authorHex, { ms: ev.ms, tags: ev.tags })
        ) {
          hidden.add(pin.rumorId);
        }
      }
      continue;
    }
    if (ev.kind !== KIND_EDIT) continue;
    if (dead !== undefined && ev.ms > dead) continue;
    const target = tagValue(ev.tags, "e")?.toLowerCase();
    const pin = target ? byId.get(target) : undefined;
    if (!pin || ev.author.toLowerCase() !== pin.authorHex) continue;
    const best = edits.get(pin.rumorId);
    if (
      !best ||
      ev.ms > best.ms ||
      (ev.ms === best.ms && ev.rumorId < best.rumorId)
    ) {
      edits.set(pin.rumorId, ev);
    }
  }

  const out: VerifiedPin[] = [];
  for (const pin of pins) {
    if (hidden.has(pin.rumorId)) continue;
    if (opts.banned?.has(pin.authorHex)) continue;
    const edit = edits.get(pin.rumorId);
    if (
      edit &&
      edit.rumorId !== pin.edited?.rumorId &&
      edit.ms > proofMs(pin)
    ) {
      out.push({
        ...pin,
        edited: {
          content: edit.content,
          createdAt: edit.createdAt,
          rumorId: edit.rumorId,
          local: true,
        },
      });
    } else {
      out.push(pin);
    }
  }
  return out;
}
