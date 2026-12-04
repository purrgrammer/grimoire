/**
 * The Writers ledger's verdict on a STORED chat row (CORD-03 §1), for the
 * readers that scan rows rather than fold a timeline: unread counts,
 * notifications and reply previews. A held post is "never counted as unread,
 * notified, previewed"; a post the ledger stands behind is, wherever it came.
 *
 * Built from the same moderation wiring the timeline folds with
 * (`chatModerationOf` with the Guestbook's departures), so a badge never
 * counts what the timeline won't show, nor misses what it will.
 */

import {
  chatModerationOf,
  writerContextOf,
  type OpenedChat,
} from "@/lib/concord/chat";
import type { FoldedControl } from "@/lib/concord/control";
import type { WriterVerdict } from "@/lib/concord/writers";
import type { OpenedEvent } from "@/lib/concord/stream";
import type { Community } from "@/lib/concord/types";
import { writerDeparturesOf } from "@/services/concord-members";
import { queryPlane, rowToOpened } from "@/services/concord-rumor-store";
import type { ConcordRumorRow } from "@/services/db";

/** Whether the ledger stands behind a stored row. */
export type RowStands = (row: ConcordRumorRow) => boolean;

/**
 * One judge per Channel of `folded` that keeps a Writers ledger, keyed by
 * lowercase channel id. A Channel without one is absent: its rows are judged
 * as before (a writer-address row, which it can't have, never counts).
 *
 * `guestbook` is the Community's stored Guestbook; pass it in where a live
 * query must not read more than it watches.
 */
export function rowJudgesOf(
  community: Community,
  folded: FoldedControl,
  guestbook: readonly OpenedEvent[],
  self?: string,
): Map<string, RowStands> {
  const out = new Map<string, RowStands>();
  for (const [id, verdictOf] of rowVerdictsOf(
    community,
    folded,
    guestbook,
    self,
  )) {
    out.set(id, (row) => {
      const verdict = verdictOf(row);
      return verdict === "stands" || verdict === "roster";
    });
  }
  return out;
}

/**
 * Whether a row is a sign of presence (CORD-02 §5), per Channel that keeps a
 * Writers ledger: "a held post is never … taken as a sign of membership"
 * (CORD-03 §1). At a writer address only what the ledger stands behind
 * counts; at the read address everything counts but a held post, as before
 * the ledger — a row dropped for another reason (below a seal whose chain
 * this session hasn't walked, say) is no claim against its author.
 */
export function presenceJudgesOf(
  community: Community,
  folded: FoldedControl,
  guestbook: readonly OpenedEvent[],
): Map<string, RowStands> {
  const out = new Map<string, RowStands>();
  for (const [id, verdictOf] of rowVerdictsOf(community, folded, guestbook)) {
    out.set(id, (row) => {
      const atWriter = row.tags.some((t) => t[0] === "wepoch");
      const verdict = verdictOf(row);
      return atWriter ? verdict === "stands" : verdict !== "held";
    });
  }
  return out;
}

function rowVerdictsOf(
  community: Community,
  folded: FoldedControl,
  guestbook: readonly OpenedEvent[],
  self?: string,
): Map<string, (row: ConcordRumorRow) => WriterVerdict | undefined> {
  const out = new Map<
    string,
    (row: ConcordRumorRow) => WriterVerdict | undefined
  >();
  if (!folded.writers || folded.writers.size === 0) return out;
  let departures: ReturnType<typeof writerDeparturesOf> | undefined;
  try {
    departures = writerDeparturesOf(community, folded, guestbook);
  } catch {
    // A Guestbook that can't be folded proves no departure.
    departures = undefined;
  }
  for (const channelIdHex of folded.writers.keys()) {
    const id = channelIdHex.toLowerCase();
    const judge = chatModerationOf(
      folded,
      community.id,
      id,
      undefined,
      undefined,
      {
        ...writerContextOf(community),
        ...(departures ? { departures } : {}),
        ...(self ? { self } : {}),
      },
    ).judgeWrite;
    if (!judge) continue;
    out.set(id, (row) => {
      try {
        const opened: OpenedChat = {
          ...rowToOpened(row),
          channelIdHex: id,
          epoch: 0n,
        };
        return judge(opened);
      } catch {
        return undefined;
      }
    });
  }
  return out;
}

/** {@link rowJudgesOf}, reading the stored Guestbook. */
export async function readRowJudges(
  community: Community,
  folded: FoldedControl,
  self?: string,
): Promise<Map<string, RowStands>> {
  if (!folded.writers || folded.writers.size === 0) return new Map();
  const guestbook = await queryPlane(community.idHex, "guestbook").catch(
    () => [] as OpenedEvent[],
  );
  return rowJudgesOf(community, folded, guestbook, self);
}
