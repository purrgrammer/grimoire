import type { NostrEvent } from "@/types/nostr";
import { BaseEventContainer, type BaseEventProps } from "./BaseEventRenderer";
import { KindRenderer } from "./index";
import { RichText } from "../RichText";
import { UserName } from "../UserName";
import { PaymentTargetSymbol } from "../PaymentTarget";
import { Label } from "@/components/ui/label";
import { EventCardSkeleton } from "@/components/ui/skeleton";
import { useGrimoire } from "@/core/state";
import { useScrupleTip, useTippedEvent } from "@/hooks/useScrupleTip";
import {
  formatGrains,
  shortFederationId,
  type ScrupleTip,
} from "@/lib/scruple-tip";

/**
 * Kind 9322 — Scruple Tips (draft NIP, nostr-protocol/nips#2579).
 *
 * The sender signs it (often with a throwaway key), so `event.pubkey` is the
 * tipper and there is no `authorOverride`. The amount comes from the decoded
 * eCash notes, never the `amount` tag, and only after the offline checks in
 * `lib/scruple-tip.ts`.
 *
 * Those checks never contact the federation, so they cannot see a fabricated
 * or already-spent token. Every state that shows a number therefore also
 * says "not verified with the mint", and nothing here says paid, received or
 * confirmed. The token's gateway URL and memo are untrusted and not shown;
 * the `u` tag's gateway appears as a bare hostname, never a link.
 */

const NOT_VERIFIED_TITLE =
  "Checked offline only: this view never contacts the federation, so it cannot tell whether the tip was really issued or has already been spent.";
const RECIPIENT_UNCHECKED_TITLE =
  "The recipient's Scruple tip configuration (kind 10022) is not loaded, so the key the tip is locked to and its federation could not be matched against it.";
const REFUNDABLE_TITLE =
  "Locked with a refund time: the sender can take it back if the recipient has not claimed it by then.";
const UNATTRIBUTED_TITLE =
  "No salt tag: the token is not bound to this sender or post, so anyone could have reposted it.";

/**
 * THE ONLY PLACE A SCRUPLE TIP AMOUNT IS DRAWN — both surfaces render it, so
 * no row can invent its own handling. `invalid` draws nothing.
 */
export function ScrupleTipAmount({
  tip,
  compact = false,
}: {
  tip: ScrupleTip;
  compact?: boolean;
}) {
  const { locale } = useGrimoire();
  if (tip.status === "invalid") return null;

  const amount = formatGrains(tip.totalGrains, locale.locale);
  const partlyRefundable =
    tip.status === "refundable" && tip.refundableGrains < tip.totalGrains;

  return (
    <span
      className={
        compact
          ? "inline-flex items-center gap-1.5 shrink-0"
          : // Wraps at 390px rather than pushing the caveats off-screen.
            "inline-flex flex-wrap items-center gap-1.5 min-w-0"
      }
    >
      <PaymentTargetSymbol
        type="scruple"
        className={compact ? "text-zap" : "size-5 text-lg text-zap"}
      />
      <span
        className={
          compact
            ? "text-sm text-zap tabular-nums"
            : "text-lg font-light text-zap tabular-nums"
        }
        title={`${amount}, decoded from the tip's eCash notes`}
      >
        {amount}
      </span>
      {tip.status === "refundable" && (
        <Label title={REFUNDABLE_TITLE}>
          {partlyRefundable
            ? `${formatGrains(tip.refundableGrains, locale.locale)} pending, refundable by sender`
            : compact
              ? "pending"
              : "pending, refundable by sender"}
        </Label>
      )}
      <Label title={NOT_VERIFIED_TITLE}>
        {compact ? "not verified" : "not verified with the mint"}
      </Label>
      {!compact && !tip.recipientChecked && (
        <Label title={RECIPIENT_UNCHECKED_TITLE}>recipient unchecked</Label>
      )}
    </span>
  );
}

/** The tipped event, embedded the way a zap receipt embeds the zapped one. */
function TippedTarget({ tip, event }: { tip: ScrupleTip; event: NostrEvent }) {
  const { pointed, target } = useTippedEvent(tip, event);
  if (!pointed) return null;
  if (!target) {
    return (
      <div className="border border-muted p-2">
        <EventCardSkeleton variant="compact" showActions={false} />
      </div>
    );
  }
  return (
    <div className="border border-muted">
      <KindRenderer event={target} />
    </div>
  );
}

export function ScrupleTipRenderer({ event }: BaseEventProps) {
  const tip = useScrupleTip(event);

  if (tip.status === "invalid") {
    return (
      <BaseEventContainer event={event}>
        <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          <span className="italic">Scruple tip could not be validated</span>
          <span>{tip.reason}</span>
        </div>
      </BaseEventContainer>
    );
  }

  return (
    <BaseEventContainer event={event}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ScrupleTipAmount tip={tip} />
          <UserName pubkey={tip.recipient} />
          {!tip.attributed && (
            <Label title={UNATTRIBUTED_TITLE}>unattributed</Label>
          )}
        </div>

        {event.content && (
          <div className="text-sm">
            <RichText event={event} />
          </div>
        )}

        <div className="text-xs text-muted-foreground break-all">
          federation{" "}
          <span className="font-mono">{shortFederationId(tip.fedId)}</span>
          {tip.gatewayHost && <> · {tip.gatewayHost}</>}
        </div>

        <TippedTarget tip={tip} event={event} />
      </div>
    </BaseEventContainer>
  );
}
