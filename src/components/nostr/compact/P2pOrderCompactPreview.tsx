import type { NostrEvent } from "@/types/nostr";
import { Ban, Check, ClockAlert, Loader, Tickets } from "lucide-react";
import { useGrimoire } from "@/core/state";
import {
  getOrderStatus,
  getOrderTitle,
  type OrderStatus,
} from "@/lib/nip69-helpers";
import { isScrupleOrder } from "@/lib/scruple-order";
import { ScrupleOrderCompactPreview } from "../kinds/ScrupleOrderRenderer";

const STATUS_ICONS: Record<OrderStatus, typeof Tickets> = {
  pending: Tickets,
  canceled: Ban,
  "in-progress": Loader,
  success: Check,
  expired: ClockAlert,
};

/**
 * Compact preview for kind 38383 (P2P Order), one line.
 *
 * A Scruple Talk order goes to {@link ScrupleOrderCompactPreview}. A NIP-69
 * order shows its headline and status: `SELL 100 USD (50,000 sats) pending`.
 */
export function P2pOrderCompactPreview({ event }: { event: NostrEvent }) {
  const { locale } = useGrimoire();
  if (isScrupleOrder(event))
    return <ScrupleOrderCompactPreview event={event} />;

  let fmt: Intl.NumberFormat;
  try {
    fmt = new Intl.NumberFormat(locale?.locale);
  } catch {
    fmt = new Intl.NumberFormat();
  }
  const title = getOrderTitle(event, (n) => fmt.format(n));
  const status = getOrderStatus(event);
  const Icon = status ? STATUS_ICONS[status] : undefined;

  return (
    <span className="flex items-center gap-1 text-sm truncate">
      <span className="truncate font-medium">{title ?? "P2P order"}</span>
      {Icon && (
        <span className="inline-flex shrink-0 items-center gap-1">
          <Icon className="size-3" />
          <span className="text-xs text-muted-foreground">{status}</span>
        </span>
      )}
    </span>
  );
}
