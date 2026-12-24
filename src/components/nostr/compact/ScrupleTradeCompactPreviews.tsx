import type { NostrEvent } from "@/types/nostr";
import { UserName } from "../UserName";
import { DefaultCompactPreview } from "./DefaultCompactPreview";
import { ScrupleRate } from "../kinds/scruple-ui";
import { ReceiptOutcome } from "../kinds/ScrupleTradeReceiptRenderer";
import { ReviewComment, ReviewMark } from "../kinds/ScrupleTradeReviewRenderer";
import {
  getScrupleReceipt,
  getScrupleReview,
  isScrupleReceipt,
  isScrupleReview,
} from "@/lib/scruple-trade";

/**
 * Compact previews for Scruple trade receipts (38384) and reviews (38385),
 * one line each, built like `ZapCompactPreview`. A foreign event of the same
 * kind (Mostro's rating or info) gets the default preview, as before.
 */

function InvalidLine({ text, reason }: { text: string; reason: string }) {
  return (
    <span
      className="block truncate text-xs text-muted-foreground"
      title={reason}
    >
      {text}: {reason}
    </span>
  );
}

/** [check] Trade completed [counterparty] [@ rate]. */
export function ScrupleTradeReceiptCompactPreview({
  event,
}: {
  event: NostrEvent;
}) {
  if (!isScrupleReceipt(event)) return <DefaultCompactPreview event={event} />;
  const receipt = getScrupleReceipt(event);
  if (receipt.status === "invalid")
    return (
      <InvalidLine text="Invalid Scruple receipt" reason={receipt.reason} />
    );
  return (
    <span className="flex items-center gap-1 text-sm truncate">
      <ReceiptOutcome receipt={receipt} />
      <UserName pubkey={receipt.counterparty} />
      <ScrupleRate rate={receipt.rate} shrink />
    </span>
  );
}

/** [icon] [Review|Dispute] [target] [comment]. */
export function ScrupleTradeReviewCompactPreview({
  event,
}: {
  event: NostrEvent;
}) {
  if (!isScrupleReview(event)) return <DefaultCompactPreview event={event} />;
  const review = getScrupleReview(event);
  if (review.status === "invalid")
    return <InvalidLine text="Invalid Scruple review" reason={review.reason} />;
  return (
    <span className="flex items-center gap-1 text-sm truncate">
      <ReviewMark review={review} compact />
      <UserName pubkey={review.target} />
      {review.comment && (
        <span className="truncate line-clamp-1 text-muted-foreground">
          <ReviewComment
            event={event}
            review={review}
            className="inline text-sm leading-none whitespace-normal"
          />
        </span>
      )}
    </span>
  );
}
