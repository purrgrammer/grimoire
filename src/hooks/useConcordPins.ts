/**
 * The verified pins of one channel (CORD-04 §7).
 *
 * Two states this must keep apart, because §7 hangs a rule on the distinction:
 * a channel with NO pins, and a pin list this member cannot open — sealed under
 * a channel key epoch they never held. An empty view and an unopenable one look
 * identical, so the unreadable case is reported as such and rendered as
 * unavailable.
 *
 * Verification is per entry and never partial: an entry that fails any step of
 * §7 is dropped, so what comes back is only what this client proved for itself.
 *
 * Then the Chat plane this client holds amends what was proven (`amendPins`):
 * a self-deleted message is hidden, a newer Edit shows and is marked, and a
 * banned or moderator-removed author's pin is suppressed. It re-reads whenever
 * the channel's store rings, so a delete or Edit arriving live applies at once.
 */

import { useEffect, useMemo, useState } from "react";

import { chatModerationOf } from "@/lib/concord/chat";
import type { FoldedControl } from "@/lib/concord/control";
import { citationFromTags } from "@/lib/concord/edition";
import {
  amendPins,
  openSealedPinList,
  parsePinListContent,
  verifyPinEntries,
  type PinAmendment,
  type VerifiedPin,
} from "@/lib/concord/pins";
import type { Channel, Community } from "@/lib/concord/types";
import { channelScope, onWireScope } from "@/lib/concord/wire-bus";
import { dissolvedAt } from "@/services/concord-dissolution";
import accountManager from "@/services/accounts";
import { readPinAmendments } from "@/services/concord-rumor-store";
import { readRowJudges, type RowStands } from "@/services/concord-writer-judge";

export interface ConcordPins {
  /** Proven pins, newest first. */
  pins: VerifiedPin[];
  /** A list exists but this member's keys cannot open it. */
  unavailable: boolean;
}

const NONE: ConcordPins = { pins: [], unavailable: false };

export function useConcordPins(
  folded: FoldedControl | undefined,
  channel: Channel | undefined,
  community?: Community,
): ConcordPins {
  const content = channel ? folded?.pins.get(channel.idHex) : undefined;
  const proven = useMemo((): ConcordPins => {
    if (!content || !channel) return NONE;
    const parsed = parsePinListContent(content);
    if (parsed.form === "unreadable") return { pins: [], unavailable: true };

    let entries: unknown[];
    if (parsed.form === "public") {
      entries = parsed.entries;
    } else {
      // The sealed form names its epoch; only the key for THAT epoch opens it,
      // and a member who joined after the rotation holds none.
      const stream = channel.streams.find((s) => s.epoch === parsed.epoch);
      const opened = stream
        ? openSealedPinList(parsed.sealed, stream.group.convKey)
        : undefined;
      if (!opened) return { pins: [], unavailable: true };
      entries = opened;
    }

    const pins = verifyPinEntries(entries, channel.idHex);
    return {
      pins: pins.sort((a, b) => b.createdAt - a.createdAt),
      unavailable: false,
    };
  }, [content, channel]);

  // The amendments, keyed by what they were read for so a channel switch never
  // shows the previous channel's.
  const communityIdHex = community?.idHex;
  const channelIdHex = channel?.idHex;
  const idsKey = proven.pins.map((p) => p.rumorId).join(",");
  const key = `${communityIdHex}|${channelIdHex}|${idsKey}`;
  const [read, setRead] = useState<{
    key: string;
    local: PinAmendment[];
    dissolvedAtMs?: number;
  }>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!channelIdHex) return;
    return onWireScope(channelScope(channelIdHex), () =>
      setRevision((n) => n + 1),
    );
  }, [channelIdHex]);

  useEffect(() => {
    if (!communityIdHex || !channelIdHex || !idsKey) return;
    let cancelled = false;
    void (async () => {
      // A restricted Channel's ledger judges an Edit as it judges a post.
      const judge =
        folded && community
          ? (
              await readRowJudges(
                community,
                folded,
                accountManager.active$.value?.pubkey,
              ).catch(() => new Map<string, RowStands>())
            ).get(channelIdHex.toLowerCase())
          : undefined;
      const [local, dead] = await Promise.all([
        readPinAmendments(
          communityIdHex,
          channelIdHex,
          new Set(idsKey.split(",")),
          judge ? { stands: judge } : {},
        ),
        dissolvedAt(communityIdHex).catch(() => undefined),
      ]);
      if (!cancelled) setRead({ key, local, dissolvedAtMs: dead });
    })();
    return () => {
      cancelled = true;
    };
    // `key` covers the ids; `revision` is the store's ring.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, revision]);

  return useMemo(() => {
    if (!read || read.key !== key || !folded || !community) {
      // Before the store answers, the ban still applies: it needs no read.
      return folded && proven.pins.length > 0
        ? {
            ...proven,
            pins: amendPins(proven.pins, [], { banned: folded.banned }),
          }
        : proven;
    }
    const moderation = chatModerationOf(folded, community.id);
    return {
      ...proven,
      pins: amendPins(proven.pins, read.local, {
        banned: folded.banned,
        canDelete: (deleter, author, action) =>
          moderation.canDelete(deleter, author, {
            ms: action.ms,
            citation: citationFromTags(action.tags),
          }),
        ...(read.dissolvedAtMs !== undefined
          ? { dissolvedAtMs: read.dissolvedAtMs }
          : {}),
      }),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proven, read, key, folded, communityIdHex]);
}
