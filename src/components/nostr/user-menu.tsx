import {
  User,
  Wallet,
  X,
  RefreshCw,
  Eye,
  EyeOff,
  Zap,
  LogIn,
  LogOut,
  Settings,
} from "lucide-react";
import { WalletConnectionStatus } from "@/components/WalletConnectionStatus";
import accounts from "@/services/accounts";
import { useProfile } from "@/hooks/useProfile";
import { use$ } from "applesauce-react/hooks";
import { getDisplayName } from "@/lib/nostr-utils";
import { getAvatarShape } from "@/lib/avatar-shape";
import { useGrimoire } from "@/core/state";
import { Button } from "@/components/ui/button";
import { useLiveQuery } from "dexie-react-hooks";
import db from "@/services/db";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import Nip05 from "./nip05";
import { RelayLink } from "./RelayLink";
import LoginDialog from "./LoginDialog";
import ConnectWalletDialog from "@/components/ConnectWalletDialog";
import { useState } from "react";
import { toast } from "sonner";
import { useWallet } from "@/hooks/useWallet";
import { Progress } from "@/components/ui/progress";
import {
  GRIMOIRE_DONATE_PUBKEY,
  GRIMOIRE_LIGHTNING_ADDRESS,
} from "@/lib/grimoire-members";
import { MONTHLY_GOAL_SATS } from "@/services/supporters";
import { clearDirectMessages } from "@/services/dm-store";
import { wipeConcordTables } from "@/services/logout-concord-wipe";
import { stopDmInbox } from "@/services/dm-pipeline";

/**
 * The Concord stack's in-memory wipe, loaded on logout only: the user menu
 * mounts with the shell, and a static import put the whole Concord stack (and
 * `@applesauce/concord`) in the entry chunk. The table wipe is static
 * (`wipeConcordTables`).
 */
const loadConcordVault = () => import("@/services/concord-communities");

function UserAvatar({ pubkey }: { pubkey: string }) {
  const profile = useProfile(pubkey);
  return (
    <Avatar className="size-5" shape={getAvatarShape(profile)}>
      <AvatarImage
        src={profile?.picture}
        alt={getDisplayName(pubkey, profile)}
      />
      <AvatarFallback>
        {getDisplayName(pubkey, profile).slice(2)}
      </AvatarFallback>
    </Avatar>
  );
}

function UserLabel({ pubkey }: { pubkey: string }) {
  const profile = useProfile(pubkey);
  return (
    <div className="flex flex-col gap-0">
      <span className="text-sm">{getDisplayName(pubkey, profile)}</span>
      {profile ? (
        <span className="text-xs text-muted-foreground">
          <Nip05 pubkey={pubkey} profile={profile} />
        </span>
      ) : null}
    </div>
  );
}

export default function UserMenu() {
  const account = use$(accounts.active$);
  const { state, addWindow, disconnectNWC, toggleWalletBalancesBlur } =
    useGrimoire();
  const relays = state.activeAccount?.relays;
  const blossomServers = state.activeAccount?.blossomServers;
  const nwcConnection = state.nwcConnection;
  const [showLogin, setShowLogin] = useState(false);
  const [showConnectWallet, setShowConnectWallet] = useState(false);
  const [showWalletInfo, setShowWalletInfo] = useState(false);

  // Calculate monthly donations reactively from DB (last 30 days)
  const monthlyDonations =
    useLiveQuery(async () => {
      const thirtyDaysAgo = Math.floor(Date.now() / 1000) - 30 * 24 * 60 * 60;
      let total = 0;
      await db.grimoireZaps
        .where("timestamp")
        .aboveOrEqual(thirtyDaysAgo)
        .each((zap) => {
          total += zap.amountSats;
        });
      return total;
    }, []) ?? 0;

  // Calculate monthly donation progress
  const goalProgress = (monthlyDonations / MONTHLY_GOAL_SATS) * 100;

  // Format numbers for display
  function formatSats(sats: number): string {
    if (sats >= 1_000_000) {
      return `${(sats / 1_000_000).toFixed(1)}M`;
    } else if (sats >= 1_000) {
      return `${Math.floor(sats / 1_000)}k`;
    }
    return sats.toString();
  }

  // Use wallet hook for real-time balance and connection status
  const {
    disconnect: disconnectWallet,
    refreshBalance,
    balance,
    connectionStatus,
  } = useWallet();

  function openProfile() {
    if (!account?.pubkey) return;
    addWindow(
      "profile",
      { pubkey: account.pubkey },
      `Profile ${account.pubkey.slice(0, 8)}...`,
    );
  }

  function openWallet() {
    // Third argument is the window's command string, not a label: the toolbar
    // shows it in "Edit command" and puts it in the pop-out URL.
    addWindow("wallet", {}, "wallet");
  }

  function openDonate() {
    addWindow(
      "zap",
      {
        recipientPubkey: GRIMOIRE_DONATE_PUBKEY,
        recipientLightningAddress: GRIMOIRE_LIGHTNING_ADDRESS,
      },
      "Support Grimoire",
    );
  }

  async function logout() {
    if (!account) return;
    const { pubkey } = account;

    // Stop the readers BEFORE erasing what they write into, and in that order.
    //
    // Removing the account first is what stops new work starting: every reader
    // hangs off the active account, so once it is gone nothing re-arms. The
    // inbox pipeline is then stopped by hand, because it outlives its last
    // reference on purpose (`dm-pipeline.ts`) — a standing gift-wrap
    // subscription left running for its grace period decrypts the next
    // arriving wrap and writes the plaintext straight back into the table the
    // wipe below has just emptied.
    accounts.removeAccount(account);
    stopDmInbox(pubkey);

    // The Concord vault holds this account's decrypted community roots and
    // channel keys — removing the account has to take them too. The tables
    // first, statically: that wipe must not depend on fetching a chunk. Then
    // the in-memory state, which only exists once the chunk has loaded, and so
    // resolves from the module registry rather than the network.
    await wipeConcordTables(pubkey);
    await loadConcordVault()
      .then(({ clearCommunities }) => clearCommunities(pubkey))
      .catch((error) => {
        console.warn("[concord] could not clear the vault on logout:", error);
      });
    // Private mail, in plaintext, keyed to an account that has stopped
    // existing here. Separate from the Concord wipe on purpose — that function
    // is Concord's by its own docstring.
    await clearDirectMessages(pubkey).catch((error) => {
      console.warn("[dm] could not clear direct messages on logout:", error);
    });
  }

  function formatBalance(millisats?: number): string {
    if (millisats === undefined) return "—";
    const sats = Math.floor(millisats / 1000);
    return sats.toLocaleString();
  }

  function handleDisconnectWallet() {
    // Disconnect from NWC service (stops notifications, clears wallet instance)
    disconnectWallet();
    // Clear connection from state
    disconnectNWC();
    setShowWalletInfo(false);
    toast.success("Wallet disconnected");
  }

  async function handleRefreshBalance() {
    try {
      await refreshBalance();
      toast.success("Balance refreshed");
    } catch (_error) {
      toast.error("Failed to refresh balance");
    }
  }

  return (
    <>
      <LoginDialog open={showLogin} onOpenChange={setShowLogin} />
      <ConnectWalletDialog
        open={showConnectWallet}
        onOpenChange={setShowConnectWallet}
        onConnected={openWallet}
      />

      {/* Wallet Info Dialog */}
      {nwcConnection && (
        <Dialog open={showWalletInfo} onOpenChange={setShowWalletInfo}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Wallet Info</DialogTitle>
              <DialogDescription>
                Connected Lightning wallet details
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              {/* Balance */}
              {balance !== undefined && (
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">
                    Balance:
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={toggleWalletBalancesBlur}
                      className="text-lg font-semibold hover:opacity-70 transition-opacity cursor-pointer flex items-center gap-1.5"
                      title="Click to toggle privacy blur"
                    >
                      <span>
                        {state.walletBalancesBlurred
                          ? "✦✦✦✦✦✦"
                          : formatBalance(balance)}
                      </span>
                      {state.walletBalancesBlurred ? (
                        <EyeOff className="size-3 text-muted-foreground" />
                      ) : (
                        <Eye className="size-3 text-muted-foreground" />
                      )}
                    </button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={handleRefreshBalance}
                      title="Refresh balance"
                    >
                      <RefreshCw className="size-3.5" />
                    </Button>
                  </div>
                </div>
              )}

              {/* Connection Status */}
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Status:</span>
                <WalletConnectionStatus
                  status={connectionStatus}
                  size="md"
                  showLabel
                />
              </div>

              {/* Lightning Address */}
              {nwcConnection.lud16 && (
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">
                    Address:
                  </span>
                  <span className="text-sm font-mono">
                    {nwcConnection.lud16}
                  </span>
                </div>
              )}

              {/* Supported Methods */}
              {nwcConnection.info?.methods &&
                nwcConnection.info.methods.length > 0 && (
                  <div>
                    <span className="text-sm text-muted-foreground">
                      Supported Methods:
                    </span>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {nwcConnection.info.methods.map((method) => (
                        <span
                          key={method}
                          className="inline-flex items-center rounded-md bg-muted px-2 py-1 text-xs font-medium"
                        >
                          {method}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

              {/* Relays */}
              <div>
                <span className="text-sm text-muted-foreground">Relays:</span>
                <div className="mt-2 space-y-1">
                  {nwcConnection.relays.map((relay) => (
                    <RelayLink
                      key={relay}
                      url={relay}
                      className="py-1"
                      urlClassname="text-xs"
                      iconClassname="size-3.5"
                    />
                  ))}
                </div>
              </div>

              {/* Disconnect Button */}
              <Button
                onClick={handleDisconnectWallet}
                variant="destructive"
                className="w-full"
              >
                <X className="mr-2 size-4" />
                Disconnect Wallet
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="link"
            className="h-10 w-10 md:h-8 md:w-auto p-2 md:p-1 cursor-crosshair"
            aria-label={account ? "User menu" : "Log in"}
          >
            {account ? (
              <UserAvatar pubkey={account.pubkey} />
            ) : (
              <User className="size-4 text-muted-foreground" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-80" align="start">
          {/* Login first for logged out users */}
          {!account && (
            <>
              <DropdownMenuItem onClick={() => setShowLogin(true)}>
                <LogIn className="size-4 text-muted-foreground mr-2" />
                <span className="text-sm">Log in</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}

          {/* User Profile - Identity section */}
          {account && (
            <>
              <DropdownMenuGroup>
                <DropdownMenuLabel
                  className="cursor-crosshair hover:bg-muted/50"
                  onClick={openProfile}
                >
                  <UserLabel pubkey={account.pubkey} />
                </DropdownMenuLabel>
              </DropdownMenuGroup>

              <DropdownMenuSeparator />
            </>
          )}

          {/* Wallet Section */}
          {nwcConnection ? (
            <DropdownMenuItem
              className="cursor-crosshair flex items-center justify-between"
              onClick={openWallet}
            >
              <div className="flex items-center gap-2">
                <Wallet className="size-4 text-muted-foreground" />
                {balance !== undefined && (
                  <span className="text-sm">
                    {state.walletBalancesBlurred
                      ? "✦✦✦✦"
                      : formatBalance(balance)}
                  </span>
                )}
              </div>
              <WalletConnectionStatus status={connectionStatus} size="sm" />
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              className="cursor-crosshair"
              onClick={() => setShowConnectWallet(true)}
            >
              <Wallet className="size-4 text-muted-foreground mr-2" />
              <span className="text-sm">Connect Wallet</span>
            </DropdownMenuItem>
          )}

          {/* Account Configuration - Relays & Blossom */}
          {account && (
            <>
              {relays && relays.length > 0 && (
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">
                    Relays
                  </DropdownMenuLabel>
                  {relays.map((relay) => (
                    <DropdownMenuItem
                      key={relay.url}
                      className="p-0 cursor-crosshair"
                      onClick={() => addWindow("relay", { url: relay.url })}
                    >
                      <RelayLink
                        className="px-2 py-1.5 w-full pointer-events-none"
                        urlClassname="text-sm"
                        iconClassname="size-4"
                        url={relay.url}
                        read={relay.read}
                        write={relay.write}
                      />
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              )}

              {blossomServers && blossomServers.length > 0 && (
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">
                    Blossom Servers
                  </DropdownMenuLabel>
                  {blossomServers.map((server) => (
                    <DropdownMenuItem
                      key={server}
                      className="cursor-crosshair"
                      onClick={() => {
                        addWindow(
                          "blossom",
                          { subcommand: "list", serverUrl: server },
                          `Files on ${server}`,
                        );
                      }}
                    >
                      <span className="text-sm truncate">{server}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              )}
            </>
          )}

          {/* Settings */}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="cursor-crosshair"
            onClick={() => addWindow("settings", {}, "settings")}
          >
            <Settings className="size-4 text-muted-foreground mr-2" />
            <span className="text-sm">Settings</span>
          </DropdownMenuItem>

          {/* Support Grimoire */}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="cursor-crosshair flex-col items-stretch p-2"
            onClick={openDonate}
          >
            <div className="flex items-center gap-2 mb-3">
              <Zap className="size-4 text-yellow-500" />
              <span className="text-sm font-medium">Support Grimoire</span>
            </div>
            <Progress value={goalProgress} className="h-1.5 mb-1" />
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">
                <span className="text-foreground font-medium">
                  {formatSats(monthlyDonations)}
                </span>
                {" / "}
                {formatSats(MONTHLY_GOAL_SATS)}
              </span>
              <span className="text-muted-foreground">
                {goalProgress.toFixed(0)}%
              </span>
            </div>
          </DropdownMenuItem>

          {/* Logout at bottom for logged in users */}
          {account && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={logout} className="cursor-crosshair">
                <LogOut className="size-4 text-muted-foreground mr-2" />
                <span className="text-sm">Log out</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
