import { useState } from "react";
import { toast } from "sonner";
import { X } from "lucide-react";
import { use$ } from "applesauce-react/hooks";
import eventStore from "@/services/event-store";
import { useAddWindow } from "@/core/state";
import { useAccount } from "@/hooks/useAccount";
import { useGroupRelocation } from "@/hooks/useGroupRelocation";
import { RelayLink } from "@/components/nostr/RelayLink";
import { UserName } from "@/components/nostr/UserName";
import { KIND_GROUP_LIST, moveGroupTag } from "@/lib/nip29/relocation";
import type { ChatProtocolAdapter } from "@/lib/chat/adapters/base-adapter";
import type { Conversation } from "@/types/chat";

/**
 * Says that a NIP-29 group's admins now list it on another relay.
 *
 * "May have moved or been forked" is all that can honestly be said: an admin
 * pointing elsewhere is what a migration looks like and also what a fork
 * looks like. So the notice names who and where, offers to LOOK, and changes
 * the reader's own list only when they ask it to.
 */
export function GroupRelocationNotice({
  conversation,
  adapter,
}: {
  conversation: Conversation;
  adapter: ChatProtocolAdapter;
}) {
  const relocations = useGroupRelocation(conversation);
  const addWindow = useAddWindow();
  const { pubkey, canSign } = useAccount();
  const [dismissed, setDismissed] = useState<string>();
  const [busy, setBusy] = useState(false);

  const groupId = conversation.metadata?.groupId;
  const relayUrl = conversation.metadata?.relayUrl;

  // Offer the migration only for a group that is in the reader's own list.
  const ownList = use$(
    () =>
      pubkey ? eventStore.replaceable(KIND_GROUP_LIST, pubkey, "") : undefined,
    [pubkey],
  );

  if (!groupId || !relayUrl || relocations.length === 0) return null;
  if (dismissed === conversation.id) return null;

  const follow = async (toRelayUrl: string) => {
    if (!adapter.moveGroupBookmark || busy) return;
    setBusy(true);
    try {
      await adapter.moveGroupBookmark(conversation, toRelayUrl);
      toast.success("Your group list now points at the new relay");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not update your list",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="status"
      className="flex items-start gap-2 border-b px-3 py-2 text-xs text-muted-foreground"
    >
      <div className="min-w-0 flex-1">
        <p>This group may have moved or been forked.</p>
        <ul>
          {relocations.map(({ relayUrl: toRelayUrl, by }) => (
            <li
              key={toRelayUrl}
              className="flex flex-wrap items-center gap-x-1.5"
            >
              <UserName pubkey={by[0]} className="text-xs" />
              {by.length > 1 && <span>+{by.length - 1}</span>}
              <span>{by.length > 1 ? "list" : "lists"} it at</span>
              <RelayLink url={toRelayUrl} showInboxOutbox={false} />
              <button
                type="button"
                className="text-primary underline underline-offset-2"
                onClick={() =>
                  addWindow("chat", {
                    protocol: "nip-29",
                    identifier: {
                      type: "group",
                      value: groupId,
                      relays: [toRelayUrl],
                    },
                  })
                }
              >
                Open there
              </button>
              {canSign &&
                adapter.moveGroupBookmark &&
                ownList &&
                moveGroupTag(ownList.tags, groupId, relayUrl, toRelayUrl) && (
                  <button
                    type="button"
                    disabled={busy}
                    className="text-primary underline underline-offset-2 disabled:opacity-50"
                    onClick={() => void follow(toRelayUrl)}
                  >
                    Update my list
                  </button>
                )}
            </li>
          ))}
        </ul>
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        className="shrink-0 hover:text-foreground"
        onClick={() => setDismissed(conversation.id)}
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
