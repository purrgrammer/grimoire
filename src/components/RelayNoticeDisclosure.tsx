import { useId, useState, type ReactNode } from "react";
import { ChevronRight, ShieldAlert, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A one-line notice about relays that did not fully answer, collapsed by
 * default: the summary says what happened, and the per-relay detail (with its
 * Authenticate buttons) opens on demand. Open state is per mount and never
 * persisted — a window opened later starts collapsed again.
 *
 * The summary has to stand on its own: whoever never opens it must still be
 * able to tell an empty answer from a refused one.
 */
export function RelayNoticeDisclosure({
  summary,
  kind = "auth",
  children,
  className,
}: {
  summary: ReactNode;
  /** `auth`: every relay listed wants authentication. `issue`: anything else. */
  kind?: "auth" | "issue";
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const Icon = kind === "auth" ? ShieldAlert : TriangleAlert;

  return (
    <div
      className={cn(
        "border-b px-3 py-1 text-xs text-muted-foreground",
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        // The summary truncates in a narrow pane; the full line on hover.
        title={typeof summary === "string" ? summary : undefined}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full min-w-0 items-center gap-1.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
        <Icon aria-hidden className="size-3 shrink-0 text-yellow-500" />
        {/* Only the summary is a live region: the details inserted on
            expand were just asked for, and need not be announced again. */}
        <span role="status" className="truncate">
          {summary}
        </span>
      </button>
      {open && (
        <div id={detailsId} className="pb-1 pl-[1.125rem] pt-1">
          {children}
        </div>
      )}
    </div>
  );
}
