import { useMemo, type ReactNode } from "react";
import {
  defaultTransformers,
  RichText,
  type ParserOptions,
} from "@/components/nostr/RichText";
import { roleMentions as roleMentionTransformer } from "@/lib/role-mention-transformer";
import type { NostrEvent } from "@/types/nostr";

/**
 * The body of a chat message, as every chat window renders it — NIP-29 groups,
 * NIP-17 DMs, NIP-53 live chat and NIP-10/22 threads all go through
 * `ChatViewer`, and so through this.
 *
 * An emoji-only message renders large, under the user's "Big emoji" setting.
 * `replyPreview` is the quote of the message this one answers; it sits above
 * the body at its own size and never counts towards emoji-only.
 */
export function ChatMessageBody({
  event,
  replyPreview,
  roleMentions,
}: {
  event: NostrEvent;
  replyPreview?: ReactNode;
  /** Concord role mentions the message honours (CORD-03 §3). */
  roleMentions?: readonly { name: string; color: number; notifies: boolean }[];
}) {
  // Per message, uncached: whether `@name` is a mention depends on the Roster
  // as it stands, not on the text alone.
  const parserOptions = useMemo(
    (): ParserOptions | undefined =>
      roleMentions && roleMentions.length > 0
        ? {
            transformers: [
              ...defaultTransformers,
              roleMentionTransformer(roleMentions),
            ] as ParserOptions["transformers"],
            cacheKey: null,
          }
        : undefined,
    [roleMentions],
  );
  return (
    <RichText
      className="text-sm leading-tight"
      event={event}
      options={{ bigEmoji: true }}
      {...(parserOptions ? { parserOptions } : {})}
    >
      {replyPreview || undefined}
    </RichText>
  );
}
