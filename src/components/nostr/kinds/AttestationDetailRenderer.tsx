import { FileText, ShieldCheck } from "lucide-react";
import type { NostrEvent } from "@/types/nostr";
import { UserName } from "../UserName";
import { QuotedEvent } from "../QuotedEvent";
import { RichText } from "../RichText";
import { formatTimestamp } from "@/hooks/useLocale";
import { useGrimoire } from "@/core/state";
import { parseAttestation } from "@/lib/attestation-helpers";
import {
  AttestationStatusBadge,
  AttestationTargetQuote,
} from "./AttestationRenderer";

function DetailRow({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 border-b border-border/30 py-2 last:border-0">
      <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
      <div className="min-w-0 text-sm">{value}</div>
    </div>
  );
}

/**
 * Detail view for an Attestr attestation (kind 31871): every tag the spec
 * defines, the quoted assertion, and the attestor's notes. See
 * `AttestationRenderer.tsx` for what is and is not claimed.
 */
export function AttestationDetailRenderer({ event }: { event: NostrEvent }) {
  const { locale } = useGrimoire();
  const attestation = parseAttestation(event);
  const {
    identifier,
    status,
    target,
    ambiguousTarget,
    validFrom,
    validTo,
    expiration,
    request,
    requestRaw,
  } = attestation;
  const content = event.content.trim();
  const when = (ts: number) => formatTimestamp(ts, "long", locale.locale);

  return (
    <article className="mx-auto flex w-full max-w-2xl min-w-0 flex-col gap-5 p-4 sm:p-6">
      <header className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-5 text-muted-foreground" />
          <h1 className="text-lg font-semibold">Attestation</h1>
        </div>
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
          <span className="text-muted-foreground">Attestor:</span>
          <UserName pubkey={event.pubkey} className="font-medium" />
        </div>
        {status && (
          <AttestationStatusBadge status={status} className="w-fit" size="md" />
        )}
      </header>

      {(target || ambiguousTarget) && (
        <section className="flex flex-col gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Assertion
          </span>
          {ambiguousTarget && (
            <p className="text-xs text-warning">
              Both an <code>e</code> and an <code>a</code> tag are present; the
              spec allows exactly one. Showing the <code>e</code> tag.
            </p>
          )}
          {target && <AttestationTargetQuote target={target} depth={1} />}
        </section>
      )}

      {!target && !ambiguousTarget && (
        <p className="text-sm italic text-muted-foreground">
          No assertion referenced
          {status?.type === "revoked"
            ? " — a revocation may omit it."
            : "; the spec requires an `e` or `a` tag."}
        </p>
      )}

      <section className="flex flex-col">
        {identifier && (
          <DetailRow
            label="Identifier"
            value={
              <span className="font-mono text-xs break-all">{identifier}</span>
            }
          />
        )}
        {validFrom !== undefined && (
          <DetailRow label="Valid from" value={when(validFrom)} />
        )}
        {validTo !== undefined && (
          <DetailRow label="Valid to" value={when(validTo)} />
        )}
        {expiration !== undefined && (
          <DetailRow label="Expires" value={when(expiration)} />
        )}
        {request && (
          <DetailRow
            label="Request"
            value={<QuotedEvent addressPointer={request} depth={2} />}
          />
        )}
        {requestRaw && (
          <DetailRow
            label="Request"
            value={
              <span className="font-mono text-xs break-all">{requestRaw}</span>
            }
          />
        )}
      </section>

      {content && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            <FileText className="size-3" />
            Notes
          </div>
          <RichText
            event={event}
            className="text-sm leading-relaxed break-words whitespace-pre-wrap"
          />
        </section>
      )}
    </article>
  );
}
