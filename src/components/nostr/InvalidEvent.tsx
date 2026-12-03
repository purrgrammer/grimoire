import { memo, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ShieldAlert } from "lucide-react";
import { getSeenRelays } from "applesauce-core/helpers/relays";
import type { NostrEvent } from "@/types/nostr";
import { useGrimoire } from "@/core/state";
import { formatTimestamp } from "@/hooks/useLocale";
import {
  describeInvalidReason,
  type EventInvalidReason,
} from "@/lib/event-validity";
import { RelayLink } from "./RelayLink";
import { CodeCopyButton } from "@/components/CodeCopyButton";
import { SyntaxHighlight } from "@/components/SyntaxHighlight";
import { useCopy } from "@/hooks/useCopy";

/** `created_at` is the relay's claim too — it may be anything numeric. */
const MAX_TIMESTAMP = 8_640_000_000_000; // Date's own limit, in seconds

function safeTime(createdAt: unknown, locale: string): string | null {
  if (
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt) ||
    Math.abs(createdAt) > MAX_TIMESTAMP
  ) {
    return null;
  }
  try {
    return formatTimestamp(createdAt, "relative", locale);
  } catch {
    return null;
  }
}

/** The relay that served this copy, if applesauce recorded one. */
function servingRelay(event: NostrEvent): string | undefined {
  const seen = getSeenRelays(event);
  return seen ? Array.from(seen)[0] : undefined;
}

interface InvalidEventRowProps {
  event: NostrEvent;
  reason: EventInvalidReason;
}

/**
 * An event that failed validation, shown as what it is: bytes a relay sent,
 * not something its claimed author said.
 *
 * Deliberately inert. No `UserName` (the pubkey is the forged part), no
 * `RichText` and no kind renderer (the content is unauthenticated), and no
 * click-through to an event window (the id resolves to a different event, or
 * to none). The only thing to do with it is read the raw JSON.
 */
export function InvalidEventRow({ event, reason }: InvalidEventRowProps) {
  const { locale } = useGrimoire();
  const [open, setOpen] = useState(false);
  const { copy, copied } = useCopy();

  const relay = servingRelay(event);
  const time = safeTime(event.created_at, locale.locale);
  const json = useMemo(
    () => (open ? JSON.stringify(event, null, 2) : ""),
    [open, event],
  );
  const id = typeof event.id === "string" ? event.id : "";

  return (
    <div
      className="border-b border-border/50 last:border-0 bg-destructive/5"
      data-invalid-event={reason}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-1.5 px-2 py-1 text-sm text-left hover:bg-destructive/10 transition-colors"
      >
        <ShieldAlert className="size-3.5 shrink-0 text-destructive" />
        <span className="shrink-0 font-semibold text-destructive">
          Invalid event
        </span>
        {/* May shrink: on a phone-width row the label, relay and time
            together are wider than the line, and the time must stay visible. */}
        <span className="min-w-0 truncate text-destructive">
          {describeInvalidReason(reason)}
        </span>
        <span className="flex-1 basis-0 min-w-0 truncate font-mono text-xs text-muted-foreground">
          kind {String(event.kind)}
          {id && ` · ${id.slice(0, 12)}`}
        </span>
        {relay && (
          // The row is a button; the link inside must not also toggle it.
          <span
            className="shrink min-w-0 max-w-[35%] truncate"
            onClick={(e) => e.stopPropagation()}
          >
            <RelayLink
              url={relay}
              showInboxOutbox={false}
              urlClassname="text-xs"
            />
          </span>
        )}
        {time && (
          <span className="text-xs text-muted-foreground shrink-0">{time}</span>
        )}
        {open ? (
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
        )}
      </button>

      {open && (
        <div className="relative px-2 pb-2">
          <div className="max-h-80 overflow-auto border border-border bg-muted/30 p-2 pr-10 text-xs">
            <SyntaxHighlight code={json} language="json" />
          </div>
          <CodeCopyButton
            onCopy={() => copy(json)}
            copied={copied}
            label="Copy raw JSON"
          />
        </div>
      )}
    </div>
  );
}

export const MemoizedInvalidEventRow = memo(
  InvalidEventRow,
  (prev, next) => prev.event === next.event && prev.reason === next.reason,
);

/**
 * One-line warning placed above an invalid event that is being rendered
 * anyway, because validation is switched off. Turning the check off changes
 * what is shown; it does not make the event any more trustworthy, so the row
 * still says so.
 */
export function InvalidEventNotice({ reason }: { reason: EventInvalidReason }) {
  return (
    <div
      className="flex items-center gap-1.5 px-2 py-0.5 text-xs bg-destructive/10 text-destructive"
      data-invalid-event={reason}
    >
      <ShieldAlert className="size-3 shrink-0" />
      <span className="truncate">
        Failed validation ({describeInvalidReason(reason)}) — not verified as
        written by this author
      </span>
    </div>
  );
}
