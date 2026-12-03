/**
 * The per-window keys of a call window (issue #21), shared by the Concord call
 * and the NIP-29 space: ↑/↓ walk the people in the room, Enter opens the
 * selected one's profile — what clicking their name does — and `c` copies
 * their npub, or the room's id with nobody selected.
 *
 * Nothing here joins, leaves, mutes or unmutes: those stay on their buttons,
 * where a stray key cannot put a microphone on air.
 */
import { nip19 } from "nostr-tools";
import { toast } from "sonner";
import { useAddWindow } from "@/core/state";
import { useCopy } from "@/hooks/useCopy";
import { useKeyboardSelection } from "@/hooks/useKeyboardSelection";
import { useWindowKeyActions } from "@/hooks/useWindowKeyActions";

interface Participant {
  author: string;
  identity: string;
}

/** The key a participant's tile is selected by; `CallStage` uses the same. */
export function participantKey(participant: Participant): string {
  return `${participant.author}:${participant.identity}`;
}

export function useCallWindowKeys(
  present: readonly Participant[],
  /** What names the room: a channel id, or a group's `relay'group`. */
  roomId: string | undefined,
) {
  const addWindow = useAddWindow();
  const { copy } = useCopy();
  const selection = useKeyboardSelection({
    items: present,
    getId: participantKey,
    label: "Participant",
    onOpen: (participant) =>
      addWindow("profile", { pubkey: participant.author }),
  });
  const selected = selection.selectedItem;

  useWindowKeyActions({
    ...selection.actions,
    copy: () => {
      if (selected) {
        void copy(nip19.npubEncode(selected.author));
        toast.success("npub copied");
        return;
      }
      if (!roomId) return false;
      void copy(roomId);
      toast.success("Room ID copied");
    },
  });

  return {
    /** Pass to `CallStage`. */
    selectedKey: selected ? participantKey(selected) : undefined,
    /** Spread on the element that holds the stage. */
    listProps: selection.listProps,
    /** For `KeyboardSelectionStatus`. */
    status: selection.status,
  };
}
