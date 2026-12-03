import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CLOSE_WINDOW_ATTRIBUTE } from "@/core/window-focus";

/**
 * How long the confirmation stays armed before the button reverts to the
 * plain X. Long enough to read and press again, short enough that a stray
 * first click has expired by the time the pointer comes back.
 */
export const CLOSE_CONFIRM_TIMEOUT_MS = 3000;

interface CloseWindowButtonProps {
  onClose: () => void;
}

/**
 * The close control of a window toolbar, with an inline confirmation.
 *
 * A window is built from a typed command, so one closed by a stray click next
 * to "More actions" is tedious to get back. The first activation only arms the
 * button — it grows into a labelled "Close?" — and the second one closes. It
 * disarms on its own after {@link CLOSE_CONFIRM_TIMEOUT_MS}, on Escape, and
 * when focus leaves it.
 *
 * It is the same `<button>` in both states, so keyboard focus stays put and
 * Enter/Space twice closes the window, exactly like two clicks.
 */
export function CloseWindowButton({ onClose }: CloseWindowButtonProps) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), CLOSE_CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  const handleClick = () => {
    if (armed) {
      onClose();
    } else {
      setArmed(true);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (armed && event.key === "Escape") {
      // Only this press is ours: don't let it also dismiss whatever else
      // listens for Escape.
      event.stopPropagation();
      setArmed(false);
    }
  };

  return (
    <>
      <Button
        variant={armed ? "destructive" : "link"}
        size={armed ? "sm" : "icon"}
        className={cn(
          armed
            ? "mx-1 h-8 gap-1 px-2 text-sm md:h-7 md:text-xs"
            : "h-10 w-10 md:h-9 md:w-9 text-muted-foreground",
        )}
        {...{ [CLOSE_WINDOW_ATTRIBUTE]: "" }}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onBlur={() => setArmed(false)}
        title={armed ? "Click again to close window" : "Close window"}
        aria-label={armed ? "Confirm close window" : "Close window"}
      >
        <X className="size-5 md:size-4" />
        {armed && <span>Close?</span>}
      </Button>
      <span role="status" className="sr-only">
        {armed ? "Press again to close this window" : ""}
      </span>
    </>
  );
}
