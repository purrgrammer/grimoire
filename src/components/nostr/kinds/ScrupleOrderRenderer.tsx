import { useState, type ReactNode } from "react";
import {
  Ban,
  Check,
  CircleHelp,
  ClockAlert,
  Pause,
  Tickets,
} from "lucide-react";
import type { NostrEvent } from "@/types/nostr";
import { BaseEventContainer, ClickableEventTitle } from "./BaseEventRenderer";
import { RichText } from "../RichText";
import { UserName } from "../UserName";
import { PaymentTargetSymbol } from "../PaymentTarget";
import { Label } from "@/components/ui/label";
import { useGrimoire } from "@/core/state";
import { formatTimestamp } from "@/hooks/useLocale";
import { formatGrains } from "@/lib/scruple-tip";
import {
  RAIL_LABELS,
  getScrupleOrder,
  isOrderExpired,
  type ScrupleRail,
  type ValidScrupleOrder,
} from "@/lib/scruple-order";

/**
 * Kind 38383 in Scruple Talk's schema (see `src/lib/scruple-order.ts`).
 *
 * `P2pOrderRenderer`, `P2pOrderDetailRenderer` and `P2pOrderCompactPreview`
 * hand an event here when `isScrupleOrder` says so. The feed row is zap-like
 * (side, range, rate, status, notes); rails, order id, client, expiry and
 * the caveats live in the detail view. Every string from the event is inert
 * text: no links, no fetches. Notes go through RichText with media and
 * embeds off, like every other kind's content.
 */

const LISTING_ONLY =
  "This is a listing as published. Grimoire does not contact the maker or any federation and cannot take the order.";

const NOTES_OPTIONS = { showMedia: false, showEventEmbeds: false } as const;

function numberFormat(locale: string | undefined): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(locale);
  } catch {
    return new Intl.NumberFormat();
  }
}

function useOrderFormat() {
  const { locale } = useGrimoire();
  const tag = locale?.locale;
  const fmt = numberFormat(tag);
  return {
    locale: tag,
    grains: (g: bigint) => formatGrains(g, tag),
    sats: (s: bigint) => `${fmt.format(s)} sats`,
    rate: (r: bigint) => `${fmt.format(r)} sats/XSL`,
    int: (n: bigint) => fmt.format(n),
  };
}

function rangeText(
  order: ValidScrupleOrder,
  grains: (g: bigint) => string,
): string {
  return order.minGrains === order.maxGrains
    ? grains(order.minGrains)
    : `${grains(order.minGrains)} – ${grains(order.maxGrains)}`;
}

const STATUS_ICONS: Record<string, typeof Tickets> = {
  open: Tickets,
  paused: Pause,
  filled: Check,
  cancelled: Ban,
};

/** Icon plus muted text, the style `P2pOrderRenderer` uses for status. */
export function ScrupleOrderStatus({ order }: { order: ValidScrupleOrder }) {
  const Icon =
    (order.orderStatusKnown && STATUS_ICONS[order.orderStatus]) || CircleHelp;
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Icon className="size-3" />
      <span className="text-xs text-muted-foreground">{order.orderStatus}</span>
    </span>
  );
}

function SideLabel({ order }: { order: ValidScrupleOrder }) {
  return (
    <span className="shrink-0 font-semibold text-foreground">
      {order.side === "buy" ? "BUY" : "SELL"}
    </span>
  );
}

/** THE ONLY PLACE A SCRUPLE ORDER RANGE IS DRAWN, styled like the zap amount. */
function OrderRange({
  order,
  compact = false,
}: {
  order: ValidScrupleOrder;
  compact?: boolean;
}) {
  const f = useOrderFormat();
  return (
    <span
      className={
        compact
          ? "inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
          : "inline-flex shrink-0 items-center gap-2 whitespace-nowrap"
      }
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
        {rangeText(order, f.grains)}
      </span>
    </span>
  );
}

function OrderRate({ order }: { order: ValidScrupleOrder }) {
  const f = useOrderFormat();
  return (
    <span className="shrink-0 whitespace-nowrap text-sm text-muted-foreground tabular-nums">
      @ {f.rate(order.satsPerXsl)}
    </span>
  );
}

function InvalidOrder({ reason }: { reason: string }) {
  return (
    <div className="truncate text-xs text-muted-foreground" title={reason}>
      Invalid Scruple order: {reason}
    </div>
  );
}

function OrderBody({
  order,
  event,
}: {
  order: ValidScrupleOrder;
  event: NostrEvent;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <SideLabel order={order} />
        <OrderRange order={order} />
        <OrderRate order={order} />
        <ScrupleOrderStatus order={order} />
      </div>
      {order.notes && (
        <div className="text-sm">
          <RichText event={event} options={NOTES_OPTIONS} />
        </div>
      )}
    </div>
  );
}

/** Feed row body, inside the shared event container. */
export function ScrupleOrderRenderer({ event }: { event: NostrEvent }) {
  const order = getScrupleOrder(event);
  return (
    <BaseEventContainer event={event}>
      {order.status === "invalid" ? (
        <InvalidOrder reason={order.reason} />
      ) : (
        <OrderBody order={order} event={event} />
      )}
    </BaseEventContainer>
  );
}

/** One line: [side] [range] [@ rate] [status] [notes]. */
export function ScrupleOrderCompactPreview({ event }: { event: NostrEvent }) {
  const order = getScrupleOrder(event);
  if (order.status === "invalid") {
    return (
      <span
        className="block truncate text-xs text-muted-foreground"
        title={order.reason}
      >
        Invalid Scruple order: {order.reason}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-sm truncate">
      <SideLabel order={order} />
      <OrderRange order={order} compact />
      <OrderRate order={order} />
      <ScrupleOrderStatus order={order} />
      {order.notes && (
        <span className="truncate line-clamp-1 text-muted-foreground">
          <RichText
            event={event}
            className="inline text-sm leading-none whitespace-normal"
            options={NOTES_OPTIONS}
          />
        </span>
      )}
    </span>
  );
}

/** Untrusted text: inert, selectable, never a link. */
function InertText({ value, mono = false }: { value: string; mono?: boolean }) {
  return (
    <span
      className={`select-text break-all ${mono ? "font-mono text-xs" : "text-sm"}`}
    >
      {value}
    </span>
  );
}

function RailList({ rails }: { rails: ScrupleRail[] }) {
  if (rails.length === 0)
    return <span className="text-sm text-muted-foreground">none listed</span>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {rails.map((rail) =>
        rail.known ? (
          <Label key={rail.value}>{RAIL_LABELS[rail.value]}</Label>
        ) : (
          <span key={rail.value} title="unknown rail">
            <InertText value={rail.value} mono />
          </span>
        ),
      )}
    </div>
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

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
  ["second", 1],
];

/** "in 3 days" or "2 hours ago", in the user's locale. */
function relativeTime(target: number, now: number, locale?: string): string {
  const diff = target - now;
  const [unit, size] =
    RELATIVE_UNITS.find(([, s]) => Math.abs(diff) >= s) ?? RELATIVE_UNITS[6];
  let rtf: Intl.RelativeTimeFormat;
  try {
    rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  } catch {
    rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  }
  return rtf.format(Math.round(diff / size), unit);
}

function Expiry({ order }: { order: ValidScrupleOrder }) {
  const f = useOrderFormat();
  // Read once when the view opens; a lazy initializer keeps render pure.
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  if (order.expiresAt === undefined)
    return <span className="text-sm text-muted-foreground">none set</span>;
  const expired = isOrderExpired(order, now);
  return (
    <div className="flex flex-col items-start gap-1">
      <span className="text-sm tabular-nums">
        {formatTimestamp(order.expiresAt, "absolute", f.locale)} (
        {relativeTime(order.expiresAt, now, f.locale)})
      </span>
      {expired && (
        <>
          <span className="inline-flex items-center gap-1">
            <ClockAlert className="size-3" />
            <span className="text-xs text-muted-foreground">expired</span>
          </span>
          <span className="text-xs text-muted-foreground">
            Expired by this device's clock. The status above is what the maker
            published.
          </span>
        </>
      )}
    </div>
  );
}

export function ScrupleOrderDetailRenderer({ event }: { event: NostrEvent }) {
  const order = getScrupleOrder(event);
  const f = useOrderFormat();

  if (order.status === "invalid") {
    return (
      <div className="flex flex-col gap-3 p-4">
        <ClickableEventTitle event={event} className="text-lg font-semibold">
          Scruple Order
        </ClickableEventTitle>
        <InvalidOrder reason={order.reason} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <ClickableEventTitle event={event} className="text-lg font-semibold">
        Scruple Order
      </ClickableEventTitle>

      <OrderBody order={order} event={event} />

      <div className="flex flex-col gap-3 border-t border-border pt-3">
        <span className="text-sm font-semibold">Details</span>

        <DetailRow label="Maker">
          <UserName pubkey={event.pubkey} />
        </DetailRow>

        <DetailRow label="Order id">
          {order.orderId !== undefined ? (
            <InertText value={order.orderId} mono />
          ) : (
            <span className="text-sm text-muted-foreground">none</span>
          )}
        </DetailRow>

        <DetailRow label="Side">
          <span className="text-sm">
            {order.side === "buy"
              ? "BUY: the maker buys XSL and pays BTC"
              : "SELL: the maker sells XSL for BTC"}
          </span>
        </DetailRow>

        <DetailRow label="Status">
          <ScrupleOrderStatus order={order} />
        </DetailRow>

        <DetailRow label="Amount">
          <span className="text-sm tabular-nums">
            {f.grains(order.minGrains)} ({f.int(order.minGrains)} grains) to{" "}
            {f.grains(order.maxGrains)} ({f.int(order.maxGrains)} grains)
          </span>
        </DetailRow>

        <DetailRow label="Rate">
          <span className="text-sm tabular-nums">
            {f.rate(order.satsPerXsl)}
          </span>
        </DetailRow>

        <DetailRow label="Total">
          <span className="text-sm tabular-nums">
            {f.sats(order.minSats)} to {f.sats(order.maxSats)}
          </span>
        </DetailRow>

        <DetailRow label="BTC rails">
          <RailList rails={order.btcRails} />
        </DetailRow>

        <DetailRow label="Scruple rails">
          <RailList rails={order.xslRails} />
        </DetailRow>

        <DetailRow label="Expires">
          <Expiry order={order} />
        </DetailRow>

        {order.client && (
          <DetailRow label="Client">
            <InertText value={order.client} mono />
          </DetailRow>
        )}

        <span className="text-xs text-muted-foreground">{LISTING_ONLY}</span>
      </div>
    </div>
  );
}
