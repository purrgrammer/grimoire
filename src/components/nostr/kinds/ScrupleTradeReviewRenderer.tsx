import {
  CircleHelp,
  Minus,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
} from "lucide-react";
import type { NostrEvent } from "@/types/nostr";
import {
  BaseEventContainer,
  ClickableEventTitle,
  type BaseEventProps,
} from "./BaseEventRenderer";
import { DefaultKindRenderer } from "./DefaultKindRenderer";
import { UserName } from "../UserName";
import { RichText } from "../RichText";
import { Label } from "@/components/ui/label";
import { DetailRow, InertText } from "./scruple-ui";
import {
  getScrupleReview,
  isScrupleReview,
  type ValidScrupleReview,
} from "@/lib/scruple-trade";

/**
 * Kind 38385 in Scruple Talk's schema: a trade review or dispute (see
 * `src/lib/scruple-trade.ts`). Mostro's instance info shares the kind; that,
 * and anything else that is not a Scruple review, goes to the unknown-kind
 * fallback exactly as before.
 *
 * The feed row is a rating mark, the word, the target and the comment. The
 * `t` tags, ids, client and the caveat live in the detail view. No
 * aggregation, no score: one event is one person's claim.
 */

const REVIEW_CAVEAT =
  "Anyone can publish a review about anyone. Grimoire does not check that a trade took place, so this is not a reputation score.";

const COMMENT_OPTIONS = { showMedia: false, showEventEmbeds: false } as const;

const RATING_MARKS = {
  positive: { Icon: ThumbsUp, className: "text-success", word: "Positive" },
  neutral: { Icon: Minus, className: "text-muted-foreground", word: "Neutral" },
  negative: {
    Icon: ThumbsDown,
    className: "text-destructive",
    word: "Negative",
  },
} as const;

function ratingMark(review: ValidScrupleReview) {
  return review.ratingKnown
    ? RATING_MARKS[review.rating as keyof typeof RATING_MARKS]
    : { Icon: CircleHelp, className: "text-muted-foreground", word: null };
}

const isDispute = (review: ValidScrupleReview) =>
  review.reviewType === "dispute";

/** The dispute marker: warning icon and bold text, distinct from a review. */
function DisputeMark() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-warning">
      <TriangleAlert className="size-4" />
      <span>Dispute</span>
    </span>
  );
}

/**
 * "Positive review", "Dispute", or for unknown values the published words as
 * inert text. `compact` says just "Review" after the rating icon.
 */
export function ReviewMark({
  review,
  compact = false,
}: {
  review: ValidScrupleReview;
  compact?: boolean;
}) {
  if (isDispute(review)) return <DisputeMark />;
  const { Icon, className, word } = ratingMark(review);
  const type = review.reviewTypeKnown ? "review" : review.reviewType;
  let text: string;
  if (compact) text = review.reviewTypeKnown ? "Review" : review.reviewType;
  else if (word) text = `${word} ${type}`;
  else text = `${review.rating} ${type}`;
  return (
    <span
      className="inline-flex max-w-40 shrink-0 items-center gap-1 font-medium"
      title={review.ratingKnown ? undefined : "unknown rating"}
    >
      <Icon className={`size-4 shrink-0 ${className}`} />
      <span className="truncate">{text}</span>
    </span>
  );
}

/** The comment through RichText, media and embeds off. */
export function ReviewComment({
  event,
  review,
  className,
}: {
  event: NostrEvent;
  review: ValidScrupleReview;
  className?: string;
}) {
  // A clipped comment loses the event's emoji tags; an unclipped one keeps them.
  return review.comment === event.content ? (
    <RichText event={event} className={className} options={COMMENT_OPTIONS} />
  ) : (
    <RichText
      content={review.comment}
      className={className}
      options={COMMENT_OPTIONS}
    />
  );
}

function InvalidReview({ reason }: { reason: string }) {
  return (
    <div className="truncate text-xs text-muted-foreground" title={reason}>
      Invalid Scruple review: {reason}
    </div>
  );
}

function ReviewBody({
  event,
  review,
}: {
  event: NostrEvent;
  review: ValidScrupleReview;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ReviewMark review={review} />
        <UserName pubkey={review.target} />
      </div>
      {review.comment && (
        <div className="text-sm">
          <ReviewComment event={event} review={review} />
        </div>
      )}
    </div>
  );
}

function ScrupleReviewRow({ event }: { event: NostrEvent }) {
  const review = getScrupleReview(event);
  return (
    <BaseEventContainer event={event}>
      {review.status === "invalid" ? (
        <InvalidReview reason={review.reason} />
      ) : (
        <ReviewBody event={event} review={review} />
      )}
    </BaseEventContainer>
  );
}

/** Feed row for kind 38385. */
export function ScrupleTradeReviewRenderer({ event, depth }: BaseEventProps) {
  if (!isScrupleReview(event))
    return <DefaultKindRenderer event={event} depth={depth} />;
  return <ScrupleReviewRow event={event} />;
}

function ReviewDetail({ event }: { event: NostrEvent }) {
  const review = getScrupleReview(event);
  return (
    <div className="flex flex-col gap-4 p-4">
      <ClickableEventTitle event={event} className="text-lg font-semibold">
        {review.status === "valid" && isDispute(review)
          ? "Scruple Trade Dispute"
          : "Scruple Trade Review"}
      </ClickableEventTitle>

      {review.status === "invalid" ? (
        <InvalidReview reason={review.reason} />
      ) : (
        <>
          <ReviewBody event={event} review={review} />

          <div className="flex flex-col gap-3 border-t border-border pt-3">
            <span className="text-sm font-semibold">Details</span>

            <DetailRow label="Reviewer">
              <UserName pubkey={event.pubkey} />
            </DetailRow>

            <DetailRow label="About">
              <UserName pubkey={review.target} />
            </DetailRow>

            <DetailRow label="Trade id">
              {review.tradeId !== undefined ? (
                <InertText value={review.tradeId} mono />
              ) : (
                <span className="text-sm text-muted-foreground">none</span>
              )}
            </DetailRow>

            <DetailRow label="Rating">
              <InertText value={review.rating} />
            </DetailRow>

            <DetailRow label="Type">
              <InertText value={review.reviewType} />
            </DetailRow>

            <DetailRow label="Tags">
              {review.tags.length === 0 ? (
                <span className="text-sm text-muted-foreground">none</span>
              ) : (
                <div className="flex flex-wrap items-center gap-1">
                  {review.tags.map((tag) => (
                    <Label key={tag}>{tag}</Label>
                  ))}
                </div>
              )}
            </DetailRow>

            {review.client && (
              <DetailRow label="Client">
                <InertText value={review.client} mono />
              </DetailRow>
            )}

            <span className="text-xs text-muted-foreground">
              {REVIEW_CAVEAT}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/** Detail view for kind 38385. */
export function ScrupleTradeReviewDetailRenderer({
  event,
}: {
  event: NostrEvent;
}) {
  if (!isScrupleReview(event))
    return <DefaultKindRenderer event={event} depth={0} />;
  return <ReviewDetail event={event} />;
}
