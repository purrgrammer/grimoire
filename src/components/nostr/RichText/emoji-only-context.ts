import { createContext, useContext } from "react";
import type { EmojiOnlyTier } from "@/lib/emoji-only";

interface EmojiOnlyState {
  /** The size tier of the body being rendered, or null if it is normal size. */
  tier: EmojiOnlyTier | null;
  /**
   * The body is a drawing tiled out of emoji rows. Its line boxes are exactly
   * one image tall, so an image must sit on the line's bottom edge rather than
   * on the text baseline, where the descender space would reopen the seam.
   */
  art: boolean;
  /**
   * Called by an emoji node whose image did not load. An enlarged body made of
   * a shortcode's fallback text is a 48px line holding 14px words, so the body
   * goes back to normal size instead.
   */
  onImageError: () => void;
}

/**
 * Tells the emoji nodes of a `RichText` body that the body around them is
 * enlarged or tiled, so custom emoji images can size and align themselves to
 * match.
 */
export const EmojiOnlyContext = createContext<EmojiOnlyState>({
  tier: null,
  art: false,
  onImageError: () => {},
});

export function useEmojiOnly() {
  return useContext(EmojiOnlyContext);
}
