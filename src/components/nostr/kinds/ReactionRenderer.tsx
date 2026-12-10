import { BaseEventProps, BaseEventContainer } from "./BaseEventRenderer";
import { Heart, ThumbsUp, ThumbsDown, Flame, Smile } from "lucide-react";
import { useNostrEventState } from "@/hooks/useNostrEvent";
import { useMemo } from "react";
import { NostrEvent } from "@/types/nostr";
import { KindRenderer } from "./index";
import { EventCardSkeleton } from "@/components/ui/skeleton";
import { EventNotFound } from "../EventNotFound";
import { parseReplaceableAddress } from "applesauce-core/helpers/pointers";
import { EMOJI_SHORTCODE_REGEX } from "@/lib/emoji-helpers";
import { useSettings } from "@/hooks/useSettings";
import { RichText } from "../RichText";
import { getEventEmojiOnlyTier } from "../RichText/event-emoji-only-tier";

/** NIP-25 like ("+" or empty) and dislike ("-"): always the icon, never text. */
const LIKE_DISLIKE = new Set(["", "+", "-"]);

/**
 * Renderer for Kind 7 - Reactions
 * Displays emoji/reaction with the event being reacted to
 * Supports both e tags (event ID) and a tags (address/replaceable events)
 */
export function Kind7Renderer({ event }: BaseEventProps) {
  // Get the reaction content (usually an emoji)
  const reaction = event.content || "❤️";

  // NIP-30: Custom emoji support
  // emoji tags format: ["emoji", "shortcode", "image_url"]
  const emojiTags = event.tags.filter((tag) => tag[0] === "emoji");
  const customEmojis = useMemo(() => {
    const map: Record<string, string> = {};
    emojiTags.forEach((tag) => {
      if (tag[1] && tag[2]) {
        map[tag[1]] = tag[2]; // shortcode -> image_url
      }
    });
    return map;
  }, [emojiTags]);

  // Parse reaction content to detect custom emoji shortcodes
  // Format: :shortcode: in the content
  const parsedReaction = useMemo(() => {
    const match = reaction.match(EMOJI_SHORTCODE_REGEX);
    if (match && customEmojis[match[1]]) {
      return {
        type: "custom" as const,
        shortcode: match[1],
        url: customEmojis[match[1]],
      };
    }
    return {
      type: "unicode" as const,
      emoji: reaction,
    };
  }, [reaction, customEmojis]);

  // With "Big emoji" on, an emoji-only reaction renders through RichText at
  // the size an emoji-only note body would — same detection, same tiers, and
  // the same refusal of a custom emoji whose URL cannot load. Anything else
  // (like/dislike, text, a wall of emoji) keeps the indicator below.
  const { settings } = useSettings();
  const bigEmojiSetting = settings?.appearance?.bigEmoji ?? true;
  const bigEmoji = useMemo(
    () =>
      bigEmojiSetting &&
      !LIKE_DISLIKE.has(event.content.trim()) &&
      getEventEmojiOnlyTier(event) !== null,
    [bigEmojiSetting, event],
  );

  // Get the event being reacted to (e tag for regular events)
  const eTag = event.tags.find((tag) => tag[0] === "e");
  const reactedEventId = eTag?.[1];
  const reactedRelay = eTag?.[2]; // Optional relay hint

  // Get the address being reacted to (a tag for replaceable events)
  const aTag = event.tags.find((tag) => tag[0] === "a");
  const reactedAddress = aTag?.[1]; // Format: kind:pubkey:d-tag

  // Parse a tag coordinate using applesauce helper (renamed in v5).
  // Memoized because it feeds `eventPointer`'s deps: a fresh object every
  // render busts that memo, and `useNostrEvent` then tears down and reopens
  // the REQ every render — which for an "a" tag reaction means the load never
  // reaches EOSE and the embed sits in its skeleton forever.
  const addressPointer = useMemo(
    () => (reactedAddress ? parseReplaceableAddress(reactedAddress) : null),
    [reactedAddress],
  );

  // Create event pointer for fetching
  const eventPointer = useMemo(() => {
    if (reactedEventId) {
      return {
        id: reactedEventId,
        relays: reactedRelay ? [reactedRelay] : undefined,
      };
    }
    if (addressPointer) {
      return {
        kind: addressPointer.kind,
        pubkey: addressPointer.pubkey,
        identifier: addressPointer.identifier || "",
        relays: [],
      };
    }
    return undefined;
  }, [reactedEventId, reactedRelay, addressPointer]);

  // Fetch the reacted event. The reaction goes along as relay context: its "e"
  // tag frequently carries no hint at all, and then the "p" tag author's
  // outbox — plus the relay that served the reaction — is the only routing
  // that exists for the note being reacted to.
  const { event: reactedEvent, status: reactedStatus } = useNostrEventState(
    eventPointer,
    event,
  );

  // Map common reactions to icons
  const getReactionIcon = (content: string) => {
    switch (content) {
      case "❤️":
      case "♥️":
      case "+":
        return <Heart className="size-4 fill-red-500 text-red-500" />;
      case "👍":
        return <ThumbsUp className="size-4 fill-green-500 text-green-500" />;
      case "👎":
        return <ThumbsDown className="size-4 fill-red-500 text-red-500" />;
      case "🔥":
        return <Flame className="size-4 fill-orange-500 text-orange-500" />;
      case "😄":
      case "😊":
        return <Smile className="size-4 fill-yellow-500 text-yellow-500" />;
      default:
        return <span className="text-xl">{content}</span>;
    }
  };

  return (
    <BaseEventContainer event={event}>
      <div className="flex flex-col gap-2">
        {/* Reaction indicator */}
        <div className="flex items-center gap-2">
          {bigEmoji ? (
            <RichText
              event={event}
              options={{
                bigEmoji: true,
                showMedia: false,
                showEventEmbeds: false,
              }}
            />
          ) : parsedReaction.type === "custom" ? (
            <img
              src={parsedReaction.url}
              alt={`:${parsedReaction.shortcode}:`}
              title={`:${parsedReaction.shortcode}:`}
              className="size-6 inline-block"
            />
          ) : (
            getReactionIcon(parsedReaction.emoji)
          )}
        </div>

        {/* Embedded event (if loaded) */}
        {reactedEvent && (
          <div className="border border-muted">
            <EmbeddedEvent event={reactedEvent} />
          </div>
        )}

        {/* No relay had it — a skeleton here would never fill in */}
        {!reactedEvent && reactedStatus === "not-found" && (
          <EventNotFound
            eventPointer={reactedEventId ? { id: reactedEventId } : undefined}
            addressPointer={addressPointer ?? undefined}
          />
        )}

        {/* Loading state */}
        {reactedEventId && !reactedEvent && reactedStatus === "loading" && (
          <div className="border border-muted p-2">
            <EventCardSkeleton variant="compact" showActions={false} />
          </div>
        )}
      </div>
    </BaseEventContainer>
  );
}

/**
 * Embedded event renderer - uses KindRenderer for recursive rendering
 */
function EmbeddedEvent({ event }: { event: NostrEvent }) {
  return <KindRenderer event={event} />;
}
