import { useState } from "react";
import type { EventPointer, AddressPointer } from "nostr-tools/nip19";
import { useNostrEventState } from "@/hooks/useNostrEvent";
import { useRelaysAskingForAuth } from "@/hooks/useRelaysAskingForAuth";
import { RelayAuthRequired } from "./chat/RelayLoadNotice";
import { DetailKindRenderer } from "./nostr/kinds";
import { EventErrorBoundary } from "./EventErrorBoundary";
import { EventJsonDialog } from "./EventJsonDialog";
import { RelayLink } from "./nostr/RelayLink";
import { EventDetailSkeleton } from "@/components/ui/skeleton";
import { Copy, CopyCheck, FileJson, SearchX, Wifi } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { nip19 } from "nostr-tools";
import { useCopy } from "../hooks/useCopy";
import { getSeenRelays } from "applesauce-core/helpers/relays";
import { getTagValue } from "applesauce-core/helpers";
import { useRelayState } from "@/hooks/useRelayState";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import { encodeEventId } from "@/lib/event-id";
import { toast } from "sonner";
import { getConnectionIcon, getAuthIcon } from "@/lib/relay-status-utils";

const NO_RELAYS: string[] = [];

export interface EventDetailViewerProps {
  pointer: EventPointer | AddressPointer;
}

/**
 * EventDetailViewer - Detailed view for a single event
 * Shows compact metadata header and rendered content
 */
export function EventDetailViewer({ pointer }: EventDetailViewerProps) {
  // The relays the pointer itself names are where the event is most likely
  // to be; if they are holding reads back for authentication, that — not
  // "the event does not exist" — is the likely reason it is missing.
  const { asking: askingForAuth, authenticated } = useRelaysAskingForAuth(
    pointer.relays ?? NO_RELAYS,
  );
  // Authenticating to one of them asks again: the load that was refused has
  // already finished and has nothing left to replay.
  const { event, status } = useNostrEventState(
    pointer,
    undefined,
    authenticated.join(" "),
  );
  const [showJson, setShowJson] = useState(false);
  const { copy: copyBech32, copied: copiedBech32 } = useCopy();
  const { relays: relayStates } = useRelayState();

  // Per-window keys (issue #21): i shows this event's JSON, c copies its id.
  // Registered before the loading return; both wait for the event.
  useWindowKeyActions({
    info: () => {
      if (!event) return false;
      setShowJson((shown) => !shown);
    },
    copy: () => {
      if (!event) return false;
      void copyBech32(encodeEventId(event));
      toast.success("Event ID copied");
    },
  });

  if (!event) {
    return (
      <div className="flex flex-col h-full p-8 gap-4">
        {/* Every relay asked has answered and none had it. Without this the
            skeleton below was the final state for an event no relay holds. */}
        {status === "not-found" && (
          <div className="flex flex-col items-center gap-2 text-center text-muted-foreground">
            <SearchX className="size-8" />
            <p className="text-sm font-semibold">Event not found</p>
            <p className="text-xs font-mono break-all opacity-70">
              {"id" in pointer
                ? pointer.id
                : `${pointer.kind}:${pointer.pubkey}:${pointer.identifier}`}
            </p>
            <p className="text-xs">
              {askingForAuth.length === 0
                ? "None of the relays asked had it. It may have been deleted, or live on relays this client does not know about."
                : "None of the relays that answered had it."}
            </p>
          </div>
        )}
        {askingForAuth.length > 0 && (
          <div
            role="status"
            className="border px-3 py-2 text-xs text-muted-foreground"
          >
            <p>
              {status === "not-found"
                ? "Relays named in the link want authentication and may hold it:"
                : "Relays named in the link want authentication:"}
            </p>
            <ul>
              {askingForAuth.map((url) => (
                <li key={url} className="flex flex-wrap items-center gap-1">
                  <RelayLink url={url} showInboxOutbox={false} />
                  <span>
                    <RelayAuthRequired url={url} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {status === "loading" && <EventDetailSkeleton />}
      </div>
    );
  }

  // Get relays this event was seen on using applesauce
  const seenRelaysSet = getSeenRelays(event);
  const relays = seenRelaysSet ? Array.from(seenRelaysSet) : undefined;

  // Generate nevent/naddr bech32 ID for display (always use nevent, not note)
  const bech32Id =
    "id" in pointer
      ? nip19.neventEncode({
          id: event.id,
          relays: relays,
          author: event.pubkey,
          kind: event.kind,
        })
      : nip19.naddrEncode({
          kind: event.kind,
          pubkey: event.pubkey,
          identifier: getTagValue(event, "d") || "",
          relays: relays,
        });

  // Get relay state for each relay
  const relayStatesForEvent = relays
    ? relays.map((url) => ({
        url,
        state: relayStates[url],
      }))
    : [];
  const connectedCount = relayStatesForEvent.filter(
    (r) => r.state?.connectionState === "connected",
  ).length;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Compact Header - Single Line */}
      <div className="border-b border-border px-4 py-2 font-mono text-xs flex items-center justify-between gap-3">
        {/* Left: Event ID */}
        <button
          onClick={() => copyBech32(bech32Id)}
          className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors truncate min-w-0"
          title={bech32Id}
          aria-label="Copy event ID"
        >
          {copiedBech32 ? (
            <CopyCheck className="size-3 flex-shrink-0" />
          ) : (
            <Copy className="size-3 flex-shrink-0" />
          )}
          <code className="truncate">
            {bech32Id.slice(0, 16)}...{bech32Id.slice(-8)}
          </code>
        </button>

        {/* Right: Relay Count and JSON Toggle */}
        <div className="flex items-center gap-3 flex-shrink-0">
          {/* Relay Dropdown */}
          {relays && relays.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
                  aria-label={`Event seen on ${relays.length} relay${relays.length !== 1 ? "s" : ""}`}
                >
                  <Wifi className="size-3" />
                  <span>
                    {connectedCount}/{relays.length}
                  </span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-80">
                {relayStatesForEvent.map(({ url, state }) => {
                  const connIcon = getConnectionIcon(state);
                  const authIcon = getAuthIcon(state);

                  return (
                    <DropdownMenuItem
                      key={url}
                      className="flex items-center justify-between gap-2"
                    >
                      <RelayLink
                        url={url}
                        showInboxOutbox={false}
                        className="flex-1 min-w-0 hover:bg-transparent"
                        iconClassname="size-3"
                        urlClassname="text-xs"
                      />
                      <div
                        className="flex items-center gap-1.5 flex-shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {authIcon && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <div className="cursor-help">{authIcon.icon}</div>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p>{authIcon.label}</p>
                            </TooltipContent>
                          </Tooltip>
                        )}

                        <Tooltip>
                          <TooltipTrigger asChild>
                            <div className="cursor-help">{connIcon.icon}</div>
                          </TooltipTrigger>
                          <TooltipContent>
                            <p>{connIcon.label}</p>
                          </TooltipContent>
                        </Tooltip>
                      </div>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* JSON Toggle */}
          <button
            onClick={() => setShowJson(!showJson)}
            className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
            aria-label="View raw JSON"
          >
            <FileJson className="size-3" />
          </button>
        </div>
      </div>

      {/* Rendered Content - Focus Here */}
      <div className="flex-1 overflow-y-auto">
        <EventErrorBoundary event={event}>
          <DetailKindRenderer event={event} />
        </EventErrorBoundary>
      </div>

      {/* JSON Viewer Dialog */}
      <EventJsonDialog
        event={event}
        open={showJson}
        onOpenChange={setShowJson}
      />
    </div>
  );
}
