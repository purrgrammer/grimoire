import type { NostrEvent } from "@/types/nostr";
import { BaseEventContainer, type BaseEventProps } from "./BaseEventRenderer";
import { KindRenderer } from "./index";
import { RichText } from "../RichText";
import { UserName } from "../UserName";
import { PaymentTargetSymbol } from "../PaymentTarget";
import { Label } from "@/components/ui/label";
import { EventCardSkeleton } from "@/components/ui/skeleton";
import { useGrimoire } from "@/core/state";
import { useTippedEvent } from "@/hooks/useScrupleTip";
import {
  formatGrains,
  getScrupleTip,
  shortFederationId,
  type ScrupleTip,
  type ValidScrupleTip,
} from "@/lib/scruple-tip";

/**
 * Kind 9322 — Scruple Tips (draft NIP, nostr-protocol/nips#2579).
 *
 * The sender signs it (often with a throwaway key), so `event.pubkey` is the
 * tipper and there is no `authorOverride`. The amount comes from the decoded
 * eCash notes (`getScrupleTip`), never the `amount` tag. It needs no
 * recipient config and no relay request: a well-formed token is enough.
 *
 * Nothing contacts the federation, so a fabricated or already-spent token
 * looks the same as a real one. Every amount drawn therefore also says
 * "not verified with the mint", and nothing here says paid, received or
 * confirmed. The token's gateway URL and memo, and the `u` tag's gateway
 * hint, are untrusted and not shown: only the shortened federation id is.
 */

const NOT_VERIFIED_TITLE =
  "Checked offline only: this view never contacts the federation, so it cannot tell whether the tip was really issued or has already been spent.";
/** Embedded tipped events stop here, the same limit quotes use. */
export const MAX_TIP_EMBED_DEPTH = 2;

/**
 * THE ONLY PLACE A SCRUPLE TIP AMOUNT IS DRAWN — both surfaces render it, so
 * no row can invent its own handling.
 *
 * Returns sibling items, not one box: the parent row is `flex-wrap`, so at
 * 390px the caveats wrap to the next line instead of being clipped.
 */
export function ScrupleTipAmount({
  tip,
  compact = false,
}: {
  tip: ValidScrupleTip;
  compact?: boolean;
}) {
  const { locale } = useGrimoire();
  const amount = formatGrains(tip.totalGrains, locale.locale);

  return (
    <>
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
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
      </span>
      <Label className="shrink-0 whitespace-nowrap" title={NOT_VERIFIED_TITLE}>
        {compact ? "not verified" : "not verified with the mint"}
      </Label>
    </>
  );
}

/** The tipped event, embedded the way a zap receipt embeds the zapped one. */
function TippedTarget({
  tip,
  event,
  depth,
}: {
  tip: ScrupleTip;
  event: NostrEvent;
  depth: number;
}) {
  const { pointed, target } = useTippedEvent(tip, event);
  if (!pointed) return null;
  if (depth >= MAX_TIP_EMBED_DEPTH) {
    // A chain of tips each tipping the previous one would otherwise nest
    // without bound.
    return (
      <div className="text-xs text-muted-foreground italic">
        tipped event not shown: nested too deep
      </div>
    );
  }
  if (!target) {
    return (
      <div className="border border-muted p-2">
        <EventCardSkeleton variant="compact" showActions={false} />
      </div>
    );
  }
  return (
    <div className="border border-muted">
      <KindRenderer event={target} depth={depth + 1} />
    </div>
  );
}

export function ScrupleTipRenderer({ event, depth = 0 }: BaseEventProps) {
  const tip = getScrupleTip(event);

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
          {tip.recipient && <UserName pubkey={tip.recipient} />}
        </div>

        {event.content && (
          <div className="text-sm">
            <RichText event={event} />
          </div>
        )}

        <div className="text-xs text-muted-foreground break-all">
          federation{" "}
          <span className="font-mono">{shortFederationId(tip.fedId)}</span>
        </div>

        <TippedTarget tip={tip} event={event} depth={depth} />
      </div>
    </BaseEventContainer>
  );
}
