/**
 * The subgroup links of a set of NIP-29 groups, keyed `relayUrl'groupId`.
 *
 * Read out of the store rather than fetched: every row in the Groups section
 * already keeps its group's `kind:39000` live through `useGroupMetadata`, so
 * the tree costs no REQ of its own.
 *
 * Relay-scoped STRICTLY. `useGroupMetadata` falls back to any copy of the
 * event when none was seen on the right relay, which is fine for a name and
 * wrong for a tree: "the `kind:39000` from the relay currently serving the
 * group's events is authoritative", and a same-named group elsewhere would
 * otherwise re-parent this one.
 */

import { useMemo } from "react";
import { use$ } from "applesauce-react/hooks";
import { getSeenRelays } from "applesauce-core/helpers/relays";
import eventStore from "@/services/event-store";
import { groupLinks, type GroupLinks } from "@/lib/nip29/tree";
import { groupKey } from "@/lib/nip29/group-selection";

const bare = (url: string) => url.replace(/\/$/, "");

export function useGroupLinks(
  groups: ReadonlyArray<{ groupId: string; relayUrl: string }>,
): Map<string, GroupLinks> {
  const ids = useMemo(
    () => [...new Set(groups.map((g) => g.groupId))].sort(),
    [groups],
  );
  const idsKey = ids.join("\n");

  const events = use$(
    () =>
      ids.length > 0
        ? eventStore.timeline([{ kinds: [39000], "#d": ids }])
        : undefined,
    // The joined ids, not the array: the list is rebuilt on every fold.
    [idsKey],
  );

  return useMemo(() => {
    const links = new Map<string, GroupLinks>();
    if (!events) return links;
    for (const group of groups) {
      const relay = bare(group.relayUrl);
      // Newest first, so the first match is the current one.
      const metadata = events.find(
        (event) =>
          event.tags.some((t) => t[0] === "d" && t[1] === group.groupId) &&
          [...(getSeenRelays(event) ?? [])].some((url) => bare(url) === relay),
      );
      if (metadata) links.set(groupKey(group), groupLinks(metadata));
    }
    return links;
  }, [events, groups]);
}
