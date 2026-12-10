import { useState, useEffect, useMemo, useCallback, useId } from "react";
import {
  Loader2,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  User,
  Wifi,
  Filter as FilterIcon,
  Code,
  ChevronDown,
  Ban,
  ShieldAlert,
  ChevronRight,
} from "lucide-react";
import { useGrimoire } from "@/core/state";
import { useNostrEvent } from "@/hooks/useNostrEvent";
import { countFromRelay, type RelayCountResult } from "@/lib/relay-count";
import { RelayAuthRequired } from "./chat/RelayLoadNotice";
import { RelayLink } from "./nostr/RelayLink";
import { FilterSummaryBadges } from "./nostr/FilterSummaryBadges";
import { KindBadge } from "./KindBadge";
import { UserName } from "./nostr/UserName";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./ui/collapsible";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { SyntaxHighlight } from "@/components/SyntaxHighlight";
import { CodeCopyButton } from "@/components/CodeCopyButton";
import { useCopy } from "@/hooks/useCopy";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import {
  selectedItemProps,
  useKeyboardSelection,
} from "@/hooks/useKeyboardSelection";
import { KeyboardSelectionStatus } from "./KeyboardSelectionStatus";
import { toast } from "sonner";
import { useAddWindow } from "@/core/state";
import type { NostrFilter } from "@/types/nostr";
import { resolveFilterAliases, getTagValues } from "@/lib/nostr-utils";

interface CountViewerProps {
  filter: NostrFilter;
  relays: string[]; // Required - at least one relay
  needsAccount?: boolean;
}

/**
 * Hook to perform COUNT requests to multiple relays
 *
 * Each run (a filter, a relay set, a refresh) is an object identity; results
 * are stored against the run that produced them, so a late answer from a
 * superseded run can never land in the current one.
 */
function useCount(filter: NostrFilter, relays: string[]) {
  const [nonce, setNonce] = useState(0);
  const run = useMemo(
    () => ({ filter, relays, nonce }),
    [filter, relays, nonce],
  );
  const [settled, setSettled] = useState<{
    run: typeof run | null;
    results: Map<string, RelayCountResult>;
  }>({ run: null, results: new Map() });

  useEffect(() => {
    // Unsubscribing is what stops a COUNT still waiting for authentication.
    const subs = run.relays.map((url) =>
      countFromRelay(url, run.filter).subscribe((result) => {
        setSettled((prev) => {
          const next = new Map(prev.run === run ? prev.results : undefined);
          next.set(url, result);
          return { run, results: next };
        });
      }),
    );
    return () => {
      for (const sub of subs) sub.unsubscribe();
    };
  }, [run]);

  const current = settled.run === run ? settled.results : null;
  const results = useMemo(() => {
    const map = new Map<string, RelayCountResult>();
    for (const url of relays) {
      map.set(url, current?.get(url) ?? { url, status: "loading" });
    }
    return map;
  }, [relays, current]);
  const loading = (current?.size ?? 0) < new Set(relays).size;
  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  return { results, loading, refresh };
}

function RelayResultRow({ result }: { result: RelayCountResult }) {
  // Auth detail is collapsed to one word per row; the reason and the
  // Authenticate button open on demand. Not persisted.
  const [authOpen, setAuthOpen] = useState(false);
  const authDetailsId = useId();
  const statusIcon = useMemo(() => {
    switch (result.status) {
      case "loading":
        return (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        );
      case "success":
        return <CheckCircle2 className="size-4 text-green-500" />;
      case "unsupported":
        return <Ban className="size-4 text-yellow-500" />;
      case "error":
        return <AlertCircle className="size-4 text-destructive" />;
      case "auth-required":
        return <ShieldAlert className="size-4 text-yellow-500" />;
      default:
        return null;
    }
  }, [result.status]);

  return (
    <div className="py-2 px-4 hover:bg-muted/30">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {statusIcon}
          <RelayLink url={result.url} className="text-sm" />
        </div>

        <div className="flex items-center gap-2">
          {result.status === "success" && (
            <span className="font-mono text-lg font-semibold tabular-nums">
              {result.count?.toLocaleString()}
            </span>
          )}
          {result.status === "unsupported" && (
            <span className="text-sm text-yellow-600 dark:text-yellow-400">
              {result.error}
            </span>
          )}
          {result.status === "error" && (
            <Tooltip>
              <TooltipTrigger>
                <span className="text-sm text-destructive truncate max-w-48">
                  {result.error}
                </span>
              </TooltipTrigger>
              <TooltipContent>{result.error}</TooltipContent>
            </Tooltip>
          )}
          {result.status === "loading" && (
            <span className="text-sm text-muted-foreground">counting...</span>
          )}
          {result.status === "auth-required" && (
            <button
              type="button"
              aria-expanded={authOpen}
              aria-controls={authDetailsId}
              onClick={() => setAuthOpen((open) => !open)}
              className="flex items-center gap-1 text-sm text-yellow-600 dark:text-yellow-400 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {result.unanswered ? "no answer · needs auth" : "needs auth"}
              <ChevronRight
                aria-hidden
                className={`size-3 transition-transform ${authOpen ? "rotate-90" : ""}`}
              />
            </button>
          )}
        </div>
      </div>
      {result.status === "auth-required" && authOpen && (
        <div
          id={authDetailsId}
          className="pt-1 pl-6 text-xs text-muted-foreground"
        >
          <CountAuthRequired result={result} />
        </div>
      )}
    </div>
  );
}

/**
 * A relay that will not count for us until we authenticate. Authenticating
 * counts again (`countFromRelay` waits for it) and the number replaces this.
 */
function CountAuthRequired({ result }: { result: RelayCountResult }) {
  return (
    <>
      {result.unanswered && "No answer. "}
      <RelayAuthRequired url={result.url} />
    </>
  );
}

function SingleRelayResult({ result }: { result: RelayCountResult }) {
  if (result.status === "loading") {
    return (
      <div className="flex flex-col items-center justify-center py-6 gap-2">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
        <p className="text-sm text-muted-foreground">Counting events...</p>
      </div>
    );
  }

  if (result.status === "unsupported") {
    return (
      <div className="flex flex-col items-center justify-center py-6 gap-2">
        <Ban className="size-5 text-yellow-500" />
        <p className="text-sm text-yellow-600 dark:text-yellow-400">
          {result.error}
        </p>
      </div>
    );
  }

  if (result.status === "auth-required") {
    return (
      <div className="flex flex-col items-center justify-center py-6 gap-2 px-4 text-center">
        <ShieldAlert className="size-5 text-yellow-500" />
        <p className="text-sm text-muted-foreground">
          <CountAuthRequired result={result} />
        </p>
      </div>
    );
  }

  if (result.status === "error") {
    return (
      <div className="flex flex-col items-center justify-center py-6 gap-2">
        <AlertCircle className="size-5 text-destructive" />
        <p className="text-sm text-destructive">{result.error}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center py-6">
      <span className="font-mono text-3xl font-bold tabular-nums">
        {result.count?.toLocaleString()}
      </span>
    </div>
  );
}

export default function CountViewer({
  filter: rawFilter,
  relays,
  needsAccount,
}: CountViewerProps) {
  const { state } = useGrimoire();
  const accountPubkey = state.activeAccount?.pubkey;
  const { copy: handleCopy, copied } = useCopy();

  // Create pointer for contact list (kind 3) if we need to resolve $contacts
  const contactPointer = useMemo(
    () =>
      needsAccount && accountPubkey
        ? { kind: 3, pubkey: accountPubkey, identifier: "" }
        : undefined,
    [needsAccount, accountPubkey],
  );

  // Fetch contact list (kind 3) if needed for $contacts resolution
  const contactListEvent = useNostrEvent(contactPointer);

  // Extract contacts from kind 3 event
  const contacts = useMemo(
    () =>
      contactListEvent
        ? getTagValues(contactListEvent, "p").filter((pk) => pk.length === 64)
        : [],
    [contactListEvent],
  );

  // Resolve $me and $contacts aliases
  const filter = useMemo(
    () =>
      needsAccount
        ? resolveFilterAliases(rawFilter, accountPubkey, contacts)
        : rawFilter,
    [needsAccount, rawFilter, accountPubkey, contacts],
  );

  const { results, loading, refresh } = useCount(filter, relays);
  const addWindow = useAddWindow();

  // Per-window keys (issue #21): r recounts; ↑/↓ walk the relays of a
  // multi-relay count, Enter opens the selected relay, c copies its URL.
  const { copy: copyText } = useCopy();
  const selection = useKeyboardSelection({
    items: relays.length > 1 ? relays : [],
    getId: (url) => url,
    label: "Relay",
    onOpen: (url) => addWindow("relay", { url }),
  });
  useWindowKeyActions({
    ...selection.actions,
    refresh: () => {
      void refresh();
    },
    copy: () => {
      if (!selection.selectedItem) return false;
      void copyText(selection.selectedItem);
      toast.success("Relay URL copied");
    },
  });

  const isSingleRelay = relays.length === 1;
  const singleResult = isSingleRelay ? results.get(relays[0]) : null;

  // Calculate totals for header
  const successCount = Array.from(results.values()).filter(
    (r) => r.status === "success",
  ).length;

  // Extract filter parts for human-readable summary
  const authorPubkeys = filter.authors || [];
  const pTagPubkeys = filter["#p"] || [];
  const tTags = filter["#t"] || [];

  return (
    <div className="h-full flex flex-col">
      {/* Compact Header */}
      <div className="border-b border-border px-4 py-2 font-mono text-xs flex items-center justify-between gap-2">
        {/* Left: Human-readable filter summary */}
        <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
          {/* Kinds */}
          {filter.kinds && filter.kinds.length > 0 && (
            <div className="flex items-center gap-1">
              {filter.kinds.slice(0, 3).map((kind) => (
                <KindBadge
                  key={kind}
                  kind={kind}
                  iconClassname="size-3"
                  className="text-xs"
                />
              ))}
              {filter.kinds.length > 3 && (
                <span className="text-muted-foreground">
                  +{filter.kinds.length - 3}
                </span>
              )}
            </div>
          )}

          {/* Authors */}
          {authorPubkeys.length > 0 && (
            <div className="flex items-center gap-1">
              <span className="text-muted-foreground">by</span>
              {authorPubkeys.slice(0, 2).map((pubkey) => (
                <UserName key={pubkey} pubkey={pubkey} className="text-xs" />
              ))}
              {authorPubkeys.length > 2 && (
                <span className="text-muted-foreground">
                  +{authorPubkeys.length - 2}
                </span>
              )}
            </div>
          )}

          {/* Mentions */}
          {pTagPubkeys.length > 0 && (
            <div className="flex items-center gap-1">
              {pTagPubkeys.slice(0, 2).map((pubkey) => (
                <UserName
                  key={pubkey}
                  pubkey={pubkey}
                  isMention
                  className="text-xs"
                />
              ))}
              {pTagPubkeys.length > 2 && (
                <span className="text-muted-foreground">
                  +{pTagPubkeys.length - 2}
                </span>
              )}
            </div>
          )}

          {/* Hashtags */}
          {tTags.length > 0 && (
            <div className="flex items-center gap-1">
              {tTags.slice(0, 2).map((tag) => (
                <span key={tag} className="text-xs text-primary">
                  #{tag}
                </span>
              ))}
              {tTags.length > 2 && (
                <span className="text-muted-foreground">
                  +{tTags.length - 2}
                </span>
              )}
            </div>
          )}

          {/* Search */}
          {filter.search && (
            <code className="text-xs bg-muted px-1 py-0.5 rounded truncate max-w-32">
              "{filter.search}"
            </code>
          )}

          {/* Fallback if no filter criteria */}
          {!filter.kinds?.length &&
            !authorPubkeys.length &&
            !pTagPubkeys.length &&
            !tTags.length &&
            !filter.search && (
              <span className="text-muted-foreground">all events</span>
            )}
        </div>

        {/* Right: Controls - refresh, relays, filter */}
        <div className="flex items-center gap-3 shrink-0">
          {/* Refresh Button */}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={refresh}
                disabled={loading}
                className="text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
              >
                <RefreshCw
                  className={`size-3 ${loading ? "animate-spin" : ""}`}
                />
              </button>
            </TooltipTrigger>
            <TooltipContent>Refresh counts</TooltipContent>
          </Tooltip>

          {/* Relay Dropdown with status */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors">
                {loading ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Wifi className="size-3" />
                )}
                <span>
                  {successCount}/{relays.length}
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-80 p-0">
              <div className="p-2 border-b border-border">
                <div className="text-xs font-semibold text-muted-foreground">
                  {loading
                    ? "Counting..."
                    : `${successCount}/${relays.length} relays responded`}
                </div>
              </div>
              <div className="max-h-64 overflow-y-auto">
                {relays.map((url) => {
                  const result = results.get(url) || {
                    url,
                    status: "pending" as const,
                  };
                  return (
                    <div
                      key={url}
                      className="flex items-center justify-between px-3 py-1.5 hover:bg-muted/30 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {result.status === "loading" && (
                          <Loader2 className="size-3 animate-spin text-muted-foreground shrink-0" />
                        )}
                        {result.status === "success" && (
                          <CheckCircle2 className="size-3 text-green-500 shrink-0" />
                        )}
                        {result.status === "unsupported" && (
                          <Ban className="size-3 text-yellow-500 shrink-0" />
                        )}
                        {result.status === "error" && (
                          <AlertCircle className="size-3 text-destructive shrink-0" />
                        )}
                        {result.status === "auth-required" && (
                          <ShieldAlert className="size-3 text-yellow-500 shrink-0" />
                        )}
                        {result.status === "pending" && (
                          <div className="size-3 shrink-0" />
                        )}
                        <RelayLink url={url} className="text-xs truncate" />
                      </div>
                      <div className="shrink-0 ml-2">
                        {result.status === "success" && (
                          <span className="font-mono font-semibold">
                            {result.count?.toLocaleString()}
                          </span>
                        )}
                        {result.status === "unsupported" && (
                          <span className="text-yellow-600 dark:text-yellow-400">
                            N/A
                          </span>
                        )}
                        {result.status === "auth-required" && (
                          <span className="text-yellow-600 dark:text-yellow-400">
                            auth
                          </span>
                        )}
                        {result.status === "error" && (
                          <Tooltip>
                            <TooltipTrigger>
                              <span className="text-destructive">error</span>
                            </TooltipTrigger>
                            <TooltipContent>{result.error}</TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Filter Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors">
                <FilterIcon className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-80 p-0">
              <div className="p-3 space-y-3">
                <FilterSummaryBadges filter={filter} />
                <Collapsible>
                  <CollapsibleTrigger className="flex items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors w-full">
                    <Code className="size-3" />
                    Raw Query JSON
                    <ChevronDown className="size-3 ml-auto" />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="relative mt-2">
                      <SyntaxHighlight
                        code={JSON.stringify(filter, null, 2)}
                        language="json"
                        className="bg-muted/50 p-3 pr-10 overflow-x-auto border border-border/40 rounded text-[11px]"
                      />
                      <CodeCopyButton
                        onCopy={() =>
                          handleCopy(JSON.stringify(filter, null, 2))
                        }
                        copied={copied}
                        label="Copy query JSON"
                      />
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Account Required Message */}
      {needsAccount && !accountPubkey && (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-muted-foreground text-center">
            <User className="size-12 mx-auto mb-3" />
            <h3 className="text-lg font-semibold mb-2">Account Required</h3>
            <p className="text-sm max-w-md">
              This query uses{" "}
              <code className="bg-muted px-1.5 py-0.5">$me</code> or{" "}
              <code className="bg-muted px-1.5 py-0.5">$contacts</code> aliases
              and requires an active account.
            </p>
          </div>
        </div>
      )}

      {/* Results */}
      {(!needsAccount || accountPubkey) && (
        <div className="flex-1 overflow-auto" {...selection.listProps}>
          <KeyboardSelectionStatus status={selection.status} />
          {isSingleRelay && singleResult ? (
            <SingleRelayResult result={singleResult} />
          ) : (
            <div className="divide-y divide-border">
              {relays.map((url) => {
                const result = results.get(url) || {
                  url,
                  status: "pending" as const,
                };
                return (
                  <div
                    key={url}
                    {...selectedItemProps(selection.isSelected(url))}
                  >
                    <RelayResultRow result={result} />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
