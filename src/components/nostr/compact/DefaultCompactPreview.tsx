import type { NostrEvent } from "@/types/nostr";
import { getEventDisplayTitle } from "@/lib/event-title";
import { RichText } from "../RichText";

/**
 * Default compact preview for events without a specific renderer
 * Shows event title/content preview with RichText
 */
export function DefaultCompactPreview({ event }: { event: NostrEvent }) {
  // Try to get a title, fall back to content preview
  const title = getEventDisplayTitle(event, false);

  // If event has a specific title (not the content itself), show it as plain text
  // Otherwise, render the full event content with RichText for custom emoji support
  const hasSpecificTitle = title !== event.content;

  return (
    <span className="truncate line-clamp-1 text-muted-foreground text-sm">
      {hasSpecificTitle ? (
        <RichText
          content={title}
          className="inline text-sm leading-none whitespace-normal"
          options={{ showMedia: false, showEventEmbeds: false }}
        />
      ) : (
        <RichText
          event={event}
          className="inline text-sm leading-none whitespace-normal"
          options={{ showMedia: false, showEventEmbeds: false }}
        />
      )}
    </span>
  );
}
