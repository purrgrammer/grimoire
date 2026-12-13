import { Plus } from "lucide-react";
import { AppIcon } from "./AppIcon";
import type { OrreryApp } from "../types";

export interface DockProps {
  /** One entry per slot; `null` is an empty slot. Four by default. */
  slots: (OrreryApp | null)[];
  isEditing?: boolean;
  badges?: Record<string, number>;
  onOpen?: (app: OrreryApp) => void;
  onRemove?: (app: OrreryApp) => void;
  onHold?: (app: OrreryApp) => void;
  /** Called with the slot's index when an empty slot is chosen. */
  onFill?: (slot: number) => void;
}

/**
 * The dock: a well in the stone at the bottom of Home, holding the seals you
 * reach for most. The number of slots is the caller's; an empty one is an
 * open ring you can fill.
 */
export function Dock({
  slots,
  isEditing = false,
  badges = {},
  onOpen,
  onRemove,
  onHold,
  onFill,
}: DockProps) {
  return (
    <nav
      className="tal-dock"
      aria-label="Dock"
      data-editing={isEditing || undefined}
    >
      <ul className="tal-dock__slots">
        {slots.map((app, index) => (
          <li key={app ? app.id : `empty-${index}`} className="tal-dock__slot">
            {app ? (
              <AppIcon
                app={app}
                badge={badges[app.id]}
                isEditing={isEditing}
                isLabelHidden
                onOpen={onOpen}
                onRemove={onRemove}
                onHold={onHold}
              />
            ) : (
              <button
                type="button"
                className="tal-dock__empty"
                aria-label={`Empty dock slot ${index + 1}. Add an app`}
                onClick={() => onFill?.(index)}
              >
                <Plus strokeWidth={1.6} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}
