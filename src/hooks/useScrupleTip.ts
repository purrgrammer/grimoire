import { useMemo } from "react";
import type { AddressPointer, EventPointer } from "nostr-tools/nip19";

import { SCRUPLE_TIP_CONFIG_KIND } from "@/constants/kinds";
import {
  useBatchedAddressableEvent,
  useNostrEvent,
} from "@/hooks/useNostrEvent";
import { parseAddressPointer } from "@/lib/nip89-helpers";
import {
  parseScrupleTip,
  parseScrupleTipConfig,
  type ScrupleTip,
} from "@/lib/scruple-tip";
import type { NostrEvent } from "@/types/nostr";

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * A kind-9322 tip, validated offline against the recipient's kind 10022.
 *
 * Never waits on the 10022: until it arrives (or if it never does) the tip
 * reads `recipient-unchecked`, and it re-validates to `valid` / `invalid` the
 * moment the store has it. The load is batched — a feed of tips to many
 * people is one REQ per window, not one per row.
 */
export function useScrupleTip(event: NostrEvent): ScrupleTip {
  const recipient = useMemo(() => {
    const p = event.tags.filter((t) => t[0] === "p");
    return p.length === 1 && HEX64.test(p[0][1] ?? "") ? p[0][1] : undefined;
  }, [event]);

  const pointer = useMemo<AddressPointer | undefined>(
    () =>
      recipient
        ? { kind: SCRUPLE_TIP_CONFIG_KIND, pubkey: recipient, identifier: "" }
        : undefined,
    [recipient],
  );
  const configEvent = useBatchedAddressableEvent(pointer);

  return useMemo(
    () =>
      parseScrupleTip(
        event,
        parseScrupleTipConfig(configEvent, SCRUPLE_TIP_CONFIG_KIND),
      ),
    [event, configEvent],
  );
}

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
