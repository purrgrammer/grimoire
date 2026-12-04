/**
 * Future-dated chat rumors — CORD-03 §3.
 *
 * A rumor's `created_at` is whatever its author wrote, and the reader's clock is
 * the only thing to judge it by. CORD-03 §3 fixes two thresholds:
 *
 * - A message (kind 9 or 1111) dated more than a few seconds past the clock is
 *   HELD: stored, but neither shown, counted nor announced until its time
 *   arrives, and then treated as if it arrived then. Shown early, it would sit
 *   below everything sent after it.
 * - One dated more than an hour ahead isn't held at all. It is refused at
 *   ingest and stays on the relays until its date nears — the next backfill
 *   re-reads it — so the store never holds a plaintext row nobody can see.
 *
 * Both numbers live here so the fold, the store, the unread scan and the read
 * stamp bound by the SAME skew: bound the count and not the stamp, and a
 * future-dated row pins the badge; bound the fold and not the count, and a
 * message counts as unread before anyone could read it.
 */

import { KIND_COMMENT, KIND_MESSAGE } from "@/lib/concord/kinds";

/**
 * How far past the reader's clock a message may be dated and still show at
 * once — "a few seconds" (CORD-03 §3), room for ordinary clock skew between
 * two honest devices. Grimoire dates its own sends `now`, so nothing it sends
 * is ever held by its own reader.
 */
export const CHAT_HOLD_SKEW_SECS = 5;

/**
 * Past this a message isn't held, it is refused at ingest (CORD-03 §3, the
 * "hour ahead"; CORD-02 §5 drops a plane entry at the same horizon).
 */
export const CHAT_FUTURE_HORIZON_SECS = 3600;

/** Whether a rumor of this kind is one the hold rule applies to. */
export function isHoldableKind(kind: number): boolean {
  return kind === KIND_MESSAGE || kind === KIND_COMMENT;
}

/**
 * Whether a message is dated far enough ahead of `nowSecs` that the reader
 * withholds it for now. Only messages are held; a reaction or delete dated
 * ahead decorates whatever it names as soon as that is visible.
 */
export function isHeldMessage(
  kind: number,
  createdAt: number,
  nowSecs: number,
): boolean {
  return isHoldableKind(kind) && createdAt > nowSecs + CHAT_HOLD_SKEW_SECS;
}

/** Whether a chat rumor is dated past the horizon ingest refuses at. */
export function isBeyondHorizon(createdAt: number, nowSecs: number): boolean {
  return createdAt > nowSecs + CHAT_FUTURE_HORIZON_SECS;
}

/**
 * The moment (epoch ms) a message held for being dated `createdAt` comes due,
 * i.e. when `isHeldMessage` first turns false. One second past the boundary,
 * so a fold run on the timer sees the clock on the other side of it.
 */
export function holdReleaseAtMs(createdAt: number): number {
  return (createdAt - CHAT_HOLD_SKEW_SECS + 1) * 1000;
}
