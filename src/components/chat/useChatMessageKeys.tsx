/**
 * The per-window keys of a conversation (issue #21): ↑/↓ walk the messages
 * (starting from the newest),
 * Enter toggles the selected message's thread, `i` shows its JSON, `c` copies
 * its id — or the chat's with nothing selected — and `r` retries a
 * conversation that failed to load.
 *
 * Its own file so `ChatViewer` carries only the call: that component is
 * edited by several people at once, and everything here is additive.
 *
 * Selection sits ON TOP of the timeline. It never touches the EOSE gate, the
 * bottom anchor or the prepend offset — it reads the rendered rows and asks
 * the list to bring one into view, nothing else.
 */
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { EventJsonDialog } from "@/components/EventJsonDialog";
import { KeyboardSelectionStatus } from "@/components/KeyboardSelectionStatus";
import { useCopy } from "@/hooks/useCopy";
import { useKeyboardSelection } from "@/hooks/useKeyboardSelection";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";
import { encodeEventId } from "@/lib/event-id";
import type { Message } from "@/types/chat";
import type { NostrEvent } from "@/types/nostr";

/** A rendered timeline row; only `message` rows can be selected. */
type TimelineRow =
  | { type: "message"; data: Message }
  | { type: "grouped-system" | "day-marker" | "unread-divider" };

interface ChatMessageKeysOptions {
  /** The rows as the list renders them, markers and dividers included. */
  rows: readonly TimelineRow[];
  /** Bring the row at this index of `rows` into view. */
  scrollToRow: (index: number) => void;
  /** The messages that have replies folded under them, by id. */
  threads: ReadonlyMap<string, unknown>;
  /** The thread the pane is showing, if any. */
  threadRootId: string | undefined;
  showThread: (rootId: string) => void;
  closeThread: () => void;
  /**
   * Whether a message id may leave the app. A sealed protocol's ids are rumor
   * ids — an `nevent` of one invites a relay lookup that announces the
   * conversation happened, which is why the row menu hides "Copy ID" too.
   */
  idsArePrivate: boolean;
  /** What the header's "Copy chat ID" button copies, when there is one. */
  chatId: string | null;
  /** Set while the conversation failed to resolve: `r` is the Retry button. */
  retry: (() => void) | undefined;
}

export function useChatMessageKeys({
  rows,
  scrollToRow,
  threads,
  threadRootId,
  showThread,
  closeThread,
  idsArePrivate,
  chatId,
  retry,
}: ChatMessageKeysOptions): {
  isSelected: (messageId: string) => boolean;
  /** The announcement and the JSON dialog. Render once. */
  overlay: ReactNode;
} {
  const { copy } = useCopy();
  const [jsonEvent, setJsonEvent] = useState<NostrEvent | null>(null);

  const messages = useMemo(
    () =>
      rows.flatMap((row, index) =>
        row.type === "message" ? [{ message: row.data, index }] : [],
      ),
    [rows],
  );

  const selection = useKeyboardSelection({
    items: messages,
    getId: (item) => item.message.id,
    label: "Message",
    scrollToIndex: (index) => scrollToRow(messages[index].index),
  });

  const selected = selection.selectedItem?.message;
  // A queued message names an event no relay holds yet, exactly as its row
  // menu assumes.
  const event = selected && !selected.delivery ? selected.event : undefined;

  // A conversation is read from the bottom, so the first press of either
  // arrow lands on the NEWEST message — the one already on screen — rather
  // than on the first row, which would throw the reader to the top of history.
  const step = (walk: (() => boolean | void) | undefined) => () => {
    if (selected || messages.length === 0) return walk?.();
    const newest = messages[messages.length - 1];
    selection.select(newest.message.id);
    scrollToRow(newest.index);
  };

  useWindowKeyActions({
    ...selection.actions,
    nextItem: step(selection.actions.nextItem),
    previousItem: step(selection.actions.previousItem),
    // What clicking the "replied" line under a message does: a toggle.
    openItem: () => {
      if (!selected || !threads.has(selected.id)) return false;
      if (threadRootId === selected.id) closeThread();
      else showThread(selected.id);
    },
    info: () => {
      if (!event) return false;
      setJsonEvent(event);
    },
    copy: () => {
      if (selected) {
        if (!event || idsArePrivate) return false;
        void copy(encodeEventId(event));
        toast.success("Event ID copied");
        return;
      }
      if (!chatId) return false;
      void copy(chatId);
      toast.success("Chat ID copied");
    },
    refresh: () => {
      if (!retry) return false;
      retry();
    },
  });

  return {
    isSelected: selection.isSelected,
    overlay: (
      <>
        <KeyboardSelectionStatus status={selection.status} />
        {jsonEvent && (
          <EventJsonDialog
            event={jsonEvent}
            open
            onOpenChange={(open) => {
              if (!open) setJsonEvent(null);
            }}
          />
        )}
      </>
    ),
  };
}
