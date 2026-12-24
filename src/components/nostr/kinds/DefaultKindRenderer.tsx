import { memo } from "react";
import { getEventFallbackDisplay } from "@/lib/event-fallback";
import { BaseEventContainer, type BaseEventProps } from "./BaseEventRenderer";

/**
 * Default renderer for kinds without custom implementations
 * Shows basic event info with raw content
 * Right-click or tap menu button to access event menu
 *
 * Tag-only kinds carry no content, so fall back to the NIP-31 `alt`
 * description before showing the empty-content placeholder.
 *
 * Its own module so a renderer that shares a kind with another schema (the
 * Scruple trade events) can hand foreign events back to it.
 */
export const DefaultKindRenderer = memo(function DefaultKindRenderer({
  event,
}: BaseEventProps) {
  const display = getEventFallbackDisplay(event);

  return (
    <BaseEventContainer event={event}>
      <div className="text-sm text-muted-foreground">
        {display.type === "alt" ? (
          <p className="text-xs italic line-clamp-6 break-words">
            {display.text}
          </p>
        ) : (
          <pre className="text-xs overflow-x-auto whitespace-pre-wrap break-words">
            {display.type === "content" ? display.text : "(empty content)"}
          </pre>
        )}
      </div>
    </BaseEventContainer>
  );
});
