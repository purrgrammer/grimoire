import { Clock, ShieldCheck } from "lucide-react";
import {
  BaseEventProps,
  BaseEventContainer,
  ClickableEventTitle,
} from "./BaseEventRenderer";
import { Label } from "@/components/ui/label";
import { QuotedEvent } from "../QuotedEvent";
import { RichText } from "../RichText";
import { cn } from "@/lib/utils";
import { formatTimestamp } from "@/hooks/useLocale";
import { useGrimoire } from "@/core/state";
import {
  attestationStatusClasses,
  attestationStatusLabel,
  parseAttestation,
  type Attestation,
  type AttestationStatus,
  type AttestationTarget,
} from "@/lib/attestation-helpers";

/**
 * Attestr attestation (kind 31871): an attestor's verdict on another event.
 * See `src/lib/attestation-helpers.ts` for the spec and what is parsed.
 *
 * Everything shown comes from the event's own tags; nothing is fetched here
 * except the quoted assertion, which `QuotedEvent` resolves the way every
 * other quote does. Tag values render as text. The status word is coloured
 * only when it is one of the four the spec defines.
 */

/** The status as a dotted `Label`, coloured by theme token. */
export function AttestationStatusBadge({
  status,
  className,
  size,
}: {
  status: AttestationStatus;
  className?: string;
  size?: "sm" | "md";
}) {
  const { text, border } = attestationStatusClasses(status);
  return (
    <Label
      size={size}
      className={cn("shrink-0 font-medium", text, border, className)}
      title={
        status.type === "other"
          ? "Status as written by the attestor (not one the spec defines)"
          : `The attestor marked this assertion "${status.type}"`
      }
    >
      {attestationStatusLabel(status)}
    </Label>
  );
}

/** The assertion the attestation is about, quoted inline. */
export function AttestationTargetQuote({
  target,
  depth,
}: {
  target: AttestationTarget;
  depth: number;
}) {
  return target.type === "event" ? (
    <QuotedEvent eventPointer={{ id: target.id }} depth={depth} />
  ) : (
    <QuotedEvent addressPointer={target.pointer} depth={depth} />
  );
}

/** "From … – To …", only for the bounds the event declares. */
export function AttestationValidityWindow({
  attestation,
  style,
}: {
  attestation: Attestation;
  style: "absolute" | "long";
}) {
  const { locale } = useGrimoire();
  const { validFrom, validTo } = attestation;
  if (validFrom === undefined && validTo === undefined) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      <Clock className="size-3 shrink-0" />
      {validFrom !== undefined && (
        <span>From {formatTimestamp(validFrom, style, locale.locale)}</span>
      )}
      {validFrom !== undefined && validTo !== undefined && (
        <span aria-hidden>–</span>
      )}
      {validTo !== undefined && (
        <span>To {formatTimestamp(validTo, style, locale.locale)}</span>
      )}
    </div>
  );
}

export function AttestationRenderer({ event }: BaseEventProps) {
  const attestation = parseAttestation(event);
  const { status, target } = attestation;
  const content = event.content.trim();

  return (
    <BaseEventContainer event={event}>
      <div className="flex flex-col gap-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Label className="w-fit shrink-0">
            <ShieldCheck className="mr-1 inline size-3 align-[-2px]" />
            Attestation
          </Label>
          {status && <AttestationStatusBadge status={status} />}
          {attestation.ambiguousTarget && (
            <Label
              className="shrink-0 border-warning/60 text-warning"
              title="Both an `e` and an `a` tag are present; the spec allows exactly one. Showing the `e` tag."
            >
              Ambiguous target
            </Label>
          )}
        </div>

        {target && <AttestationTargetQuote target={target} depth={2} />}

        <AttestationValidityWindow attestation={attestation} style="absolute" />

        {content && (
          <ClickableEventTitle
            event={event}
            className="text-sm text-foreground line-clamp-3 leading-relaxed"
          >
            <RichText
              event={event}
              className="inline"
              options={{ showMedia: false, showEventEmbeds: false }}
            />
          </ClickableEventTitle>
        )}
      </div>
    </BaseEventContainer>
  );
}
