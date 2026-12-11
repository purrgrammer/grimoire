/**
 * Live call presence for the UI (CORD-07 §4).
 *
 * Two shapes, one subscription underneath: the open channel's full fold (who is
 * in the call, which identity they claim, whose hand is up) and a per-channel
 * head count for the sidebar. `watchChannelVoice` refcounts by channel address,
 * so watching every channel of a community costs one REQ per relay in total.
 */

import { useEffect, useMemo, useState } from "react";

import type { Channel } from "@/lib/concord/types";
import {
  EMPTY_VOICE_FOLD,
  inCallCount,
  type VoicePresenceFold,
} from "@/lib/concord/voice";
import { watchChannelVoice } from "@/services/concord-presence";

const NO_COUNTS: Map<string, number> = new Map();

/** Who is in this channel's call, updating as heartbeats arrive and go stale. */
export function useChannelVoice(
  relays: readonly string[],
  channel: Channel | undefined,
): VoicePresenceFold {
  // The relay list is rebuilt on every fold of the community; keying the effect
  // on the array identity would tear the subscription down and up again for a
  // set that never changed.
  const relayKey = relays.join(",");
  // The fold is stored against the watch that produced it, so switching
  // channel never renders the previous channel's call for a frame.
  const watchKey = channel
    ? `${relayKey}|${channel.idHex}|${channel.current.group.pk}|${channel.writersStamp ?? ""}`
    : null;
  const [watched, setWatched] = useState<{
    key: string;
    fold: VoicePresenceFold;
  } | null>(null);

  useEffect(() => {
    if (!channel || !watchKey) return;
    return watchChannelVoice(relayKey ? relayKey.split(",") : [], channel, {
      onFold: (fold) => setWatched({ key: watchKey, fold }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchKey]);

  return watchKey && watched?.key === watchKey
    ? watched.fold
    : EMPTY_VOICE_FOLD;
}

/**
 * How many members are in each channel's call, for the sidebar.
 *
 * Every readable channel is watched, not just the open one — a call you cannot
 * see is a call you never join, and the whole point of announcing presence over
 * the channel is that it is cheap to observe.
 */
export function useCommunityVoiceCounts(
  relays: readonly string[],
  channels: readonly Channel[],
): Map<string, number> {
  const [counts, setCounts] = useState<Map<string, number>>(NO_COUNTS);
  const relayKey = relays.join(",");
  // Identity of the watched set: channel ids paired with the epoch address the
  // presence rides, so a rekey re-subscribes and a reorder does not.
  const channelKey = channels
    // A Writers ledger that moves re-judges presence (`writersStamp`).
    .map((ch) => `${ch.idHex}:${ch.current.group.pk}:${ch.writersStamp ?? ""}`)
    .join(",");

  useEffect(() => {
    if (channels.length === 0) return;
    const urls = relayKey ? relayKey.split(",") : [];
    const stops = channels.map((channel) =>
      watchChannelVoice(urls, channel, {
        onFold: (fold) =>
          setCounts((prev) => {
            const now = inCallCount(fold);
            if ((prev.get(channel.idHex) ?? 0) === now) return prev;
            const next = new Map(prev);
            if (now === 0) next.delete(channel.idHex);
            else next.set(channel.idHex, now);
            return next;
          }),
      }),
    );
    return () => {
      for (const stop of stops) stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relayKey, channelKey]);

  // No channels watched means no calls, whatever an earlier set reported.
  return channels.length === 0 ? NO_COUNTS : counts;
}

/** The authors in a fold, for a roster that renders members rather than tiles. */
export function useVoiceAuthors(fold: VoicePresenceFold): string[] {
  return useMemo(() => fold.present.map((p) => p.author), [fold]);
}
