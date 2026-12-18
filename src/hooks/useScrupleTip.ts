import { useMemo } from "react";
import type { AddressPointer, EventPointer } from "nostr-tools/nip19";

import { useNostrEvent } from "@/hooks/useNostrEvent";
import { parseAddressPointer } from "@/lib/nip89-helpers";
import type { ScrupleTip } from "@/lib/scruple-tip";
import type { NostrEvent } from "@/types/nostr";

/** First relay hint, if it looks like one. Never dialled here, only passed on. */
function relayHint(hint: string | undefined): string[] | undefined {
  return hint && /^wss?:\/\//.test(hint) && hint.length <= 512
    ? [hint]
    : undefined;
}

/** The tipped event's pointers, `a` first (it names the current version). */
export function useTippedEvent(tip: ScrupleTip, event: NostrEvent) {
  const pointers = useMemo(() => {
    const address: AddressPointer | null = tip.targetAddress
      ? parseAddressPointer(tip.targetAddress)
      : null;
    const byId: EventPointer | null = tip.targetEventId
      ? { id: tip.targetEventId, relays: relayHint(tip.targetRelay) }
      : null;
    return { address, byId };
  }, [tip.targetAddress, tip.targetEventId, tip.targetRelay]);

  // The tip is the relay context: its `p` tag is the tipped event's author,
  // whose outbox routes the lookup — the same as a zap receipt's.
  const byAddress = useNostrEvent(pointers.address ?? undefined, event);
  const byId = useNostrEvent(pointers.byId ?? undefined, event);
  return {
    pointed: pointers.address !== null || pointers.byId !== null,
    target: byAddress ?? byId,
  };
}
