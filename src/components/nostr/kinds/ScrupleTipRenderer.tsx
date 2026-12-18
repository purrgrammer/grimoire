import type { ReactNode } from "react";
import type { NostrEvent } from "@/types/nostr";
import {
  BaseEventContainer,
  ClickableEventTitle,
  type BaseEventProps,
} from "./BaseEventRenderer";
import { KindRenderer } from "./index";
import { RichText } from "../RichText";
import { UserName } from "../UserName";
import { PaymentTargetSymbol } from "../PaymentTarget";
import { Label } from "@/components/ui/label";
import { ExternalLink } from "@/components/ExternalLink";
import { safeHttpUrl } from "@/lib/safe-url";
import { EventCardSkeleton } from "@/components/ui/skeleton";
import { useGrimoire } from "@/core/state";
import { useTippedEvent } from "@/hooks/useScrupleTip";
import {
  formatGrains,
  getScrupleTip,
  type ScrupleTip,
  type ValidScrupleTip,
} from "@/lib/scruple-tip";

/**
 * Kind 9322 — Scruple Tips (draft NIP, nostr-protocol/nips#2579).
 *
 * The feed row looks like a zap receipt's: amount, recipient, message, the
 * tipped event. The sender signs it (often with a throwaway key), so
 * `event.pubkey` is the tipper and there is no `authorOverride`. The amount
 * comes from the decoded eCash notes (`getScrupleTip`), never the `amount`
 * tag. It needs no recipient config and no relay request.
 *
 * Nothing contacts the federation, so a fabricated or already-spent token
 * looks the same as a real one. The detail view says so, next to the
 * federation id, the gateway URLs and the memo. Those are untrusted: a
 * gateway is a link only once `safeHttpUrl` cleans it to http(s), and is
 * never fetched; the memo is plain text.
 */

const NOT_VERIFIED =
  "Not verified with the mint: this view never contacts the federation, so it cannot tell whether the tip was really issued or has already been spent.";
/** Embedded tipped events stop here, the same limit quotes use. */
export const MAX_TIP_EMBED_DEPTH = 2;
/** Longest untrusted string (gateway, memo) drawn in the detail view. */
const MAX_SHOWN_TEXT = 256;

/**
 * THE ONLY PLACE A SCRUPLE TIP AMOUNT IS DRAWN, so the feed, compact and
 * detail views cannot diverge. Styled like the zap amount.
 */
export function ScrupleTipAmount({
  grains,
  compact = false,
}: {
  grains: bigint;
  compact?: boolean;
}) {
  const { locale } = useGrimoire();
  const amount = formatGrains(grains, locale.locale);

  return (
    <span
      className={
        compact
          ? "inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
          : "inline-flex shrink-0 items-center gap-2 whitespace-nowrap"
      }
      title={`${amount}, decoded from the tip's eCash notes`}
    >
      <PaymentTargetSymbol
        type="scruple"
        className={compact ? "text-sm text-zap" : "size-5 text-lg text-zap"}
      />
      <span
        className={
          compact
            ? "text-sm font-medium text-zap tabular-nums"
            : "text-lg font-light text-zap tabular-nums"
        }
      >
        {amount}
      </span>
    </span>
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

/** One short muted line, like the zap's "Invalid zap receipt". */
function InvalidTip({ reason }: { reason: string }) {
  return (
    <div className="truncate text-xs text-muted-foreground" title={reason}>
      Invalid Scruple tip: {reason}
    </div>
  );
}

/** The part the feed row and the detail view share. */
function TipBody({
  tip,
  event,
  depth,
}: {
  tip: ValidScrupleTip;
  event: NostrEvent;
  depth: number;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <ScrupleTipAmount grains={tip.totalGrains} />
        {tip.recipient && <UserName pubkey={tip.recipient} />}
      </div>

      {event.content && (
        <div className="text-sm">
          <RichText event={event} />
        </div>
      )}

      <TippedTarget tip={tip} event={event} depth={depth} />
    </div>
  );
}

export function ScrupleTipRenderer({ event, depth = 0 }: BaseEventProps) {
  const tip = getScrupleTip(event);

  return (
    <BaseEventContainer event={event}>
      {tip.status === "invalid" ? (
        <InvalidTip reason={tip.reason} />
      ) : (
        <TipBody tip={tip} event={event} depth={depth} />
      )}
    </BaseEventContainer>
  );
}

/** Display only: an href is never clipped. */
function clip(value: string): string {
  return value.length > MAX_SHOWN_TEXT
    ? `${value.slice(0, MAX_SHOWN_TEXT)}…`
    : value;
}

/** Untrusted text: inert, bounded, selectable. Never a link. */
function InertText({ value, mono = false }: { value: string; mono?: boolean }) {
  const shown = clip(value);
  return (
    <span
      className={`select-text break-all ${mono ? "font-mono text-xs" : "text-sm"}`}
    >
      {shown}
    </span>
  );
}

/**
 * A gateway URL: a link when `safeHttpUrl` cleans it to absolute http(s),
 * otherwise inert text with no anchor at all. Never fetched or previewed.
 */
function GatewayUrl({ value }: { value: string }) {
  const href = safeHttpUrl(value);
  if (!href) return <InertText value={value} mono />;
  return (
    <ExternalLink
      href={href}
      variant="default"
      className="max-w-full font-mono break-all"
    >
      {clip(href)}
    </ExternalLink>
  );
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/**
 * Detail view: the feed row, then what the token says about itself. The
 * gateway URLs and the memo are the sender's word: cleaned links, plain text.
 */
export function ScrupleTipDetailRenderer({ event }: { event: NostrEvent }) {
  const tip = getScrupleTip(event);
  const { locale } = useGrimoire();

  if (tip.status === "invalid") {
    return (
      <div className="flex flex-col gap-3 p-4">
        <ClickableEventTitle event={event} className="text-lg font-semibold">
          Scruple Tip
        </ClickableEventTitle>
        <InvalidTip reason={tip.reason} />
      </div>
    );
  }

  const gateways = [tip.gatewayUrl, tip.uGateway].filter(
    (g, i, all): g is string =>
      typeof g === "string" && g.length > 0 && all.indexOf(g) === i,
  );
  const count = tip.noteAmounts.length;

  return (
    <div className="flex flex-col gap-4 p-4">
      <ClickableEventTitle event={event} className="text-lg font-semibold">
        Scruple Tip
      </ClickableEventTitle>

      <TipBody tip={tip} event={event} depth={0} />

      <div className="flex flex-col gap-3 border-t border-border pt-3">
        <span className="text-sm font-semibold">Details</span>

        <DetailRow label="Federation">
          <InertText value={tip.fedId} mono />
          {gateways.map((gateway) => (
            <GatewayUrl key={gateway} value={gateway} />
          ))}
        </DetailRow>

        <DetailRow label="Validation">
          <div className="flex flex-col items-start gap-1">
            <span className="text-sm">Token well formed (checksum ok).</span>
            <Label title={NOT_VERIFIED}>not verified with the mint</Label>
            <span className="text-xs text-muted-foreground">
              {NOT_VERIFIED}
            </span>
          </div>
        </DetailRow>

        <DetailRow label="Notes">
          <span className="text-sm">
            {count} {count === 1 ? "note" : "notes"}
          </span>
          <ul className="flex flex-col text-sm tabular-nums">
            {tip.noteAmounts.map((amount, i) => (
              <li key={i}>{formatGrains(amount, locale.locale)}</li>
            ))}
          </ul>
        </DetailRow>

        {tip.memo && (
          <DetailRow label="Memo">
            <InertText value={tip.memo} />
          </DetailRow>
        )}
      </div>
    </div>
  );
}
