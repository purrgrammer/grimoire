/**
 * Confirm leaving a Concord community (CORD-02 §5, §8). Leaving is written to
 * relays (a Guestbook Leave and a Community List tombstone, which every
 * device of this account follows), so it is never one click.
 */

import { useRef } from "react";
import { Loader2, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function LeaveCommunityDialog({
  name,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  /** Open while set: the community being left. */
  name: string | undefined;
  busy: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={name !== undefined}
      onOpenChange={(open) => !open && !busy && onCancel()}
    >
      <DialogContent
        className="max-w-[calc(100%-2rem)] sm:max-w-sm"
        onOpenAutoFocus={(event) => {
          // Enter must not leave a community: focus the safe choice.
          event.preventDefault();
          cancelButton.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="break-words">
            {`Leave "${name ?? ""}"?`}
          </DialogTitle>
          <DialogDescription>
            You announce that you left in its guestbook, and it leaves your
            community list on every device. Its messages are removed from this
            device. You can come back only with a new invite.
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter className="gap-2">
          <Button
            ref={cancelButton}
            variant="outline"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={onConfirm}>
            {busy && <Loader2 className="size-3 animate-spin" />}
            Leave community
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * CORD-04 §6: an authorized Kick "asks their client to leave", and "a
 * compliant client tears the Community down locally". Grimoire asks first:
 * the Kick is a moderator's word, and leaving is written to every device.
 */
export function KickedBanner({ onLeave }: { onLeave?: () => void }) {
  return (
    <div className="flex items-start gap-2 border-b border-dotted bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      <p className="flex-1">
        A moderator removed you from this community. You still hold its keys,
        but it asks you to leave.
      </p>
      {onLeave && (
        <Button size="sm" variant="outline" className="h-6" onClick={onLeave}>
          Leave community
        </Button>
      )}
    </div>
  );
}
