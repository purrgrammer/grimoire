import { getParsedContent } from "applesauce-content/text";
import { getEmojiOnlyTier, type EmojiOnlyTier } from "@/lib/emoji-only";
import type { NostrEvent } from "@/types/nostr";
import { defaultTransformers } from "../RichText";

/**
 * The emoji-only tier `RichText` would give this event's body with `bigEmoji`
 * on, ignoring the user's setting: the same parse (transformers, trimming) and
 * the same rules, so a caller deciding whether to hand an event to `RichText`
 * cannot disagree with how `RichText` will then render it.
 */
export function getEventEmojiOnlyTier(event: NostrEvent): EmojiOnlyTier | null {
  const trimmed = { ...event, content: event.content.trim() };
  return getEmojiOnlyTier(
    getParsedContent(trimmed, undefined, defaultTransformers, null),
  );
}
