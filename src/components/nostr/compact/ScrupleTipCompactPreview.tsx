import type { NostrEvent } from "@/types/nostr";
import { UserName } from "../UserName";
import { RichText } from "../RichText";
import { ScrupleTipAmount } from "../kinds/ScrupleTipRenderer";
import { useScrupleTip, useTippedEvent } from "@/hooks/useScrupleTip";

/**
 * Compact preview for kind 9322 (Scruple Tip, draft NIP).
 *
 * Layout mirrors {@link ZapCompactPreview}: [amount] [recipient] [message]
 * [what was tipped]. The amount and its "not verified" caveat come from
 * `ScrupleTipAmount`, the only component allowed to draw one.
 */
export function ScrupleTipCompactPreview({ event }: { event: NostrEvent }) {
  const tip = useScrupleTip(event);
  const { target } = useTippedEvent(tip, event);

  if (tip.status === "invalid") {
    return (
      <span
        className="text-xs italic text-muted-foreground truncate"
        title={tip.reason}
      >
        Scruple tip could not be validated: {tip.reason}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-1 text-sm truncate">
      <ScrupleTipAmount tip={tip} compact />
      <UserName pubkey={tip.recipient} />
      {event.content && (
        <span className="truncate line-clamp-1 flex-shrink-0">
          <RichText
            event={event}
            className="inline text-sm leading-none whitespace-normal"
            options={{ showMedia: false, showEventEmbeds: false }}
          />
        </span>
      )}
      {target && (
        <span className="text-muted-foreground truncate line-clamp-1">
          <RichText
            event={target}
            className="inline text-sm leading-none whitespace-normal"
            options={{ showMedia: false, showEventEmbeds: false }}
          />
        </span>
      )}
    </span>
  );
}
