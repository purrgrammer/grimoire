/**
 * Where else a NIP-29 group's admins now list it.
 *
 * NIP-29: clients "SHOULD periodically — and MUST, if their primary relay for
 * a group is offline or unreachable — look at the `kind:10009` event of the
 * group's admins". Done once per opened conversation, which covers both: a
 * group is opened far more often than it moves, and an unreachable relay is
 * noticed by opening it.
 *
 * The admins come from the conversation when its relay answered, and from the
 * local cache when it did not — the case this exists for.
 */

import { useEffect, useMemo, useState } from "react";
import { use$ } from "applesauce-react/hooks";
import eventStore from "@/services/event-store";
import { addressLoader } from "@/services/loaders";
import { readGroupAdmins } from "@/services/nip29-admins";
import {
  findRelocations,
  KIND_GROUP_LIST,
  type GroupRelocation,
} from "@/lib/nip29/relocation";
import type { Conversation } from "@/types/chat";

/** Lists fetched per group. A handful of admins is plenty to notice a move. */
const MAX_ADMINS_ASKED = 8;
const NONE: GroupRelocation[] = [];

export function useGroupRelocation(
  conversation: Conversation | undefined,
): GroupRelocation[] {
  const isGroup = conversation?.protocol === "nip-29";
  const groupId = isGroup ? conversation?.metadata?.groupId : undefined;
  const relayUrl = isGroup ? conversation?.metadata?.relayUrl : undefined;

  const listed = useMemo(
    () =>
      (conversation?.participants ?? [])
        .filter((p) => p.role === "admin" || p.role === "moderator")
        .map((p) => p.pubkey),
    [conversation?.participants],
  );

  // The cache answers for the group it was read for, never the previous one.
  const [cached, setCached] = useState<{ key: string; admins: string[] }>();
  const key = groupId && relayUrl ? `${relayUrl}'${groupId}` : undefined;
  useEffect(() => {
    if (!key || !groupId || !relayUrl || listed.length > 0) return;
    let cancelled = false;
    void readGroupAdmins(relayUrl, groupId).then((admins) => {
      if (!cancelled) setCached({ key, admins });
    });
    return () => {
      cancelled = true;
    };
  }, [key, groupId, relayUrl, listed.length]);

  const admins = useMemo(() => {
    const fromCache = cached && cached.key === key ? cached.admins : [];
    const known = listed.length > 0 ? listed : fromCache;
    return [...new Set(known)].sort().slice(0, MAX_ADMINS_ASKED);
  }, [listed, cached, key]);
  const adminsKey = admins.join(",");

  // The loader picks each admin's relays; it completes on its own. Keyed on
  // the joined keys rather than the array, which is rebuilt whenever the
  // participants are.
  useEffect(() => {
    if (!key || !adminsKey) return;
    const subs = adminsKey.split(",").map((pubkey) =>
      addressLoader({
        kind: KIND_GROUP_LIST,
        pubkey,
        identifier: "",
      }).subscribe({ error: () => undefined }),
    );
    return () => subs.forEach((sub) => sub.unsubscribe());
  }, [key, adminsKey]);

  const lists = use$(
    () =>
      admins.length > 0
        ? eventStore.timeline([{ kinds: [KIND_GROUP_LIST], authors: admins }])
        : undefined,
    [adminsKey],
  );

  return useMemo(
    () =>
      groupId && relayUrl && lists
        ? findRelocations(groupId, relayUrl, admins, lists)
        : NONE,
    [groupId, relayUrl, admins, lists],
  );
}
