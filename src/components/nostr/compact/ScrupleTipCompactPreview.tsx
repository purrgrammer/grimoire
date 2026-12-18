import type { NostrEvent } from "@/types/nostr";
import { UserName } from "../UserName";
import { RichText } from "../RichText";
import { ScrupleTipAmount } from "../kinds/ScrupleTipRenderer";
import { useTippedEvent } from "@/hooks/useScrupleTip";
import { getScrupleTip } from "@/lib/scruple-tip";
import { getSemanticContentEvent } from "@/lib/semantic-author";

/**
 * Compact preview for kind 9322 (Scruple Tip, draft NIP).
 *
 * One line, built like {@link ZapCompactPreview}: [amount] [recipient]
 * [message] [what was tipped]. The amount comes from `ScrupleTipAmount`, the
 * only component allowed to draw one. Validation details live in the detail
 * view.
 */
export function ScrupleTipCompactPreview({ event }: { event: NostrEvent }) {
  const tip = getScrupleTip(event);
  const { target } = useTippedEvent(tip, event);
  // A tipped zap renders its request, which holds the comment and emoji tags.
  const targetForPreview = target ? getSemanticContentEvent(target) : undefined;

  if (tip.status === "invalid") {
    return (
      <span
        className="block truncate text-xs text-muted-foreground"
        title={tip.reason}
      >
        Invalid Scruple tip: {tip.reason}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-1 text-sm truncate">
      <ScrupleTipAmount grains={tip.totalGrains} compact />
      {tip.recipient && <UserName pubkey={tip.recipient} />}
      {event.content && (
        <span className="truncate line-clamp-1 flex-shrink-0">
          <RichText
            event={event}
            className="inline text-sm leading-none whitespace-normal"
            options={{ showMedia: false, showEventEmbeds: false }}
          />
        </span>
      )}
      {targetForPreview && (
        <span className="text-muted-foreground truncate line-clamp-1">
          <RichText
            event={targetForPreview}
            className="inline text-sm leading-none whitespace-normal"
            options={{ showMedia: false, showEventEmbeds: false }}
          />
        </span>
      )}
    </span>
  );
}
