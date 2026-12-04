import { X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CLOSE_WINDOW_ATTRIBUTE } from "@/core/window-focus";
import { useSettings } from "@/hooks/useSettings";

interface CloseWindowButtonProps {
  onClose: () => void;
  /** What the window is called, so the confirmation can say which one. */
  windowName?: string;
}

/**
 * The close control of a window toolbar.
 *
 * By default one activation closes the window. With "Confirm before closing a
 * window" on in Settings (`windows.confirmClose`), it opens a confirm dialog
 * instead: a window is built from a typed command, so one closed by a stray
 * click next to "More actions" is tedious to get back. The dialog names the
 * window, starts with focus on Close so Enter confirms, Escape cancels, and
 * focus returns to this button — in its window — on cancel.
 *
 * The `k` shortcut presses this same button (`useKeyboardShortcuts`), so the
 * setting governs both. While the dialog is open it owns the keyboard: the
 * single-key shortcuts skip any open `role="dialog"`.
 */
export function CloseWindowButton({
  onClose,
  windowName,
}: CloseWindowButtonProps) {
  const { settings } = useSettings();
  const confirm = settings?.windows?.confirmClose ?? false;
  const [open, setOpen] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);

  const handleClick = () => {
    if (confirm) {
      setOpen(true);
    } else {
      onClose();
    }
  };

  const handleConfirm = () => {
    setOpen(false);
    onClose();
  };

  return (
    <>
      <Button
        ref={closeButton}
        variant="link"
        size="icon"
        className="h-10 w-10 md:h-9 md:w-9 text-muted-foreground"
        {...{ [CLOSE_WINDOW_ATTRIBUTE]: "" }}
        onClick={handleClick}
        title="Close window"
        aria-label="Close window"
        aria-haspopup={confirm ? "dialog" : undefined}
      >
        <X className="size-5 md:size-4" />
      </Button>
      {confirm && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            className="max-w-[calc(100%-2rem)] sm:max-w-sm"
            onOpenAutoFocus={(event) => {
              // Enter confirms: the destructive action takes focus, not the
              // first button in DOM order.
              event.preventDefault();
              confirmButton.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              // The dialog has no Radix trigger (`k` opens it too), so put
              // focus back on the X ourselves: that is in the window, which
              // keeps it the focused one. After a confirm the X is gone with
              // its window and this is a no-op.
              event.preventDefault();
              closeButton.current?.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle className="break-words">
                {windowName ? `Close "${windowName}"?` : "Close this window?"}
              </DialogTitle>
              <DialogDescription>
                The window leaves this tab. Its command can be run again to open
                it anew.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                ref={confirmButton}
                variant="destructive"
                onClick={handleConfirm}
              >
                Close window
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
