import type { NostrEvent } from "@/types/nostr";
import { cn } from "@/lib/utils";
import {
  attestationStatusClasses,
  attestationStatusLabel,
  parseAttestation,
} from "@/lib/attestation-helpers";

/**
 * One-line preview for an Attestr attestation (kind 31871):
 *
 *   [status]  [notes, or what kind of thing is attested]
 *
 * Always a single line. The status keeps its width up to a quarter of the
 * row and carries the same theme token it has in the feed; the rest
 * truncates freely. Nothing is fetched and tag values render as text — the
 * notes are shown as plain text here, not through RichText, so a row stays
 * one line whatever the content holds; URLs and `nostr:` references are
 * dropped from it, as the default preview drops them.
 */
export function AttestationCompactPreview({ event }: { event: NostrEvent }) {
  const { status, target } = parseAttestation(event);
  // Plain text, as `getContentPreview` does: a mention or a link would not
  // read as one on a single truncated line, so both are dropped here.
  const notes = event.content
    .replace(/https?:\/\/\S+/g, "")
    .replace(/nostr:[a-z0-9]+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const subject =
    target?.type === "event"
      ? "Attests an event"
      : target?.type === "address"
        ? `Attests ${target.pointer.kind}:${target.pointer.identifier}`
        : "Attestation";

  return (
    <span className="flex w-full min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-sm">
      {status && (
        <span
          className={cn(
            "max-w-[25%] shrink-0 truncate",
            attestationStatusClasses(status).text,
          )}
          title={attestationStatusLabel(status)}
        >
          {attestationStatusLabel(status)}
        </span>
      )}
      <span
        className={cn(
          "min-w-0 truncate",
          notes ? "text-foreground" : "text-muted-foreground",
        )}
        title={notes || subject}
      >
        {notes || subject}
      </span>
    </span>
  );
}
