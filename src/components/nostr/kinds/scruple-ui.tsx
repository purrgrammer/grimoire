import type { ReactNode } from "react";
import { useGrimoire } from "@/core/state";
import { safeNumberFormat } from "@/lib/scruple-tip";

/**
 * Small pieces shared by the Scruple renderers (orders, trade receipts,
 * reviews). Every string from an event goes through {@link InertText}.
 */

/** Untrusted text: inert, selectable, never a link. */
export function InertText({
  value,
  mono = false,
}: {
  value: string;
  mono?: boolean;
}) {
  return (
    <span
      className={`select-text break-all ${mono ? "font-mono text-xs" : "text-sm"}`}
    >
      {value}
    </span>
  );
}

/** A labelled row in a Scruple detail view. */
export function DetailRow({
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

/** "@ 9,999 sats/XSL" in the user's locale, muted, never wraps. */
export function ScrupleRate({ rate }: { rate: bigint }) {
  const { locale } = useGrimoire();
  const fmt = safeNumberFormat(locale?.locale);
  return (
    <span className="shrink-0 whitespace-nowrap text-sm text-muted-foreground tabular-nums">
      @ {fmt.format(rate)} sats/XSL
    </span>
  );
}
