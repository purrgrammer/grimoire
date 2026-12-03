import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { useAtomValue } from "jotai";
import { useGrimoire } from "@/core/state";
import { focusedWindowIdAtom } from "@/core/window-focus";
import {
  SHORTCUT_GROUPS,
  isApplePlatform,
  type ShortcutGroup,
} from "@/lib/keyboard-shortcuts";
import { windowKeyShortcuts } from "@/lib/window-key-docs";

interface KeyboardShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The `?` cheat sheet. */
export function KeyboardShortcutsDialog({
  open,
  onOpenChange,
}: KeyboardShortcutsDialogProps) {
  const apple = isApplePlatform();
  const labels: Record<string, string> = {
    mod: apple ? "⌘" : "Ctrl",
    alt: apple ? "⌥" : "Alt",
    shift: apple ? "⇧" : "Shift",
  };

  // The keys of the focused window: they differ per window type, so the sheet
  // lists the ones that apply where the user is.
  const { state } = useGrimoire();
  const focusedWindowId = useAtomValue(focusedWindowIdAtom);
  const focusedAppId = focusedWindowId
    ? state.windows[focusedWindowId]?.appId
    : undefined;
  const windowShortcuts = focusedAppId ? windowKeyShortcuts(focusedAppId) : [];
  const groups: ShortcutGroup[] = [
    ...SHORTCUT_GROUPS,
    {
      title: focusedAppId
        ? `In the focused window (${focusedAppId})`
        : "In the focused window",
      shortcuts:
        windowShortcuts.length > 0
          ? windowShortcuts
          : [
              {
                keys: ["R", "I", "C", "↑", "↓"],
                description: focusedAppId
                  ? "This window has no keys of its own"
                  : "Refresh, info, copy and item selection — focus a window to see its keys, or read man <command>",
              },
            ],
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            Single keys work whenever you are not typing in a field.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          {groups.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {group.title}
              </h3>
              <dl className="flex flex-col">
                {group.shortcuts.map((shortcut) => (
                  <div
                    key={shortcut.description}
                    className="flex items-center justify-between gap-4 border-b border-border/50 py-1.5 last:border-b-0"
                  >
                    <dt className="text-sm">{shortcut.description}</dt>
                    <dd className="flex-shrink-0">
                      <KbdGroup>
                        {shortcut.keys.map((key) => (
                          <Kbd key={key}>{labels[key] ?? key}</Kbd>
                        ))}
                      </KbdGroup>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
