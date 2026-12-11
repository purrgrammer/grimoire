/**
 * The invites offered to this key, and what accepting one does.
 *
 * An invite is a key handoff, so the panel says exactly what is being handed
 * over: which community (proven by its own id, not by the sender's word), who
 * offered it, and which private channels the bundle carries. Nothing here
 * reaches a relay until the reader presses Join.
 */

import { useState, type ReactNode } from "react";
import { Loader2, MailPlus, RefreshCw } from "lucide-react";

import { cn } from "@/lib/utils";

import { Input } from "@/components/ui/input";

import Timestamp from "@/components/Timestamp";
import { UserName } from "@/components/nostr/UserName";
import { Button } from "@/components/ui/button";
import { formatTimestamp, useLocale } from "@/hooks/useLocale";
import type { PendingInvite } from "@/services/concord-invites";
import { useSidebarKeyRow } from "@/components/chat/list-pane-keys";

export function ConcordInvitesPanel({
  invites,
  loading,
  error,
  joining,
  joinError,
  onJoin,
  onOpenLink,
  headerPrefix,
  onRefresh,
}: {
  invites: PendingInvite[];
  loading: boolean;
  error?: string;
  /** The invite id currently being accepted, if any. */
  joining?: string;
  joinError?: string;
  onJoin: (invite: PendingInvite) => void;
  onOpenLink: (url: string) => Promise<void>;
  /** The sidebar toggle the chat pane's own header carries. */
  headerPrefix?: ReactNode;
  onRefresh?: () => void;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 items-center gap-1 border-b px-1.5">
        {headerPrefix}
        <MailPlus className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="text-sm">Invites</span>
        {onRefresh && (
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto size-6"
            title="Check for new invites"
            onClick={onRefresh}
          >
            <RefreshCw className={cn("size-3", loading && "animate-spin")} />
          </Button>
        )}
      </div>
      {joinError && (
        <div className="border-b px-3 py-1.5 text-xs text-destructive">
          {joinError}
        </div>
      )}
      {error && (
        <div className="border-b px-3 py-1.5 text-xs text-destructive">
          {error}
        </div>
      )}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-xl px-3 py-3">
          <LinkBox onOpenLink={onOpenLink} />
          {invites.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {loading
                ? "Reading your invite inbox…"
                : "No invites waiting. A direct invite arrives as a giftwrap addressed to you."}
            </p>
          ) : (
            <div className="mt-2 rounded border">
              {invites.map((invite) => (
                <InviteRow
                  key={invite.id}
                  invite={invite}
                  busy={joining === invite.id}
                  // Any join in flight disables every other: two accepts race
                  // to one coordinate, and relays discard the loser — with the
                  // UI reporting both as done.
                  blocked={joining !== undefined}
                  onJoin={onJoin}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Paste a link to open it.
 *
 * The fragment after the `#` is the whole secret and never reaches a server —
 * so a link opened here is fetched from the relays it names and decrypted
 * locally, exactly as it would be in the client that minted it.
 */
function LinkBox({
  onOpenLink,
}: {
  onOpenLink: (url: string) => Promise<void>;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const open = async () => {
    if (!url.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await onOpenLink(url.trim());
      setUrl("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex items-center gap-1.5">
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void open();
          }}
          placeholder="Paste an invite link"
          className="h-7 text-xs"
        />
        <Button
          size="sm"
          disabled={busy || !url.trim()}
          onClick={() => void open()}
        >
          {busy && <Loader2 className="size-3 animate-spin" />}
          Open
        </Button>
      </div>
      {error && <div className="mt-1 text-xs text-destructive">{error}</div>}
    </div>
  );
}

function InviteRow({
  invite,
  busy,
  blocked,
  onJoin,
}: {
  invite: PendingInvite;
  busy: boolean;
  blocked: boolean;
  onJoin: (invite: PendingInvite) => void;
}) {
  const { locale } = useLocale();
  const [expanded, setExpanded] = useState(false);
  // A public grant carries the root itself as its key (CORD-05 §1).
  const root = invite.bundle.community_root.toLowerCase();
  const channels = (
    Array.isArray(invite.bundle.channels) ? invite.bundle.channels : []
  ).filter(
    (ch) => typeof ch?.key !== "string" || ch.key.toLowerCase() !== root,
  );
  const name = invite.bundle.name || invite.bundle.community_id.slice(0, 8);
  // Nothing to act on: the vault already holds everything this bundle carries.
  // It stays listed — an invite you were sent is a fact — but it stops being
  // dressed as something waiting.
  const held = invite.standing === "held";
  // CORD-05 §1: a bundle for a community you hold may only fill gaps, never
  // steer. One whose root, control key or epoch differs from what you hold is
  // refused outright — the base moves by a rekey, not by arriving bytes.
  const mismatch = invite.standing === "mismatch";
  // CORD-03 §5: accepting it already refused the keys it still offers; the
  // same keys from the same sender would be refused again.
  // (Also while the vault re-read that follows a join still calls it "new".)
  const refused =
    !!invite.keysRefused &&
    (invite.standing === "catch-up" || invite.standing === "new");

  return (
    <div
      className={cn(
        "border-b px-3 py-2 last:border-b-0",
        (held || mismatch) && "opacity-60",
      )}
    >
      <div className="flex items-center gap-2">
        {/* CORD-05 §6: "Nothing — no relay connection, no icon fetch, no
            Join — happens before the user decides." The bundle's icon is an
            HTTP fetch to a host the inviter chose, so the row shows the
            initial; the icon appears once the community is joined. */}
        <span
          aria-hidden
          className="flex size-6 shrink-0 items-center justify-center rounded-sm border border-dotted text-[10px] text-muted-foreground"
        >
          {name.slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm">{name}</div>
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            {invite.sender ? (
              <>
                <span>from</span>
                <UserName pubkey={invite.sender} className="text-xs" />
              </>
            ) : (
              <span>opened from a link</span>
            )}
            <Timestamp timestamp={invite.createdAt} />
          </div>
        </div>
        <Button
          size="sm"
          variant={invite.standing === "new" ? "default" : "outline"}
          disabled={
            busy || blocked || invite.expired || held || mismatch || refused
          }
          onClick={() => onJoin(invite)}
          title={
            invite.expired
              ? "This invite has expired — its preview still renders, but joining refuses."
              : held
                ? "You already hold everything this invite carries."
                : mismatch
                  ? "This invite's keys do not match the community you already hold, so it is refused: a membership's base moves only by a rekey, never by a bundle."
                  : refused
                    ? "These keys were not kept: the community's records do not show the sender may hand them to you. If those records change, the invite is offered again."
                    : invite.standing === "catch-up"
                      ? "You are in this community, and this bundle carries a private channel key you lack."
                      : "Verify these keys against the community's own records, keep them, and announce yourself in its guestbook."
          }
        >
          {busy && <Loader2 className="size-3 animate-spin" />}
          {invite.expired
            ? "expired"
            : held
              ? "joined"
              : mismatch
                ? "keys differ"
                : refused
                  ? "keys refused"
                  : invite.standing === "catch-up"
                    ? "Take keys"
                    : "Join"}
        </Button>
      </div>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="mt-1 text-left text-[11px] text-muted-foreground hover:text-foreground"
      >
        {channels.length === 0
          ? "public channels only"
          : `${channels.length} private channel${channels.length === 1 ? "" : "s"} granted`}
        {invite.bundle.expires_at
          ? ` · expires ${formatTimestamp(Math.floor(invite.bundle.expires_at / 1000), "date", locale)}`
          : ""}
      </button>
      {expanded && (
        <div className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
          {channels.map((ch) => (
            <div key={ch.id} className="truncate">
              # {ch.name || ch.id.slice(0, 8)}
            </div>
          ))}
          <div className="truncate">
            {invite.bundle.relays.length} relay
            {invite.bundle.relays.length === 1 ? "" : "s"} · epoch{" "}
            {invite.bundle.root_epoch}
          </div>
        </div>
      )}
    </div>
  );
}

/** The sidebar row that opens the panel. */
export function InvitesRow({
  count,
  active,
  onClick,
}: {
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  const keyRow = useSidebarKeyRow("invites");
  return (
    <button
      type="button"
      onClick={onClick}
      {...keyRow}
      className={`flex w-full cursor-crosshair items-center gap-1.5 px-2 py-1 text-left text-sm hover:bg-muted/50 ${
        active ? "bg-muted/70 font-medium" : ""
      } ${keyRow.className ?? ""}`}
    >
      <MailPlus className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate">
        {count === 0
          ? "Invites"
          : count === 1
            ? "1 invite"
            : `${count} invites`}
      </span>
    </button>
  );
}
