import { Check, CircleHelp } from "lucide-react";
import type { NostrEvent } from "@/types/nostr";
import {
  BaseEventContainer,
  ClickableEventTitle,
  type BaseEventProps,
} from "./BaseEventRenderer";
import { DefaultKindRenderer } from "./DefaultKindRenderer";
import { UserName } from "../UserName";
import { DetailRow, InertText, ScrupleRate } from "./scruple-ui";
import {
  getScrupleReceipt,
  isScrupleReceipt,
  type ValidScrupleReceipt,
} from "@/lib/scruple-trade";

/**
 * Kind 38384 in Scruple Talk's schema: a trade receipt (see
 * `src/lib/scruple-trade.ts`). Mostro's user ratings share the kind; those,
 * and anything else that is not a Scruple receipt, go to the unknown-kind
 * fallback exactly as before.
 *
 * The feed row is zap-like: outcome, counterparty, rate. The event header
 * already shows the reporter. Ids, client and caveats live in the detail
 * view. Every string from the event is inert text; nothing is fetched.
 */

const RECEIPT_CAVEATS = [
  "Reported by one party. The other party may not have published a matching receipt, and grimoire does not check either side or contact anyone.",
  "Receipts carry no amounts, only the rate.",
];

/** [check] Trade completed, or the unknown outcome as inert text. */
export function ReceiptOutcome({ receipt }: { receipt: ValidScrupleReceipt }) {
  if (receipt.outcomeKnown) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 font-medium">
        <Check className="size-4 text-success" />
        <span>Trade completed</span>
      </span>
    );
  }
  return (
    <span
      className="inline-flex max-w-32 shrink-0 items-center gap-1"
      title="unknown outcome"
    >
      <CircleHelp className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate text-muted-foreground">{receipt.outcome}</span>
    </span>
  );
}

function InvalidReceipt({ reason }: { reason: string }) {
  return (
    <div className="truncate text-xs text-muted-foreground" title={reason}>
      Invalid Scruple receipt: {reason}
    </div>
  );
}

function ReceiptLine({ receipt }: { receipt: ValidScrupleReceipt }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <ReceiptOutcome receipt={receipt} />
      <UserName pubkey={receipt.counterparty} />
      <ScrupleRate rate={receipt.rate} />
    </div>
  );
}

function ScrupleReceiptRow({ event }: { event: NostrEvent }) {
  const receipt = getScrupleReceipt(event);
  return (
    <BaseEventContainer event={event}>
      {receipt.status === "invalid" ? (
        <InvalidReceipt reason={receipt.reason} />
      ) : (
        <ReceiptLine receipt={receipt} />
      )}
    </BaseEventContainer>
  );
}

/** Feed row for kind 38384. */
export function ScrupleTradeReceiptRenderer({ event, depth }: BaseEventProps) {
  if (!isScrupleReceipt(event))
    return <DefaultKindRenderer event={event} depth={depth} />;
  return <ScrupleReceiptRow event={event} />;
}

function ReceiptDetail({ event }: { event: NostrEvent }) {
  const receipt = getScrupleReceipt(event);
  return (
    <div className="flex flex-col gap-4 p-4">
      <ClickableEventTitle event={event} className="text-lg font-semibold">
        Scruple Trade Receipt
      </ClickableEventTitle>

      {receipt.status === "invalid" ? (
        <InvalidReceipt reason={receipt.reason} />
      ) : (
        <>
          <ReceiptLine receipt={receipt} />

          <div className="flex flex-col gap-3 border-t border-border pt-3">
            <span className="text-sm font-semibold">Details</span>

            <DetailRow label="Reported by">
              <UserName pubkey={event.pubkey} />
            </DetailRow>

            <DetailRow label="Counterparty">
              <UserName pubkey={receipt.counterparty} />
            </DetailRow>

            <DetailRow label="Trade id">
              {receipt.tradeId !== undefined ? (
                <InertText value={receipt.tradeId} mono />
              ) : (
                <span className="text-sm text-muted-foreground">none</span>
              )}
            </DetailRow>

            <DetailRow label="Order id">
              <InertText value={receipt.orderId} mono />
            </DetailRow>

            <DetailRow label="Rate">
              <ScrupleRate rate={receipt.rate} />
            </DetailRow>

            <DetailRow label="Outcome">
              <InertText value={receipt.outcome} />
            </DetailRow>

            {receipt.client && (
              <DetailRow label="Client">
                <InertText value={receipt.client} mono />
              </DetailRow>
            )}

            {RECEIPT_CAVEATS.map((caveat) => (
              <span key={caveat} className="text-xs text-muted-foreground">
                {caveat}
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Detail view for kind 38384. */
export function ScrupleTradeReceiptDetailRenderer({
  event,
}: {
  event: NostrEvent;
}) {
  // Without this renderer the detail view fell back to the feed renderer at
  // depth 0; a foreign event keeps that.
  if (!isScrupleReceipt(event))
    return <DefaultKindRenderer event={event} depth={0} />;
  return <ReceiptDetail event={event} />;
}
