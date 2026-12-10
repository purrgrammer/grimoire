import { useProfile } from "@/hooks/useProfile";
import { UserName } from "./nostr/UserName";
import Nip05 from "./nostr/nip05";
import { ProfileCardSkeleton } from "@/components/ui/skeleton";
import {
  Copy,
  CopyCheck,
  User as UserIcon,
  Inbox,
  Send,
  Wifi,
  HardDrive,
} from "lucide-react";
import { kinds, nip19 } from "nostr-tools";
import { useEventStore, use$ } from "applesauce-react/hooks";
import { getInboxes, getOutboxes } from "applesauce-core/helpers/mailboxes";
import { useCopy } from "../hooks/useCopy";
import { RichText } from "./nostr/RichText";
import { RelayLink } from "./nostr/RelayLink";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { useRelayState } from "@/hooks/useRelayState";
import { getConnectionIcon, getAuthIcon } from "@/lib/relay-status-utils";
import { addressLoader } from "@/services/loaders";
import { relayListCache } from "@/services/relay-list-cache";
import { useEffect, useState } from "react";
import type { Subscription } from "rxjs";
import { useGrimoire } from "@/core/state";
import { FollowButton } from "./nostr/FollowButton";
import { USER_SERVER_LIST_KIND, getServersFromEvent } from "@/services/blossom";
import { PAYMENT_TARGETS_KIND } from "@/constants/kinds";
import { getPaytoTargets, mergeProfilePayments } from "@/lib/payto";
import { getAvatarShape } from "@/lib/avatar-shape";
import { PaymentTargetList } from "./nostr/PaymentTarget";
import blossomServerCache from "@/services/blossom-server-cache";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import { EventJsonDialog } from "./EventJsonDialog";
import { toast } from "sonner";
import { safeHref } from "@/lib/safe-url";

export interface ProfileViewerProps {
  pubkey: string;
}

/**
 * ProfileViewer - Detailed view for a user profile
 * Shows profile metadata, inbox/outbox relays, and raw JSON
 */
export function ProfileViewer({ pubkey }: ProfileViewerProps) {
  const { state, addWindow } = useGrimoire();
  const accountPubkey = state.activeAccount?.pubkey;

  // Resolve $me alias
  const resolvedPubkey = pubkey === "$me" ? accountPubkey : pubkey;

  const profile = useProfile(resolvedPubkey);
  const eventStore = useEventStore();
  const { copy, copied } = useCopy();
  const { relays: relayStates } = useRelayState();

  // Fetch fresh relay list from network only if not cached or stale
  useEffect(() => {
    let subscription: Subscription | null = null;
    if (!resolvedPubkey) return;

    // Check if we have a valid cached relay list
    relayListCache.has(resolvedPubkey).then(async (hasCached) => {
      if (hasCached) {
        console.debug(
          `[ProfileViewer] Using cached relay list for ${resolvedPubkey.slice(0, 8)}`,
        );

        // Load cached event into EventStore so UI can display it
        const cached = await relayListCache.get(resolvedPubkey);
        if (cached?.event) {
          eventStore.add(cached.event);
          console.debug(
            `[ProfileViewer] Loaded cached relay list into EventStore for ${resolvedPubkey.slice(0, 8)}`,
          );
        }
        return;
      }

      // No cached or stale - fetch fresh from network
      console.debug(
        `[ProfileViewer] Fetching fresh relay list for ${resolvedPubkey.slice(0, 8)}`,
      );
      subscription = addressLoader({
        kind: kinds.RelayList,
        pubkey: resolvedPubkey,
        identifier: "",
      }).subscribe({
        error: (err) => {
          console.debug(
            `[ProfileViewer] Failed to fetch relay list for ${resolvedPubkey.slice(0, 8)}:`,
            err,
          );
        },
      });
    });

    return () => {
      if (subscription) {
        subscription.unsubscribe();
      }
    };
  }, [resolvedPubkey, eventStore]);

  // Get mailbox relays (kind 10002) - will update when fresh data arrives
  const mailboxEvent = use$(
    () =>
      resolvedPubkey
        ? eventStore.replaceable(kinds.RelayList, resolvedPubkey, "")
        : undefined,
    [eventStore, resolvedPubkey],
  );
  const inboxRelays =
    mailboxEvent && mailboxEvent.tags ? getInboxes(mailboxEvent) : [];
  const outboxRelays =
    mailboxEvent && mailboxEvent.tags ? getOutboxes(mailboxEvent) : [];

  // Get profile metadata event (kind 0)
  const profileEvent = use$(
    () =>
      resolvedPubkey
        ? eventStore.replaceable(0, resolvedPubkey, "")
        : undefined,
    [eventStore, resolvedPubkey],
  );

  // Fetch payment targets (kind 10133, NIP-A3) from the author's own write
  // relays. `createAddressLoader` has no outbox step — cache, pointer relay
  // hints, `extraRelays`, lookup relays — and its `extraRelays` are indexers
  // plus the content fallback, neither of which carries a kind 10133. Without
  // the hint a profile's payment targets simply never resolve; the pointer's
  // `relays` is the only place NIP-65 routing can enter.
  //
  // A string, not the array, so the effect refires exactly once when the
  // mailbox event arrives rather than on every render.
  const outboxKey = outboxRelays.join(",");

  useEffect(() => {
    if (!resolvedPubkey) return;

    const relays = outboxKey ? outboxKey.split(",") : undefined;

    const subscription = addressLoader({
      kind: PAYMENT_TARGETS_KIND,
      pubkey: resolvedPubkey,
      identifier: "",
      relays,
    }).subscribe({
      error: (err) => {
        console.debug(
          `[ProfileViewer] Failed to fetch payment targets for ${resolvedPubkey.slice(0, 8)}:`,
          err,
        );
      },
    });

    return () => subscription.unsubscribe();
  }, [resolvedPubkey, outboxKey]);

  const paymentTargetsEvent = use$(
    () =>
      resolvedPubkey
        ? eventStore.replaceable(PAYMENT_TARGETS_KIND, resolvedPubkey, "")
        : undefined,
    [eventStore, resolvedPubkey],
  );
  const paymentTargets = paymentTargetsEvent
    ? getPaytoTargets(paymentTargetsEvent)
    : [];
  const payments = mergeProfilePayments(paymentTargets, profile);

  // Blossom server list (kind 10063). The store is authoritative; the Dexie
  // cache only fills in until the event is in the store, and is keyed on the
  // pubkey it was read for so a slow read can neither overwrite fresher store
  // data nor land on a different profile.
  const blossomEvent = use$(
    () =>
      resolvedPubkey
        ? eventStore.replaceable(USER_SERVER_LIST_KIND, resolvedPubkey, "")
        : undefined,
    [eventStore, resolvedPubkey],
  );
  const [cachedBlossom, setCachedBlossom] = useState<{
    pubkey: string;
    servers: string[];
  } | null>(null);
  const blossomServers = blossomEvent
    ? getServersFromEvent(blossomEvent)
    : cachedBlossom && cachedBlossom.pubkey === resolvedPubkey
      ? cachedBlossom.servers
      : [];

  useEffect(() => {
    if (blossomEvent) blossomServerCache.set(blossomEvent);
  }, [blossomEvent]);

  useEffect(() => {
    if (!resolvedPubkey) return;
    let cancelled = false;

    // First, check cache for instant display
    blossomServerCache.getServers(resolvedPubkey).then((cachedServers) => {
      if (!cancelled && cachedServers && cachedServers.length > 0) {
        setCachedBlossom({ pubkey: resolvedPubkey, servers: cachedServers });
      }
    });

    // Also fetch from network to get latest data, from the author's own write
    // relays — same reason as the payment targets above: the loader has no
    // outbox step, and a kind 10063 does not live on an indexer.
    const networkSubscription = addressLoader({
      kind: USER_SERVER_LIST_KIND,
      pubkey: resolvedPubkey,
      identifier: "",
      relays: outboxKey ? outboxKey.split(",") : undefined,
    }).subscribe();

    return () => {
      cancelled = true;
      networkSubscription.unsubscribe();
    };
  }, [resolvedPubkey, outboxKey]);

  // Combine all relays (inbox + outbox) for nprofile
  const allRelays = [...new Set([...inboxRelays, ...outboxRelays])];

  // Calculate connection count for relay dropdown
  const connectedCount = allRelays.filter(
    (url) => relayStates[url]?.connectionState === "connected",
  ).length;

  // Generate npub or nprofile depending on relay availability
  const identifier =
    resolvedPubkey && allRelays.length > 0
      ? nip19.nprofileEncode({
          pubkey: resolvedPubkey,
          relays: allRelays,
        })
      : resolvedPubkey
        ? nip19.npubEncode(resolvedPubkey)
        : "";

  // Per-window keys (issue #21): c copies the profile's ID, as the header
  // button does; i shows the kind 0 event once it has arrived.
  const [showJson, setShowJson] = useState(false);
  useWindowKeyActions({
    copy: () => {
      if (!identifier) return false;
      void copy(identifier);
      toast.success("Profile ID copied");
    },
    info: () => {
      if (!profileEvent) return false;
      setShowJson(true);
    },
  });

  if (pubkey === "$me" && !accountPubkey) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4 p-8 text-center">
        <div className="text-muted-foreground">
          <UserIcon className="size-12 mx-auto mb-3" />
          <h3 className="text-lg font-semibold mb-2">Account Required</h3>
          <p className="text-sm max-w-md">
            The <code className="bg-muted px-1.5 py-0.5">$me</code> alias
            requires an active account. Please log in to view your profile.
          </p>
        </div>
      </div>
    );
  }

  if (!resolvedPubkey) {
    return (
      <div className="p-4 text-muted-foreground">Invalid profile pubkey.</div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {profileEvent && (
        <EventJsonDialog
          event={profileEvent}
          open={showJson}
          onOpenChange={setShowJson}
        />
      )}
      {/* Compact Header - Single Line */}
      <div className="border-b border-border px-4 py-2 font-mono text-xs flex items-center justify-between gap-3">
        {/* Left: npub/nprofile */}
        <button
          onClick={() => copy(identifier)}
          className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors truncate min-w-0"
          title={identifier}
          aria-label="Copy profile ID"
        >
          {copied ? (
            <CopyCheck className="size-3 flex-shrink-0" />
          ) : (
            <Copy className="size-3 flex-shrink-0" />
          )}
          <code className="truncate">
            {identifier.slice(0, 16)}...{identifier.slice(-8)}
          </code>
        </button>

        {/* Right: Profile icon and Relay dropdown */}
        <div className="flex items-center gap-3 flex-shrink-0">
          <FollowButton pubkey={resolvedPubkey} />
          <div className="flex items-center gap-1 text-muted-foreground">
            <UserIcon className="size-3" />
            <span>Profile</span>
          </div>

          {allRelays.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
                  aria-label={`${allRelays.length} relay${allRelays.length !== 1 ? "s" : ""}`}
                >
                  <Wifi className="size-3" />
                  <span>
                    {connectedCount}/{allRelays.length}
                  </span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-80">
                {allRelays.map((url) => {
                  const state = relayStates[url];
                  const connIcon = getConnectionIcon(state);
                  const authIcon = getAuthIcon(state);
                  const isInbox = inboxRelays.includes(url);
                  const isOutbox = outboxRelays.includes(url);

                  return (
                    <DropdownMenuItem
                      key={url}
                      className="flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-1.5 flex-1 min-w-0">
                        {isInbox && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Inbox className="size-3 text-muted-foreground flex-shrink-0" />
                            </TooltipTrigger>
                            <TooltipContent>
                              <p>Inbox</p>
                            </TooltipContent>
                          </Tooltip>
                        )}
                        {isOutbox && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Send className="size-3 text-muted-foreground flex-shrink-0" />
                            </TooltipTrigger>
                            <TooltipContent>
                              <p>Outbox</p>
                            </TooltipContent>
                          </Tooltip>
                        )}
                        <RelayLink
                          url={url}
                          showInboxOutbox={false}
                          className="flex-1 min-w-0 hover:bg-transparent"
                          iconClassname="size-3"
                          urlClassname="text-xs"
                        />
                      </div>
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

          {/* Blossom servers dropdown */}
          {blossomServers.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
                  aria-label={`${blossomServers.length} Blossom server${blossomServers.length !== 1 ? "s" : ""}`}
                >
                  <HardDrive className="size-3" />
                  <span>{blossomServers.length}</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-80">
                {blossomServers.map((url) => (
                  <DropdownMenuItem
                    key={url}
                    className="flex items-center justify-between gap-2 cursor-crosshair"
                    onClick={() => {
                      if (resolvedPubkey) {
                        addWindow(
                          "blossom",
                          {
                            subcommand: "list",
                            pubkey: resolvedPubkey,
                            serverUrl: url,
                          },
                          `Files on ${url}`,
                        );
                      }
                    }}
                  >
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      <HardDrive className="size-3 text-muted-foreground flex-shrink-0" />
                      <span className="font-mono text-xs truncate">{url}</span>
                    </div>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {/* Profile Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {!profile && !profileEvent && <ProfileCardSkeleton variant="full" />}

        {!profile && profileEvent && (
          <div className="text-center text-muted-foreground text-sm">
            No profile metadata found
          </div>
        )}

        {profile && (
          <div className="flex flex-col gap-4 max-w-2xl">
            <div className="flex flex-col gap-0">
              {/* Display Name */}
              <UserName
                pubkey={resolvedPubkey}
                className="text-2xl font-bold pointer-events-none"
              />
              {/* NIP-05 */}
              {profile.nip05 && (
                <div className="text-xs">
                  <Nip05 pubkey={resolvedPubkey} profile={profile} />
                </div>
              )}
            </div>

            {/* About/Bio */}
            {profile.about && (
              <div className="flex flex-col gap-1">
                <div className="text-xs text-muted-foreground uppercase tracking-wide">
                  About
                </div>
                <RichText
                  className="text-sm whitespace-pre-wrap break-words"
                  content={profile.about}
                />
              </div>
            )}

            {/* Website */}
            {profile.website && (
              <div className="flex flex-col gap-1">
                <div className="text-xs text-muted-foreground uppercase tracking-wide">
                  Website
                </div>
                <a
                  href={safeHref(profile.website)}
                  target="_blank"
                  rel="noopener noreferrer"
                  // A profile URL can be a single unbreakable token — an nsite
                  // host is 70+ characters — so it wraps rather than pushing
                  // the pane sideways.
                  className="text-sm text-accent underline decoration-dotted break-all"
                >
                  {profile.website}
                </a>
              </div>
            )}

            {/* Payments — the profile's own lud16/lud06 and its NIP-A3
                payment targets in one list, deduped */}
            {payments.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="text-xs text-muted-foreground uppercase tracking-wide">
                  Payments
                </div>
                <PaymentTargetList
                  targets={payments}
                  showLabels={false}
                  pictureUrl={profile.picture}
                  pictureShape={getAvatarShape(profile)}
                  onLightningClick={() =>
                    addWindow("zap", { recipientPubkey: resolvedPubkey })
                  }
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
