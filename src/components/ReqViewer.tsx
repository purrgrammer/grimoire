import { useState, memo, useCallback, useMemo } from "react";
import { saveBlob } from "@/lib/native/files";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Radio,
  FileText,
  Wifi,
  Filter as FilterIcon,
  Download,
  Clock,
  User,
  Hash,
  Search,
  Code,
  Loader2,
  Inbox,
  Sparkles,
  Send,
  GitBranch,
  Link as LinkIcon,
  Check,
  Target,
  List,
  GalleryVertical,
  ShieldCheck,
  ShieldAlert,
  ShieldOff,
} from "lucide-react";
import { Virtuoso } from "react-virtuoso";
import { WindowInstance } from "@/types/app";
import { useReqTimelineEnhanced } from "@/hooks/useReqTimelineEnhanced";
import { useAddWindow, useGrimoire } from "@/core/state";
import { useRelayState } from "@/hooks/useRelayState";
import { useOutboxRelays } from "@/hooks/useOutboxRelays";
import { FALLBACK_RELAYS } from "@/services/loaders";
import { FeedEvent } from "./nostr/Feed";
import { KindBadge } from "./KindBadge";
import { UserName } from "./nostr/UserName";
import { TimelineSkeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { Progress } from "./ui/progress";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./ui/collapsible";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "./ui/accordion";
import { RelayLink } from "./nostr/RelayLink";
import { RelayAuthRequired } from "./chat/RelayLoadNotice";
import { Label } from "./ui/label";
import { isRelayBlocked } from "@/services/blocked-relays";
import type { BlockedRelayExclusion } from "@/types/relay-selection";
import type { Filter } from "nostr-tools";
import type { NostrEvent, NostrFilter } from "@/types/nostr";
import { toast } from "sonner";
import type { RelaySelectionReasoning } from "@/types/relay-selection";
import {
  formatEventIds,
  formatDTags,
  formatTimeRange,
  formatGenericTag,
  formatHashtags,
} from "@/lib/filter-formatters";
import { sanitizeFilename } from "@/lib/filename-utils";
import { useCopy } from "@/hooks/useCopy";
import { CodeCopyButton } from "@/components/CodeCopyButton";
import { SyntaxHighlight } from "@/components/SyntaxHighlight";
import { getConnectionIcon, getAuthIcon } from "@/lib/relay-status-utils";
import { normalizeRelayURL } from "@/lib/relay-url";
import {
  getStatusText,
  getStatusTooltip,
  getStatusColor,
  shouldAnimate,
} from "@/lib/req-state-machine";
import { resolveFilterAliases, getTagValues } from "@/lib/nostr-utils";
import { chunkFiltersByRelay } from "@/lib/relay-filter-chunking";
import { useStableRelayFilterMap } from "@/hooks/useStable";

import { useNostrEvent } from "@/hooks/useNostrEvent";
import { useFeedHomeEnd } from "@/hooks/useFeedHomeEnd";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import {
  selectedItemProps,
  useKeyboardSelection,
} from "@/hooks/useKeyboardSelection";
import { KeyboardSelectionStatus } from "./KeyboardSelectionStatus";
import { encodeEventId } from "@/lib/event-id";
import { isAddressableKind } from "@/lib/nostr-kinds";
import { EventJsonDialog } from "./EventJsonDialog";
import { MemoizedCompactEventRow } from "./nostr/CompactEventRow";
import { DEFAULT_FOLLOW_INTERVAL, type ViewMode } from "@/lib/req-parser";
import { useThrottledValue } from "@/hooks/useThrottledValue";
import {
  InvalidEventNotice,
  MemoizedInvalidEventRow,
} from "./nostr/InvalidEvent";
import { getEventValidity, isEventValid } from "@/lib/event-validity";

// Memoized FeedEvent to prevent unnecessary re-renders during scroll
const MemoizedFeedEvent = memo(
  FeedEvent,
  (prev, next) => prev.event.id === next.event.id,
);

/**
 * Compact event ID display in query dropdown
 * Shows truncated ID with click to open
 */
function EventIdPreview({ eventId }: { eventId: string }) {
  const addWindow = useAddWindow();

  const handleClick = useCallback(() => {
    addWindow("open", { pointer: { id: eventId } });
  }, [eventId, addWindow]);

  return (
    <code
      className="text-xs font-mono cursor-crosshair hover:text-primary transition-colors"
      onClick={handleClick}
    >
      {eventId.slice(0, 8)}...{eventId.slice(-4)}
    </code>
  );
}

interface ReqViewerProps {
  windowId: WindowInstance["id"];
  filter: NostrFilter;
  relays?: string[];
  closeOnEose?: boolean;
  view?: ViewMode;
  /**
   * Hold back events that fail validation (bad id, bad signature, malformed)
   * as marked rows instead of rendering them. On unless explicitly `false`.
   */
  validate?: boolean;
  follow?: boolean; // Auto-refresh mode (like tail -f)
  followInterval?: number; // Seconds between follow-mode refreshes (-s)
  nip05Authors?: string[];
  nip05PTags?: string[];
  domainAuthors?: string[];
  domainPTags?: string[];
  needsAccount?: boolean;
  title?: string;
}

interface QueryDropdownProps {
  filter: NostrFilter;
  nip05Authors?: string[];
  nip05PTags?: string[];
  domainAuthors?: string[];
  domainPTags?: string[];
  relayFilterMap?: Record<string, Filter[]>;
  relayReasoning?: RelaySelectionReasoning[];
}

/**
 * Relays that answered this REQ with `auth-required`, and what the reader can
 * do about each. The REQ is still open on them: authenticating replays it.
 */
function ReqAuthNotice({
  relays,
  allRefused,
  empty,
}: {
  relays: string[];
  allRefused: boolean;
  empty: boolean;
}) {
  const plural = relays.length !== 1;
  return (
    <div
      role="status"
      className="border-b px-3 py-2 text-xs text-muted-foreground"
    >
      <p className="font-mono">
        {empty && allRefused
          ? "No events: authentication required."
          : `${empty ? "No events from the relays that answered." : "Results may be incomplete."} ${relays.length} relay${plural ? "s" : ""} require${plural ? "" : "s"} authentication:`}
      </p>
      <ul>
        {relays.map((url) => (
          <li key={url} className="flex flex-wrap items-center gap-1">
            <RelayLink url={url} showInboxOutbox={false} />
            <span>
              <RelayAuthRequired url={url} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function QueryDropdown({
  filter,
  nip05Authors,
  domainAuthors,
  domainPTags,
  relayFilterMap,
  relayReasoning,
}: QueryDropdownProps) {
  const { copy: handleCopy, copied } = useCopy();

  // Expandable lists state
  const [showAllIds, setShowAllIds] = useState(false);
  const [showAllAuthors, setShowAllAuthors] = useState(false);
  const [showAllPTags, setShowAllPTags] = useState(false);
  const [showAllETags, setShowAllETags] = useState(false);
  const [showAllTTags, setShowAllTTags] = useState(false);

  // Get IDs for direct lookup (from -i flag)
  const eventIds = filter.ids || [];

  // Get pubkeys for authors and #p tags
  const authorPubkeys = filter.authors || [];
  const pTagPubkeys = filter["#p"] || [];

  // Extract tag filters
  const eTags = filter["#e"];
  const tTags = filter["#t"];
  const dTags = filter["#d"];

  // Find generic tags (exclude #e, #p, #t, #d)
  const genericTags = Object.entries(filter)
    .filter(
      ([key]) =>
        key.startsWith("#") &&
        key.length === 2 &&
        !["#e", "#p", "#t", "#d"].includes(key),
    )
    .map(([key, values]) => ({ letter: key[1], values: values as string[] }));

  // Calculate summary counts (excluding #p which is shown separately as mentions)
  const tagCount =
    (eTags?.length || 0) +
    (tTags?.length || 0) +
    (dTags?.length || 0) +
    genericTags.reduce((sum, tag) => sum + tag.values.length, 0);

  // Determine if we should use accordion for complex queries
  const isComplexQuery =
    (filter.kinds?.length || 0) +
      eventIds.length +
      authorPubkeys.length +
      (filter.search ? 1 : 0) +
      tagCount >
    5;

  return (
    <div className="border-b border-border px-4 py-2 bg-muted/30 space-y-0.5">
      {isComplexQuery ? (
        /* Accordion for complex queries */
        <Accordion type="multiple" defaultValue={[]} className="space-y-0.5">
          {/* Kinds Section */}
          {filter.kinds && filter.kinds.length > 0 && (
            <AccordionItem value="kinds" className="border-0">
              <AccordionTrigger className="py-1 hover:no-underline">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <FileText className="size-3.5 text-muted-foreground" />
                  Kinds ({filter.kinds.length})
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="flex items-center gap-2 flex-wrap pl-5">
                  {filter.kinds.map((kind) => (
                    <KindBadge
                      key={kind}
                      kind={kind}
                      iconClassname="size-3"
                      className="text-xs"
                      clickable
                    />
                  ))}
                </div>
              </AccordionContent>
            </AccordionItem>
          )}

          {/* IDs Section (direct event lookup) */}
          {eventIds.length > 0 && (
            <AccordionItem value="ids" className="border-0">
              <AccordionTrigger className="py-1 hover:no-underline">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Target className="size-3.5 text-muted-foreground" />
                  Event IDs ({eventIds.length})
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="space-y-1 ml-5">
                  {eventIds
                    .slice(0, showAllIds ? undefined : 3)
                    .map((eventId) => (
                      <EventIdPreview key={eventId} eventId={eventId} />
                    ))}
                  {eventIds.length > 3 && (
                    <button
                      onClick={() => setShowAllIds(!showAllIds)}
                      className="text-xs text-primary hover:underline"
                    >
                      {showAllIds ? "Show less" : `Show all ${eventIds.length}`}
                    </button>
                  )}
                </div>
              </AccordionContent>
            </AccordionItem>
          )}

          {/* Time Range Section */}
          {(filter.since || filter.until) && (
            <AccordionItem value="time" className="border-0">
              <AccordionTrigger className="py-1 hover:no-underline">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Clock className="size-3.5 text-muted-foreground" />
                  Time Range
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="text-xs ml-5 text-muted-foreground">
                  {formatTimeRange(filter.since, filter.until)}
                </div>
              </AccordionContent>
            </AccordionItem>
          )}

          {/* Search Section */}
          {filter.search && (
            <AccordionItem value="search" className="border-0">
              <AccordionTrigger className="py-1 hover:no-underline">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Search className="size-3.5 text-muted-foreground" />
                  Search
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="text-xs ml-5">
                  <code className="bg-muted/50 px-1.5 py-0.5">
                    "{filter.search}"
                  </code>
                </div>
              </AccordionContent>
            </AccordionItem>
          )}

          {/* Authors Section */}
          {authorPubkeys.length > 0 && (
            <AccordionItem value="authors" className="border-0">
              <AccordionTrigger className="py-1 hover:no-underline">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <User className="size-3.5 text-muted-foreground" />
                  Authors ({authorPubkeys.length})
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="space-y-2 ml-5">
                  <div className="flex flex-wrap gap-2">
                    {authorPubkeys
                      .slice(0, showAllAuthors ? undefined : 3)
                      .map((pubkey) => {
                        return (
                          <UserName
                            key={pubkey}
                            pubkey={pubkey}
                            className="text-xs"
                          />
                        );
                      })}
                  </div>
                  {authorPubkeys.length > 3 && (
                    <button
                      onClick={() => setShowAllAuthors(!showAllAuthors)}
                      className="text-xs text-primary hover:underline"
                    >
                      {showAllAuthors
                        ? "Show less"
                        : `Show all ${authorPubkeys.length}`}
                    </button>
                  )}
                  {nip05Authors && nip05Authors.length > 0 && (
                    <div className="text-xs space-y-0.5 text-muted-foreground">
                      {nip05Authors.map((nip05) => (
                        <div key={nip05}>→ {nip05}</div>
                      ))}
                    </div>
                  )}
                  {domainAuthors && domainAuthors.length > 0 && (
                    <div className="text-xs space-y-0.5 text-muted-foreground">
                      {domainAuthors.map((domain) => (
                        <div key={domain}>→ @{domain}</div>
                      ))}
                    </div>
                  )}
                </div>
              </AccordionContent>
            </AccordionItem>
          )}

          {/* Mentions Section */}
          {pTagPubkeys.length > 0 && (
            <AccordionItem value="mentions" className="border-0">
              <AccordionTrigger className="py-1 hover:no-underline">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <User className="size-3.5 text-muted-foreground" />
                  Mentions ({pTagPubkeys.length})
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="space-y-2 ml-5">
                  <div className="flex flex-wrap gap-2">
                    {pTagPubkeys
                      .slice(0, showAllPTags ? undefined : 3)
                      .map((pubkey) => {
                        return (
                          <UserName
                            key={pubkey}
                            pubkey={pubkey}
                            isMention
                            className="text-xs"
                          />
                        );
                      })}
                  </div>
                  {pTagPubkeys.length > 3 && (
                    <button
                      onClick={() => setShowAllPTags(!showAllPTags)}
                      className="text-xs text-primary hover:underline"
                    >
                      {showAllPTags
                        ? "Show less"
                        : `Show all ${pTagPubkeys.length}`}
                    </button>
                  )}
                  {domainPTags && domainPTags.length > 0 && (
                    <div className="text-xs space-y-0.5 text-muted-foreground">
                      {domainPTags.map((domain) => (
                        <div key={domain}>→ @{domain}</div>
                      ))}
                    </div>
                  )}
                </div>
              </AccordionContent>
            </AccordionItem>
          )}

          {/* Tags Section */}
          {tagCount > 0 && (
            <AccordionItem value="tags" className="border-0">
              <AccordionTrigger className="py-1 hover:no-underline">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Hash className="size-3.5 text-muted-foreground" />
                  Tags ({tagCount})
                </div>
              </AccordionTrigger>
              <AccordionContent>
                <div className="space-y-3 ml-5">
                  {/* Event References (#e) */}
                  {eTags && eTags.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-xs font-medium">
                        Event References ({eTags.length})
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {eTags
                          .slice(0, showAllETags ? undefined : 3)
                          .map((eventId) => (
                            <div
                              key={eventId}
                              className="flex items-center gap-1.5 group"
                            >
                              <code className="text-xs">
                                {eventId.slice(0, 8)}...{eventId.slice(-4)}
                              </code>
                            </div>
                          ))}
                      </div>
                      {eTags.length > 3 && (
                        <button
                          onClick={() => setShowAllETags(!showAllETags)}
                          className="text-xs text-primary hover:underline"
                        >
                          {showAllETags
                            ? "Show less"
                            : `Show all ${eTags.length}`}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Hashtags (#t) */}
                  {tTags && tTags.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-xs font-medium">
                        Hashtags ({tTags.length})
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {tTags
                          .slice(0, showAllTTags ? undefined : 5)
                          .map((tag) => (
                            <span
                              key={tag}
                              className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full"
                            >
                              #{tag}
                            </span>
                          ))}
                      </div>
                      {tTags.length > 5 && (
                        <button
                          onClick={() => setShowAllTTags(!showAllTTags)}
                          className="text-xs text-primary hover:underline"
                        >
                          {showAllTTags
                            ? "Show less"
                            : `Show all ${tTags.length}`}
                        </button>
                      )}
                    </div>
                  )}

                  {/* D-Tags (#d) */}
                  {dTags && dTags.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-xs font-medium">
                        D-Tags ({dTags.length})
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {formatDTags(dTags, 5)}
                      </div>
                    </div>
                  )}

                  {/* Generic Tags */}
                  {genericTags.map((tag) => (
                    <div key={tag.letter} className="space-y-1">
                      <div className="text-xs font-medium">
                        #{tag.letter} Tags ({tag.values.length})
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {formatGenericTag(tag.letter, tag.values, 5).replace(
                          `#${tag.letter}: `,
                          "",
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </AccordionContent>
            </AccordionItem>
          )}
        </Accordion>
      ) : (
        /* Simple cards for simple queries */
        <div className="space-y-3">
          {/* Kinds */}
          {filter.kinds && filter.kinds.length > 0 && (
            <div className="">
              <div className="flex items-center gap-2 text-xs font-semibold mb-1.5">
                <FileText className="size-3.5 text-muted-foreground" />
                Kinds ({filter.kinds.length})
              </div>
              <div className="flex items-center gap-2 flex-wrap ml-5">
                {filter.kinds.map((kind) => (
                  <KindBadge
                    key={kind}
                    kind={kind}
                    iconClassname="size-3"
                    className="text-xs"
                    clickable
                  />
                ))}
              </div>
            </div>
          )}

          {/* Event IDs (direct lookup) */}
          {eventIds.length > 0 && (
            <div className="">
              <div className="flex items-center gap-2 text-xs font-semibold mb-1.5">
                <Target className="size-3.5 text-muted-foreground" />
                Event IDs ({eventIds.length})
              </div>
              <div className="ml-5 space-y-1">
                {eventIds
                  .slice(0, showAllIds ? undefined : 3)
                  .map((eventId) => (
                    <EventIdPreview key={eventId} eventId={eventId} />
                  ))}
                {eventIds.length > 3 && (
                  <button
                    onClick={() => setShowAllIds(!showAllIds)}
                    className="text-xs text-primary hover:underline"
                  >
                    {showAllIds ? "Show less" : `Show all ${eventIds.length}`}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Time Range */}
          {(filter.since || filter.until) && (
            <div className="">
              <div className="flex items-center gap-2 text-xs font-semibold mb-1.5">
                <Clock className="size-3.5 text-muted-foreground" />
                Time Range
              </div>
              <div className="text-xs ml-5 text-muted-foreground">
                {formatTimeRange(filter.since, filter.until)}
              </div>
            </div>
          )}

          {/* Search */}
          {filter.search && (
            <div className="">
              <div className="flex items-center gap-2 text-xs font-semibold mb-1.5">
                <Search className="size-3.5 text-muted-foreground" />
                Search
              </div>
              <div className="text-xs ml-5">
                <code className="bg-muted/50 px-1.5 py-0.5 rounded">
                  "{filter.search}"
                </code>
              </div>
            </div>
          )}

          {/* Authors */}
          {authorPubkeys.length > 0 && (
            <div className="">
              <div className="flex items-center gap-2 text-xs font-semibold mb-1.5">
                <User className="size-3.5 text-muted-foreground" />
                Authors ({authorPubkeys.length})
              </div>
              <div className="ml-5 space-y-2">
                <div className="flex flex-wrap gap-2">
                  {authorPubkeys
                    .slice(0, showAllAuthors ? undefined : 3)
                    .map((pubkey) => {
                      return (
                        <UserName
                          key={pubkey}
                          pubkey={pubkey}
                          className="text-xs"
                        />
                      );
                    })}
                </div>
                {authorPubkeys.length > 3 && (
                  <button
                    onClick={() => setShowAllAuthors(!showAllAuthors)}
                    className="text-xs text-primary hover:underline"
                  >
                    {showAllAuthors
                      ? "Show less"
                      : `Show all ${authorPubkeys.length}`}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Mentions */}
          {pTagPubkeys.length > 0 && (
            <div className="">
              <div className="flex items-center gap-2 text-xs font-semibold mb-1.5">
                <User className="size-3.5 text-muted-foreground" />
                Mentions ({pTagPubkeys.length})
              </div>
              <div className="ml-5 space-y-2">
                <div className="flex flex-wrap gap-2">
                  {pTagPubkeys
                    .slice(0, showAllPTags ? undefined : 3)
                    .map((pubkey) => {
                      return (
                        <UserName
                          key={pubkey}
                          pubkey={pubkey}
                          isMention
                          className="text-xs"
                        />
                      );
                    })}
                </div>
                {pTagPubkeys.length > 3 && (
                  <button
                    onClick={() => setShowAllPTags(!showAllPTags)}
                    className="text-xs text-primary hover:underline"
                  >
                    {showAllPTags
                      ? "Show less"
                      : `Show all ${pTagPubkeys.length}`}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Tags (simplified for simple queries) */}
          {tagCount > 0 && (
            <div className="">
              <div className="flex items-center gap-2 text-xs font-semibold mb-1.5">
                <Hash className="size-3.5 text-muted-foreground" />
                Tags ({tagCount})
              </div>
              <div className="ml-5 text-xs text-muted-foreground space-y-1">
                {eTags && eTags.length > 0 && (
                  <div>Event refs: {formatEventIds(eTags, 3)}</div>
                )}
                {tTags && tTags.length > 0 && (
                  <div>Hashtags: {formatHashtags(tTags, 3)}</div>
                )}
                {dTags && dTags.length > 0 && (
                  <div>D-tags: {formatDTags(dTags, 3)}</div>
                )}
                {genericTags.map((tag) => (
                  <div key={tag.letter}>
                    #{tag.letter}:{" "}
                    {formatGenericTag(tag.letter, tag.values, 3).replace(
                      `#${tag.letter}: `,
                      "",
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Per-Relay REQs (NIP-65) */}
      {relayFilterMap && Object.keys(relayFilterMap).length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="flex flex-1 items-center gap-2 py-1 text-xs font-semibold w-full">
            <GitBranch className="size-3.5 text-muted-foreground" />
            REQs ({Object.keys(relayFilterMap).length})
            <ChevronDown className="size-4 shrink-0 ml-auto text-muted-foreground transition-transform duration-200" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="mt-1 pl-1">
              {Object.entries(relayFilterMap).map(
                ([relayUrl, relayFilters]) => {
                  const reasoning = relayReasoning?.find(
                    (r) => r.relay === relayUrl,
                  );
                  const isFallback = !!reasoning?.isFallback;

                  // Use reasoning counts (assigned users) not raw filter counts
                  // (which include unassigned users piggybacking on every relay)
                  const assignedWriters = reasoning?.writers?.length || 0;
                  const assignedReaders = reasoning?.readers?.length || 0;

                  // Total in chunked filter for unassigned calculation
                  const totalAuthors = relayFilters.reduce(
                    (sum, f) => sum + (f.authors?.length || 0),
                    0,
                  );
                  const totalPTags = relayFilters.reduce(
                    (sum, f) => sum + (f["#p"]?.length || 0),
                    0,
                  );
                  const unassignedAuthors = totalAuthors - assignedWriters;
                  const unassignedPTags = totalPTags - assignedReaders;

                  const relayJson = JSON.stringify(
                    relayFilters.length === 1 ? relayFilters[0] : relayFilters,
                    null,
                    2,
                  );

                  return (
                    <Collapsible key={relayUrl}>
                      <CollapsibleTrigger className="flex items-center gap-1.5 text-xs w-full py-0.5 px-1 rounded hover:bg-muted/50 transition-colors min-w-0">
                        <div className="min-w-0 flex-1 overflow-hidden">
                          <RelayLink url={relayUrl} showInboxOutbox={false} />
                        </div>
                        <div className="shrink-0 text-muted-foreground flex items-center gap-1.5 text-[10px]">
                          {(assignedWriters > 0 ||
                            (isFallback && totalAuthors > 0)) && (
                            <span
                              className="flex items-center gap-0.5"
                              title={
                                isFallback
                                  ? `${totalAuthors} authors (fallback relay)`
                                  : `${assignedWriters} assigned outbox writers${unassignedAuthors > 0 ? ` + ${unassignedAuthors} unassigned` : ""} (${totalAuthors} total in REQ)`
                              }
                            >
                              <Send className="size-2.5" />
                              {isFallback ? totalAuthors : assignedWriters}
                              {!isFallback && unassignedAuthors > 0 && (
                                <span className="text-muted-foreground/50">
                                  +{unassignedAuthors}
                                </span>
                              )}
                            </span>
                          )}
                          {(assignedReaders > 0 ||
                            (isFallback && totalPTags > 0)) && (
                            <span
                              className="flex items-center gap-0.5"
                              title={
                                isFallback
                                  ? `${totalPTags} mentions (fallback relay)`
                                  : `${assignedReaders} assigned inbox readers${unassignedPTags > 0 ? ` + ${unassignedPTags} unassigned` : ""} (${totalPTags} total in REQ)`
                              }
                            >
                              <Inbox className="size-2.5" />
                              {isFallback ? totalPTags : assignedReaders}
                              {!isFallback && unassignedPTags > 0 && (
                                <span className="text-muted-foreground/50">
                                  +{unassignedPTags}
                                </span>
                              )}
                            </span>
                          )}
                          {isFallback && (
                            <span className="bg-muted px-1 py-0.5 rounded font-medium">
                              FB
                            </span>
                          )}
                          <ChevronRight className="size-3 text-muted-foreground" />
                        </div>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <div className="relative ml-5 mt-1">
                          <SyntaxHighlight
                            code={relayJson}
                            language="json"
                            className="bg-muted/50 p-2 pr-10 overflow-x-auto border border-border/40 rounded text-[11px]"
                          />
                          <CodeCopyButton
                            onCopy={() => handleCopy(relayJson)}
                            copied={copied}
                            label="Copy relay filter JSON"
                          />
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  );
                },
              )}
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}

      {/* Raw Query - Always at bottom */}
      <Collapsible>
        <CollapsibleTrigger className="flex flex-1 items-center gap-2 py-1 text-xs font-semibold w-full">
          <Code className="size-3.5 text-muted-foreground" />
          Raw Query JSON
          <ChevronDown className="size-4 shrink-0 ml-auto text-muted-foreground transition-transform duration-200" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="relative mt-2">
            <SyntaxHighlight
              code={JSON.stringify(filter, null, 2)}
              language="json"
              className="bg-muted/50 p-3 pr-10 overflow-x-auto border border-border/40 rounded"
            />
            <CodeCopyButton
              onCopy={() => handleCopy(JSON.stringify(filter, null, 2))}
              copied={copied}
              label="Copy query JSON"
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

export default function ReqViewer({
  filter,
  relays,
  closeOnEose = false,
  view = "list",
  validate = true,
  follow = false,
  followInterval = DEFAULT_FOLLOW_INTERVAL,
  nip05Authors,
  nip05PTags,
  domainAuthors,
  domainPTags,
  needsAccount = false,
  title = "nostr-events",
  windowId = "pop-up",
}: ReqViewerProps) {
  const { state, updateWindow } = useGrimoire();
  const addWindow = useAddWindow();
  const { relays: relayStates } = useRelayState();

  // Get active account for alias resolution
  const activeAccount = state.activeAccount;
  const accountPubkey = activeAccount?.pubkey;

  // Memoize contact list pointer to prevent unnecessary re-subscriptions
  const contactPointer = useMemo(
    () =>
      needsAccount && accountPubkey
        ? { kind: 3, pubkey: accountPubkey, identifier: "" }
        : undefined,
    [needsAccount, accountPubkey],
  );

  // Fetch contact list (kind 3) if needed for $contacts resolution
  const contactListEvent = useNostrEvent(contactPointer);

  // Extract contacts from kind 3 event (memoized to prevent unnecessary recalculation)
  const contacts = useMemo(
    () =>
      contactListEvent
        ? getTagValues(contactListEvent, "p").filter((pk) => pk.length === 64)
        : [],
    [contactListEvent],
  );

  // Resolve $me and $contacts aliases (memoized to prevent unnecessary object creation)
  const resolvedFilter = useMemo(
    () =>
      needsAccount
        ? resolveFilterAliases(filter, accountPubkey, contacts)
        : filter,
    [needsAccount, filter, accountPubkey, contacts],
  );

  // An alias that resolves to nothing — `$me` with no account, `$contacts`
  // before (or without) a kind:3 — leaves an empty `authors`/`#p`/`#P` behind.
  // An empty array is not "no constraint": relay selection reads it as "no
  // pubkeys to route by" and falls back to FALLBACK_RELAYS, and a REQ with
  // `"#p": []` is a firehose on every relay that ignores empty tag lists. That
  // pair is the reported bug — `req -p $me -k 1` opening relay.primal.net,
  // which is in nobody's inbox list. Run no query at all instead.
  const aliasResolvedEmpty = useMemo(() => {
    if (!needsAccount) return false;
    return (["authors", "#p", "#P"] as const).some((key) => {
      const original = filter[key];
      return (
        Array.isArray(original) &&
        original.length > 0 &&
        (resolvedFilter[key]?.length ?? 0) === 0
      );
    });
  }, [needsAccount, filter, resolvedFilter]);

  // NIP-05 resolution already happened in argParser before window creation
  // The filter prop already contains resolved pubkeys
  // We just display the NIP-05 identifiers for user reference

  // NIP-65 outbox relay selection
  // Fallback relays for follows without kind:10002 relay lists.
  // Use FALLBACK_RELAYS (popular general relays), NOT the user's personal relays.
  // The user's relays (both read and write) are specific to their network —
  // assigning them as outbox for hundreds of unknown follows inflates counts
  // and sends unnecessary queries to small/niche relays.
  const fallbackRelays = FALLBACK_RELAYS;

  // Stable outbox options (fallbackRelays is a module constant)
  const outboxOptions = useMemo(
    () => ({
      fallbackRelays,
      timeout: 1000,
      maxRelays: 42,
    }),
    [],
  );

  // Select optimal relays based on authors (write relays) and #p tags (read relays)
  const {
    relays: selectedRelays,
    reasoning,
    blocked: selectionBlocked,
    phase: relaySelectionPhase,
  } = useOutboxRelays(resolvedFilter, outboxOptions);

  // Use explicit relays if provided, otherwise use NIP-65 selected relays
  // Wait for relay selection to complete before subscribing to prevent multiple reconnections
  const finalRelays = useMemo(() => {
    // Explicit relays always used immediately — minus any the user blocked, so
    // the count in the dropdown header matches what is actually queried.
    if (relays) {
      return relays.filter((url) => !isRelayBlocked(url));
    }

    // Nothing to route by — see `aliasResolvedEmpty`.
    if (aliasResolvedEmpty) {
      return [];
    }

    // Wait for outbox relay selection to complete before subscribing
    // This prevents multiple reconnections during discovery/selection phases
    if (relaySelectionPhase !== "ready") {
      return [];
    }

    return selectedRelays;
  }, [relays, relaySelectionPhase, selectedRelays, aliasResolvedEmpty]);

  /**
   * Relays this query cannot use because they are on the kind-10006 list.
   *
   * Two sources, because the two paths lose the information differently. An
   * explicit `req wss://…` keeps the URL the user typed, so the block is
   * visible here and nowhere else — without this the header counts a relay it
   * never queries. Outbox selection drops blocked relays before it builds its
   * reasoning, so it has to report them itself.
   */
  const blockedRelays = useMemo((): BlockedRelayExclusion[] => {
    if (relays) {
      return relays
        .filter((url) => isRelayBlocked(url))
        .map((relay) => ({ relay, writers: [], readers: [] }));
    }
    if (selectionBlocked?.length) return selectionBlocked;

    // Selection reports nothing when it never ran — an alias that resolved to
    // nothing, or a phase that has not reached "ready". That is exactly the
    // state to explain, because the worst case lands here: every fallback
    // relay blocked means there is nowhere left to discover relay lists from,
    // so the window shows "Fallback Relays (0)" and no cause. Report the
    // blocked fallbacks directly.
    return fallbackRelays
      .filter((url) => isRelayBlocked(url))
      .map((relay) => ({ relay, writers: [], readers: [] }));
  }, [relays, selectionBlocked, fallbackRelays]);

  // Normalize relay URLs for consistent lookups in relayStates
  // RelayStateManager normalizes all URLs (adds trailing slash, lowercase, etc.)
  // so we must normalize here too to match the keys in relayStates
  const normalizedRelays = useMemo(() => {
    return finalRelays.map((url) => {
      try {
        return normalizeRelayURL(url);
      } catch (err) {
        console.warn("Failed to normalize relay URL:", url, err);
        return url; // Fallback to original URL if normalization fails
      }
    });
  }, [finalRelays]);

  // Streaming is the default behavior, closeOnEose inverts it
  const stream = !closeOnEose;

  // Per-relay filter chunking: only send relevant authors/#p to each relay
  const relayFilterMap = useMemo(() => {
    // Only chunk when using NIP-65 selection (not explicit relays)
    if (relays || !reasoning?.length) return undefined;
    return chunkFiltersByRelay(resolvedFilter, reasoning);
  }, [relays, reasoning, resolvedFilter]);

  const stableRelayFilterMap = useStableRelayFilterMap(relayFilterMap);

  const [refreshNonce, setRefreshNonce] = useState(0);

  const {
    events,
    loading,
    error,
    eoseReceived,
    relayStates: reqRelayStates,
    overallState,
  } = useReqTimelineEnhanced(
    // `r` bumps the nonce: a new id is a new query to the hook, which closes
    // every REQ, drops the events it holds and asks each relay again.
    `req-${JSON.stringify(filter)}-${closeOnEose}-${refreshNonce}`,
    resolvedFilter,
    normalizedRelays,
    {
      limit: resolvedFilter.limit || 50,
      stream,
      relayFilterMap: stableRelayFilterMap,
      // Invalid events come back too, so they can be SHOWN as invalid rather
      // than silently dropped. Every row below checks `getEventValidity()`
      // before deciding how to render — the verdict is cached on the event.
      includeInvalid: true,
    },
  );

  const authRefusedRelays = useMemo(
    () =>
      Array.from(reqRelayStates.values())
        .filter((s) => s.errorType === "auth")
        .map((s) => s.url),
    [reqRelayStates],
  );

  const [validateEvents, setValidateEvents] = useState(validate);
  const invalidCount = useMemo(
    () => events.reduce((n, e) => (isEventValid(e) ? n : n + 1), 0),
    [events],
  );
  // What the header counts and the export writes. With validation on, an
  // invalid event is listed (marked) but is not one of the query's results.
  const exportableEvents = useMemo(
    () =>
      validateEvents && invalidCount > 0 ? events.filter(isEventValid) : events,
    [events, validateEvents, invalidCount],
  );

  const [viewMode, setViewMode] = useState(view);
  const [showQuery, setShowQuery] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [exportFilename, setExportFilename] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);

  // Freeze timeline after EOSE to prevent auto-scrolling on new events
  const [freezePoint, setFreezePoint] = useState<string | null>(null);
  const [isFrozen, setIsFrozen] = useState(false);
  const { ref: virtuosoRef, onKeyDown: handleFeedKeyDown } = useFeedHomeEnd();

  // Freeze timeline after EOSE in streaming mode (skip if follow mode enabled).
  // Adjusted during render rather than in an effect, so the frame that
  // receives EOSE already renders frozen instead of committing the unfrozen
  // list first. Both branches are guarded, so this settles in one pass.
  if (!follow) {
    if (eoseReceived && stream && !isFrozen && events.length > 0) {
      setFreezePoint(events[0].id);
      setIsFrozen(true);
    }

    // Reset freeze on query change (events cleared)
    if (events.length === 0 && (isFrozen || freezePoint !== null)) {
      setFreezePoint(null);
      setIsFrozen(false);
    }
  }

  // Follow mode shows new events without a click, so a busy filter would
  // re-render the feed for every event. Pace it: the list is refreshed at most
  // once per interval (-s, default 1s) and always lands on the latest events.
  const followedEvents = useThrottledValue(
    events,
    follow ? followInterval * 1000 : 0,
  );

  // Filter events based on freeze point
  const { visibleEvents, newEventCount } = useMemo(() => {
    if (follow) return { visibleEvents: followedEvents, newEventCount: 0 };

    if (!isFrozen || !freezePoint) {
      return { visibleEvents: events, newEventCount: 0 };
    }

    const freezeIndex = events.findIndex((e) => e.id === freezePoint);
    return freezeIndex === -1
      ? { visibleEvents: events, newEventCount: 0 }
      : {
          visibleEvents: events.slice(freezeIndex),
          newEventCount: freezeIndex,
        };
  }, [follow, followedEvents, events, isFrozen, freezePoint]);

  // Unfreeze handler - show new events and scroll to top
  const handleUnfreeze = useCallback(() => {
    setIsFrozen(false);
    setFreezePoint(null);
    requestAnimationFrame(() => {
      virtuosoRef.current?.scrollToIndex({
        index: 0,
        align: "start",
        behavior: "smooth",
      });
    });
  }, [virtuosoRef]);

  // Keyboard selection (issue #21): ↑/↓ walk the visible events, and Enter,
  // `i` and `c` act on the selected one.
  const { copy: copyText } = useCopy();
  const [jsonEvent, setJsonEvent] = useState<NostrEvent | null>(null);
  const selection = useKeyboardSelection({
    items: visibleEvents,
    getId: (event) => event.id,
    label: "Event",
    scrollToIndex: (index) =>
      virtuosoRef.current?.scrollIntoView({ index, behavior: "auto" }),
    onOpen: (event) =>
      addWindow("open", {
        pointer: isAddressableKind(event.kind)
          ? {
              kind: event.kind,
              pubkey: event.pubkey,
              identifier: getTagValues(event, "d")[0] || "",
            }
          : { id: event.id },
      }),
  });
  const selectedEvent = selection.selectedItem;

  useWindowKeyActions({
    ...selection.actions,
    info: () => {
      if (selectedEvent) setJsonEvent(selectedEvent);
      else setShowQuery((shown) => !shown);
    },
    copy: () => {
      if (!selectedEvent) return false;
      void copyText(encodeEventId(selectedEvent));
      toast.success("Event ID copied");
    },
    refresh: () => {
      selection.select(null);
      setRefreshNonce((n) => n + 1);
    },
  });

  /**
   * Export events to JSONL format with chunked processing for large datasets
   * Uses Share API on mobile for reliable file sharing, falls back to download on desktop
   * Handles tens of thousands of events without blocking the UI
   */
  const handleExport = useCallback(async () => {
    if (!exportFilename.trim()) return;

    setIsExporting(true);
    setExportProgress(0);

    try {
      const sanitized = sanitizeFilename(exportFilename);
      const filename = `${sanitized}.jsonl`;
      const CHUNK_SIZE = 1000; // Process 1000 events at a time
      const shouldChunk = exportableEvents.length > CHUNK_SIZE;

      // Build JSONL content with chunked processing for large datasets
      let content: string;

      if (shouldChunk) {
        // Chunked processing for large datasets
        const chunks: string[] = [];

        for (let i = 0; i < exportableEvents.length; i += CHUNK_SIZE) {
          // Yield to browser to prevent UI blocking
          await new Promise((resolve) => setTimeout(resolve, 0));

          const chunk = exportableEvents.slice(i, i + CHUNK_SIZE);
          const jsonlChunk = chunk.map((e) => JSON.stringify(e)).join("\n");
          chunks.push(jsonlChunk);

          // Update progress
          setExportProgress(
            Math.round(((i + chunk.length) / exportableEvents.length) * 100),
          );
        }

        // Join chunks with newlines between them
        content = chunks.join("\n");
      } else {
        // Direct processing for small datasets
        content = exportableEvents.map((e) => JSON.stringify(e)).join("\n");
      }

      // Create File object (required for Share API)
      const file = new File([content], filename, {
        type: "application/jsonl",
      });

      // Try Share API first (mobile-friendly, native UX)
      if (
        typeof navigator.share === "function" &&
        typeof navigator.canShare === "function"
      ) {
        try {
          // Check if we can actually share files
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({
              files: [file],
              title: "Export Nostr Events",
              text: `${exportableEvents.length} event${exportableEvents.length !== 1 ? "s" : ""}`,
            });

            // Success! Close dialog
            setExportProgress(100);
            setIsExporting(false);
            setExportProgress(0);
            setShowExportDialog(false);
            return;
          }
        } catch (err) {
          // User cancelled share dialog (AbortError) - just close silently
          if (err instanceof Error && err.name === "AbortError") {
            setIsExporting(false);
            setExportProgress(0);
            setShowExportDialog(false);
            return;
          }
          // Other errors - fall through to traditional download
          console.warn("Share API failed, falling back to download:", err);
        }
      }

      // Fallback: save as a file (desktop browsers, and the Android app,
      // whose WebView ignores blob downloads — saveBlob uses the system picker)
      const blob = new Blob([content], { type: "application/jsonl" });
      if ((await saveBlob(blob, filename)) === "cancelled") {
        setIsExporting(false);
        setExportProgress(0);
        return;
      }

      setExportProgress(100);
    } catch (error) {
      console.error("Export failed:", error);
      // Keep dialog open on error so user can retry
      setIsExporting(false);
      setExportProgress(0);
      return;
    }

    // Close dialog on success
    setIsExporting(false);
    setExportProgress(0);
    setShowExportDialog(false);
  }, [exportableEvents, exportFilename]);

  const handleValidateToggle = () => {
    const next = !validateEvents;
    setValidateEvents(next);

    // Persist with the window, like the view mode (not available in pop-out).
    const windowState = state.windows[windowId];
    if (!windowState) return;
    updateWindow(windowId, {
      ...windowState,
      props: { ...windowState.props, validate: next },
    });
  };

  const handleViewModeUpdate = () => {
    const newViewMode = viewMode == "compact" ? "list" : "compact";
    setViewMode(newViewMode);

    // Update global state if window exists (not available in pop-out mode)
    const windowState = state.windows[windowId];
    if (!windowState) return;

    let { commandString } = windowState;

    if (commandString && commandString.indexOf("--view") > -1) {
      if (newViewMode == "list") {
        commandString = commandString.replace("--view compact", "--view list");
      } else {
        commandString = commandString.replace("--view list", "--view compact");
      }
    }

    updateWindow(windowId, {
      ...windowState,
      commandString,
      props: {
        ...windowState.props,
        view: newViewMode,
      },
    });
  };

  return (
    <div className="h-full w-full flex flex-col bg-background text-foreground">
      {/* Compact Header */}
      <div className="border-b border-border px-4 py-2 font-mono text-xs flex items-center justify-between">
        {/* Left: Status Indicator */}
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="flex items-center gap-2 cursor-help">
              <Radio
                className={`size-3 ${getStatusColor(overallState.status)} ${
                  shouldAnimate(overallState.status) ? "animate-pulse" : ""
                }`}
              />
              <span
                className={`${getStatusColor(overallState.status)} font-semibold`}
              >
                {getStatusText(overallState)}
              </span>
            </div>
          </TooltipTrigger>
          <TooltipContent className="bg-popover text-popover-foreground border border-border shadow-md">
            <p>{getStatusTooltip(overallState)}</p>
          </TooltipContent>
        </Tooltip>

        {/* Right: Stats */}
        <div className="flex items-center gap-3">
          {/* Event Count (Dropdown) */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
                aria-label={`${exportableEvents.length} event${exportableEvents.length !== 1 ? "s" : ""}, click for export options`}
              >
                <FileText className="size-3" />
                <span>{exportableEvents.length}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() => {
                  setExportFilename(title);
                  setShowExportDialog(true);
                }}
                disabled={exportableEvents.length === 0}
              >
                <Download className="size-3 mr-2" />
                Export to JSONL
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Relay Count (Dropdown) */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors">
                <Wifi className="size-3" />
                <span>
                  {overallState.connectedCount}/{overallState.totalRelays}
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-96 max-h-96 overflow-y-auto"
            >
              {/* Header: Relay Selection Strategy */}
              <div className="px-3 py-2 border-b border-border">
                <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                  {relays ? (
                    // Explicit relays
                    <>
                      <LinkIcon className="size-3 text-muted-foreground/60" />
                      <span>Explicit Relays ({finalRelays.length})</span>
                    </>
                  ) : reasoning && reasoning.some((r) => !r.isFallback) ? (
                    // NIP-65 Outbox
                    <>
                      <Sparkles className="size-3 text-muted-foreground/60" />
                      <span>
                        <button
                          className="text-accent underline decoration-dotted cursor-crosshair"
                          onClick={(e) => {
                            e.stopPropagation();
                            addWindow("nip", { number: "65" });
                          }}
                        >
                          NIP-65 Outbox
                        </button>{" "}
                        ({finalRelays.length} relays)
                      </span>
                    </>
                  ) : (
                    // Fallback relays
                    <>
                      <Inbox className="size-3 text-muted-foreground/60" />
                      <span>Fallback Relays ({finalRelays.length})</span>
                    </>
                  )}
                </div>
              </div>

              {(() => {
                // Group relays by connection status
                // Use normalizedRelays for lookups to match RelayStateManager's keys
                const onlineRelays: string[] = [];
                const disconnectedRelays: string[] = [];

                normalizedRelays.forEach((url) => {
                  const globalState = relayStates[url];
                  const isConnected =
                    globalState?.connectionState === "connected";

                  if (isConnected) {
                    onlineRelays.push(url);
                  } else {
                    disconnectedRelays.push(url);
                  }
                });

                const renderRelay = (url: string) => {
                  const globalState = relayStates[url];
                  const reqState = reqRelayStates.get(url);
                  const connIcon = getConnectionIcon(globalState);
                  const authIcon = getAuthIcon(globalState);

                  // Find NIP-65 info for this relay (if using outbox)
                  const nip65Info = reasoning?.find((r) => r.relay === url);

                  // Build comprehensive tooltip content
                  const tooltipContent = (
                    <div className="space-y-3 text-xs p-1">
                      <div className="font-mono font-bold border-b border-border pb-2 mb-2 break-all text-primary">
                        {url}
                      </div>
                      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                        <div className="space-y-0.5">
                          <div className="text-[10px] uppercase font-bold text-muted-foreground tracking-tight">
                            Connection
                          </div>
                          <div className="flex items-center gap-1.5 font-medium">
                            <span className="shrink-0">{connIcon.icon}</span>
                            <span>{connIcon.label}</span>
                          </div>
                        </div>

                        <div className="space-y-0.5">
                          <div className="text-[10px] uppercase font-bold text-muted-foreground tracking-tight">
                            Authentication
                          </div>
                          <div className="flex items-center gap-1.5 font-medium">
                            <span className="shrink-0">{authIcon.icon}</span>
                            <span>{authIcon.label}</span>
                          </div>
                        </div>

                        {reqState && (
                          <>
                            <div className="space-y-0.5">
                              <div className="text-[10px] uppercase font-bold text-muted-foreground tracking-tight">
                                Subscription
                              </div>
                              <div className="font-medium capitalize">
                                {reqState.subscriptionState}
                              </div>
                            </div>

                            <div className="space-y-0.5">
                              <div className="text-[10px] uppercase font-bold text-muted-foreground tracking-tight">
                                Events
                              </div>
                              <div className="flex items-center gap-1.5 font-medium">
                                <FileText className="size-3 text-muted-foreground" />
                                <span>{reqState.eventCount} received</span>
                              </div>
                            </div>
                          </>
                        )}

                        {nip65Info && (
                          <>
                            {nip65Info.readers.length > 0 && (
                              <div className="space-y-0.5">
                                <div className="text-[10px] uppercase font-bold text-muted-foreground tracking-tight">
                                  Inbox (Read)
                                </div>
                                <div className="font-medium">
                                  {nip65Info.readers.length} reader
                                  {nip65Info.readers.length !== 1 ? "s" : ""}
                                </div>
                              </div>
                            )}
                            {nip65Info.writers.length > 0 && (
                              <div className="space-y-0.5">
                                <div className="text-[10px] uppercase font-bold text-muted-foreground tracking-tight">
                                  Outbox (Write)
                                </div>
                                <div className="font-medium">
                                  {nip65Info.writers.length} writer
                                  {nip65Info.writers.length !== 1 ? "s" : ""}
                                </div>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );

                  return (
                    <Tooltip key={url}>
                      <TooltipTrigger asChild>
                        <div className="flex items-center gap-2 text-xs py-1 px-3 hover:bg-accent/5 cursor-default">
                          {/* Relay URL */}
                          <RelayLink
                            url={url}
                            showInboxOutbox={false}
                            className="flex-1 min-w-0 truncate font-mono text-foreground/80"
                          />

                          {/* Right side: compact status icons */}
                          <div className="flex items-center gap-1.5 flex-shrink-0">
                            {/* NIP-65 write/read counts */}
                            {nip65Info && nip65Info.writers.length > 0 && (
                              <div
                                className="flex items-center gap-0.5 text-[10px] text-muted-foreground"
                                title="outbox / write"
                              >
                                <Send className="size-2.5" />
                                <span>{nip65Info.writers.length}</span>
                              </div>
                            )}
                            {nip65Info && nip65Info.readers.length > 0 && (
                              <div
                                className="flex items-center gap-0.5 text-[10px] text-muted-foreground"
                                title="inbox / read"
                              >
                                <Inbox className="size-2.5" />
                                <span>{nip65Info.readers.length}</span>
                              </div>
                            )}

                            {/* Event count badge */}
                            {reqState && reqState.eventCount > 0 && (
                              <div className="flex items-center gap-1 text-[10px] text-muted-foreground font-medium">
                                <FileText className="size-2.5" />
                                <span>{reqState.eventCount}</span>
                              </div>
                            )}

                            {/* EOSE status */}
                            {reqState && (
                              <>
                                {reqState.subscriptionState === "eose" ? (
                                  <Check className="size-3 text-green-600/70" />
                                ) : (
                                  (reqState.subscriptionState === "receiving" ||
                                    reqState.subscriptionState ===
                                      "waiting") && (
                                    <Loader2 className="size-3 text-muted-foreground/40 animate-spin" />
                                  )
                                )}
                              </>
                            )}

                            {/* Auth icon (always visible) */}
                            <div>{authIcon.icon}</div>

                            {/* Connection icon (always visible) */}
                            <div>{connIcon.icon}</div>
                          </div>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent
                        side="left"
                        className="max-w-xs bg-popover text-popover-foreground border border-border shadow-md"
                      >
                        {tooltipContent}
                      </TooltipContent>
                    </Tooltip>
                  );
                };

                return (
                  <>
                    {/* Online Section */}
                    {onlineRelays.length > 0 && (
                      <div className="py-2">
                        <div className="px-3 pb-1 text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">
                          Online ({onlineRelays.length})
                        </div>
                        {onlineRelays.map(renderRelay)}
                      </div>
                    )}

                    {/* Disconnected Section */}
                    {disconnectedRelays.length > 0 && (
                      <div className="py-2 border-t border-border">
                        <div className="px-3 pb-1 text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">
                          Disconnected ({disconnectedRelays.length})
                        </div>
                        {disconnectedRelays.map(renderRelay)}
                      </div>
                    )}

                    {/*
                      Blocked Section. These relays are NOT in the counts above:
                      they were never queried. Shown so a thin result set has a
                      visible cause — the alternative is a query that quietly
                      skips the relays its own contacts publish to.
                    */}
                    {blockedRelays.length > 0 && (
                      <div className="py-2 border-t border-border">
                        <div className="px-3 pb-1 flex items-center gap-1.5">
                          <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">
                            Blocked ({blockedRelays.length})
                          </span>
                          <button
                            className="text-[10px] text-accent underline decoration-dotted cursor-crosshair"
                            onClick={(e) => {
                              e.stopPropagation();
                              addWindow("kind", { number: 10006 });
                            }}
                          >
                            kind 10006
                          </button>
                        </div>
                        {blockedRelays.map(({ relay, writers, readers }) => (
                          <div
                            key={relay}
                            className="px-3 py-1 flex items-center gap-2 min-w-0 opacity-60"
                          >
                            <div className="min-w-0 flex-1 overflow-hidden">
                              <RelayLink url={relay} showInboxOutbox={false} />
                            </div>
                            {writers.length > 0 && (
                              <Label size="sm">
                                {writers.length} writer
                                {writers.length !== 1 ? "s" : ""}
                              </Label>
                            )}
                            {readers.length > 0 && (
                              <Label size="sm">
                                {readers.length} reader
                                {readers.length !== 1 ? "s" : ""}
                              </Label>
                            )}
                          </div>
                        ))}
                        <div className="px-3 pt-1 text-[10px] text-muted-foreground">
                          Excluded from this query.
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Query (Clickable) */}
          <button
            onClick={() => setShowQuery(!showQuery)}
            className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
          >
            {showQuery ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )}
            <FilterIcon className="size-3" />
          </button>

          {/* Validation (Clickable) */}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={handleValidateToggle}
                aria-pressed={validateEvents}
                aria-label={
                  validateEvents
                    ? `Event validation on, ${invalidCount} invalid. Click to turn off`
                    : `Event validation off, ${invalidCount} invalid. Click to turn on`
                }
                className={`flex items-center gap-1 transition-colors ${
                  invalidCount > 0
                    ? "text-destructive hover:text-destructive/80"
                    : validateEvents
                      ? "text-muted-foreground hover:text-foreground"
                      : "text-warning hover:text-warning/80"
                }`}
              >
                {!validateEvents ? (
                  <ShieldOff className="size-3" />
                ) : invalidCount > 0 ? (
                  <ShieldAlert className="size-3" />
                ) : (
                  <ShieldCheck className="size-3" />
                )}
                {invalidCount > 0 && <span>{invalidCount}</span>}
              </button>
            </TooltipTrigger>
            <TooltipContent className="bg-popover text-popover-foreground border border-border shadow-md">
              <p>
                {validateEvents
                  ? invalidCount > 0
                    ? `Validation on — ${invalidCount} invalid event${invalidCount !== 1 ? "s" : ""} held back and marked`
                    : "Validation on — every event's id and signature checked"
                  : "Validation off — invalid events are rendered, with a warning"}
              </p>
            </TooltipContent>
          </Tooltip>

          {/* ViewMode (Clickeable) */}
          <button
            onClick={() => {
              handleViewModeUpdate();
            }}
            className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
            aria-label={`click for ${viewMode == "list" ? "compact" : "list"} view`}
            title={
              viewMode == "list"
                ? "Click to compact view"
                : "Click to list view"
            }
          >
            {viewMode == "list" && <List className="size-3" />}
            {viewMode == "compact" && <GalleryVertical className="size-3" />}
          </button>
        </div>
      </div>

      {/* Expandable Query */}
      {showQuery && (
        <QueryDropdown
          filter={resolvedFilter}
          nip05Authors={nip05Authors}
          nip05PTags={nip05PTags}
          domainAuthors={domainAuthors}
          domainPTags={domainPTags}
          relayFilterMap={stableRelayFilterMap}
          relayReasoning={reasoning}
        />
      )}

      {/* Error Display */}
      {error && (
        <div className="border-b border-border px-4 py-2 bg-destructive/10">
          <span className="text-xs font-mono text-destructive">
            Error: {error.message}
          </span>
        </div>
      )}

      {/* Account Required Error */}
      {needsAccount && !accountPubkey && (
        <div className="flex flex-col items-center justify-center h-full gap-4 p-8 text-center">
          <div className="text-muted-foreground">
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

      {/* Relays that refused the REQ until the reader authenticates: their
          events are missing, whatever the others returned. Outside the
          scroller, so it stays put while the results scroll. */}
      {(!needsAccount || accountPubkey) && authRefusedRelays.length > 0 && (
        <ReqAuthNotice
          relays={authRefusedRelays}
          allRefused={authRefusedRelays.length === reqRelayStates.size}
          empty={eoseReceived && events.length === 0}
        />
      )}

      {/* Results */}
      {(!needsAccount || accountPubkey) && (
        <div
          className="flex-1 overflow-y-auto relative"
          onKeyDown={handleFeedKeyDown}
        >
          {/* Floating "New Events" Button (hidden in follow mode) */}
          {isFrozen && newEventCount > 0 && !follow && (
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10">
              <Button
                onClick={handleUnfreeze}
                className="shadow-lg bg-accent text-accent-foreground opacity-100 hover:bg-accent"
                size="sm"
              >
                <ChevronUp className="size-4" />
                {newEventCount} new event{newEventCount !== 1 ? "s" : ""}
              </Button>
            </div>
          )}

          {/* An alias resolved to nothing, so no REQ was sent (see
              `aliasResolvedEmpty`) — say so instead of spinning forever. */}
          {aliasResolvedEmpty && (
            <div className="text-center text-muted-foreground font-mono text-sm p-4">
              Waiting for your contact list — no query sent yet
            </div>
          )}

          {/* Loading: Before EOSE received */}
          {!aliasResolvedEmpty &&
            loading &&
            events.length === 0 &&
            !eoseReceived && (
              <div className="p-4">
                <TimelineSkeleton count={5} />
              </div>
            )}

          {/* EOSE received, no events, not streaming. Not when a relay
              refused: "nothing matched" is not what it said. */}
          {eoseReceived &&
            events.length === 0 &&
            !stream &&
            !error &&
            authRefusedRelays.length === 0 && (
              <div className="text-center text-muted-foreground font-mono text-sm p-4">
                No events found matching filter
              </div>
            )}

          {/* EOSE received, no events, streaming (live mode) */}
          {eoseReceived && events.length === 0 && stream && (
            <div className="text-center text-muted-foreground font-mono text-sm p-4">
              Listening for new events...
            </div>
          )}

          {visibleEvents.length > 0 && (
            <Virtuoso
              ref={virtuosoRef}
              style={{ height: "100%" }}
              data={visibleEvents}
              computeItemKey={(_index, item) => item.id}
              itemContent={(_index, event) => {
                const row =
                  viewMode === "compact" ? (
                    <MemoizedCompactEventRow event={event} />
                  ) : (
                    <MemoizedFeedEvent event={event} />
                  );

                // Cached on the event, so this is a property read per row.
                const validity = getEventValidity(event);

                // Validation on: never hand an unauthenticated event to a
                // renderer. Off: render it, but keep saying what it is.
                const content = validity.valid ? (
                  row
                ) : validateEvents ? (
                  <MemoizedInvalidEventRow
                    event={event}
                    reason={validity.reason}
                  />
                ) : (
                  <>
                    <InvalidEventNotice reason={validity.reason} />
                    {row}
                  </>
                );

                // The keyboard selection: marked on a wrapper, so no row
                // renderer has to know about it.
                return selection.isSelected(event.id) ? (
                  <div {...selectedItemProps(true)}>{content}</div>
                ) : (
                  content
                );
              }}
            />
          )}
        </div>
      )}

      <KeyboardSelectionStatus status={selection.status} />

      {/* `i` on a selected event */}
      {jsonEvent && (
        <EventJsonDialog
          event={jsonEvent}
          open
          onOpenChange={(open) => {
            if (!open) setJsonEvent(null);
          }}
        />
      )}

      {/* Export Dialog */}
      <Dialog open={showExportDialog} onOpenChange={setShowExportDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Export Events to JSONL</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="text-sm text-muted-foreground">
              {isExporting ? (
                <>
                  Exporting{" "}
                  <span className="font-semibold">
                    {exportableEvents.length}
                  </span>{" "}
                  event
                  {exportableEvents.length !== 1 ? "s" : ""}...
                </>
              ) : (
                <>
                  Export{" "}
                  <span className="font-semibold">
                    {exportableEvents.length}
                  </span>{" "}
                  event{exportableEvents.length !== 1 ? "s" : ""} as JSONL
                  (newline-delimited JSON).
                </>
              )}
            </div>
            {isExporting && exportableEvents.length > 1000 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Processing events...</span>
                  <span>{exportProgress}%</span>
                </div>
                <Progress value={exportProgress} className="h-2" />
              </div>
            )}
            <div className="space-y-2">
              <label htmlFor="filename" className="text-sm font-medium">
                Filename
              </label>
              <Input
                id="filename"
                autoFocus
                value={exportFilename}
                onChange={(e) => setExportFilename(e.target.value)}
                placeholder="Enter filename"
                disabled={isExporting}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    exportFilename.trim() &&
                    !isExporting
                  ) {
                    handleExport();
                  }
                }}
              />
              <div className="text-xs text-muted-foreground">
                .jsonl extension will be added automatically
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowExportDialog(false)}
              disabled={isExporting}
            >
              Cancel
            </Button>
            <Button
              onClick={handleExport}
              disabled={!exportFilename.trim() || isExporting}
            >
              {isExporting ? (
                <>
                  <Loader2 className="size-4 mr-2 animate-spin" />
                  Exporting...
                </>
              ) : (
                <>
                  <Download className="size-4 mr-2" />
                  Export
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
