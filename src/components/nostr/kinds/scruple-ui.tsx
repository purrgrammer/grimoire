import type { ReactNode } from "react";
import { useGrimoire } from "@/core/state";
import { safeNumberFormat } from "@/lib/scruple-tip";
import { ExternalLink } from "@/components/ExternalLink";
import { safeHttpUrl } from "@/lib/safe-url";

/**
 * Small pieces shared by the Scruple renderers (tips, tip configs, orders,
 * trade receipts, reviews). Every string from an event goes through {@link InertText}.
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

/** Longest gateway URL drawn. Display only: an href is never clipped. */
const MAX_SHOWN_URL = 256;

function clipShown(value: string): string {
  return value.length > MAX_SHOWN_URL
    ? `${value.slice(0, MAX_SHOWN_URL)}…`
    : value;
}

/**
 * A federation gateway URL: a link when `safeHttpUrl` cleans it to absolute
 * http(s), otherwise inert text with no anchor at all (a `.onion` or any
 * other scheme lands here). Never fetched or previewed.
 */
export function GatewayUrl({ value }: { value: string }) {
  const href = safeHttpUrl(value);
  if (!href) return <InertText value={clipShown(value)} mono />;
  return (
    <ExternalLink
      href={href}
      variant="default"
      className="max-w-full font-mono break-all"
    >
      {clipShown(href)}
    </ExternalLink>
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

/**
 * "@ 9,999 sats/XSL" in the user's locale, muted, never wraps. `shrink`
 * lets it truncate instead, for a one-line row where the name matters more.
 */
export function ScrupleRate({
  rate,
  shrink = false,
}: {
  rate: bigint;
  shrink?: boolean;
}) {
  const { locale } = useGrimoire();
  const fmt = safeNumberFormat(locale?.locale);
  return (
    <span
      className={`${shrink ? "min-w-0 truncate" : "shrink-0"} whitespace-nowrap text-sm text-muted-foreground tabular-nums`}
    >
      @ {fmt.format(rate)} sats/XSL
    </span>
  );
}
