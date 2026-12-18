import type { NostrEvent } from "@/types/nostr";
import { UserName } from "../UserName";
import { RichText } from "../RichText";
import { ScrupleTipAmount } from "../kinds/ScrupleTipRenderer";
import { useTippedEvent } from "@/hooks/useScrupleTip";
import { getScrupleTip } from "@/lib/scruple-tip";

/**
 * Compact preview for kind 9322 (Scruple Tip, draft NIP).
 *
 * Layout mirrors {@link ZapCompactPreview}: [amount] [caveats] [recipient]
 * [message] [what was tipped]. The amount and its "not verified" caveat come from
 * `ScrupleTipAmount`, the only component allowed to draw one.
 */
export function ScrupleTipCompactPreview({ event }: { event: NostrEvent }) {
  const tip = getScrupleTip(event);
  const { target } = useTippedEvent(tip, event);

  if (tip.status === "invalid") {
    return (
      <span
        className="block text-xs italic text-muted-foreground whitespace-normal"
        title={tip.reason}
      >
        Scruple tip could not be validated: {tip.reason}
      </span>
    );
  }

  // `flex-wrap` + `whitespace-normal`: on a narrow row the caveats wrap to a
  // second line rather than being clipped. The name and the message are what
  // shrink: the name truncates, the message and target share the tail.
  return (
    <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-sm whitespace-normal">
      <ScrupleTipAmount tip={tip} compact />
      {tip.recipient && (
        <UserName
          pubkey={tip.recipient}
          className="min-w-0 max-w-[12rem] truncate"
        />
      )}
      {(event.content || target) && (
        <span className="min-w-0 flex-1 basis-24 truncate">
          {event.content && (
            <RichText
              event={event}
              className="inline text-sm leading-none"
              options={{ showMedia: false, showEventEmbeds: false }}
            />
          )}
          {target && (
            <span className="text-muted-foreground">
              {" "}
              <RichText
                event={target}
                className="inline text-sm leading-none"
                options={{ showMedia: false, showEventEmbeds: false }}
              />
            </span>
          )}
        </span>
      )}
    </span>
  );
}
