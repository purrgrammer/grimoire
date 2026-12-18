import { useEffect, useMemo, useState } from "react";
import type { AddressPointer, EventPointer } from "nostr-tools/nip19";
import { use$, useEventStore } from "applesauce-react/hooks";

import { SCRUPLE_TIP_CONFIG_KIND } from "@/constants/kinds";
import { useNostrEvent } from "@/hooks/useNostrEvent";
import { batchedAddressLoader } from "@/services/loaders";
import { parseAddressPointer } from "@/lib/nip89-helpers";
import {
  parseScrupleTip,
  parseScrupleTipConfig,
  resolveTipView,
  tipRecipient,
  type ScrupleTipView,
} from "@/lib/scruple-tip";
import type { NostrEvent } from "@/types/nostr";

/**
 * How long to wait for the recipient's kind 10022 before deciding they have
 * none. The loader's own completion usually settles it sooner; this is the
 * backstop for a relay that never answers.
 */
export const TIP_CONFIG_WAIT_MS = 6_000;

/**
 * A kind-9322 tip as it may be displayed, validated offline against the
 * recipient's kind 10022.
 *
 * The amount is never shown without the 10022: while it loads the tip is
 * `checking-recipient`; if the lookup settles empty (loader completed, or
 * {@link TIP_CONFIG_WAIT_MS} passed) it is invalid. A 10022 arriving later
 * still re-validates it. The load is batched — a feed of tips to many people
 * is one REQ per window, not one per row.
 */
export function useScrupleTip(event: NostrEvent): ScrupleTipView {
  const eventStore = useEventStore();
  // The decoder's own rule: the two must agree on who the recipient is.
  const recipient = useMemo(() => tipRecipient(event), [event]);

  const pointer = useMemo<AddressPointer | undefined>(
    () =>
      recipient
        ? { kind: SCRUPLE_TIP_CONFIG_KIND, pubkey: recipient, identifier: "" }
        : undefined,
    [recipient],
  );

  const configEvent = use$(
    () =>
      pointer
        ? eventStore.replaceable(pointer.kind, pointer.pubkey, "")
        : undefined,
    [pointer],
  );

  const [settledFor, setSettledFor] = useState<string | undefined>();
  useEffect(() => {
    if (!pointer) return;
    const settle = () => setSettledFor(pointer.pubkey);
    const subscription = batchedAddressLoader(pointer).subscribe({
      complete: settle,
      error: settle,
    });
    const timer = setTimeout(settle, TIP_CONFIG_WAIT_MS);
    return () => {
      subscription.unsubscribe();
      clearTimeout(timer);
    };
  }, [pointer]);

  const settled =
    configEvent !== undefined ||
    (recipient !== undefined && settledFor === recipient);

  return useMemo(
    () =>
      resolveTipView(
        parseScrupleTip(
          event,
          parseScrupleTipConfig(configEvent, SCRUPLE_TIP_CONFIG_KIND),
        ),
        settled,
      ),
    [event, configEvent, settled],
  );
}

/** First relay hint, if it looks like one. Never dialled here, only passed on. */
function relayHint(hint: string | undefined): string[] | undefined {
  return hint && /^wss?:\/\//.test(hint) && hint.length <= 512
    ? [hint]
    : undefined;
}

/** The tipped event's pointers, `a` first (it names the current version). */
export function useTippedEvent(tip: ScrupleTipView, event: NostrEvent) {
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
