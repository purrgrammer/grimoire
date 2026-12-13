import { X } from "lucide-react";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { AppIcon } from "./AppIcon";
import { Lip } from "./Lip";
import { useFlickUp } from "../hooks/useFlickUp";
import { KIND_LABEL } from "../copy";
import type { OrreryApp } from "../types";

export interface AppSwitcherProps {
  apps: OrreryApp[];
  onOpen?: (app: OrreryApp) => void;
  onClose?: (app: OrreryApp) => void;
}

function SwitcherCard({
  app,
  onOpen,
  onClose,
}: {
  app: OrreryApp;
  onOpen?: (app: OrreryApp) => void;
  onClose?: (app: OrreryApp) => void;
}) {
  const flick = useFlickUp(() => onClose?.(app));
  return (
    <li className="tal-card" {...flick}>
      <Lip />
      <div className="tal-card__head">
        <AppIcon app={app} isLabelHidden onOpen={onOpen} />
        <div className="tal-card__names">
          <span className="tal-card__name">{app.name}</span>
          <span className="tal-caption">{KIND_LABEL[app.kind]}</span>
        </div>
        <button
          type="button"
          className="tal-card__close"
          aria-label={`Close ${app.name}`}
          onClick={() => onClose?.(app)}
        >
          <X strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      <div className="tal-card__preview" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </li>
  );
}

/**
 * The open apps, as cards. Flick a card up to close it: it follows the
 * finger, lets go on distance or speed, and can be caught again on its way
 * out. The lip on each card is what says so; the close button is the same
 * action for a keyboard, a mouse, or anyone who would rather tap. The row
 * runs off the edge when there are more.
 */
export function AppSwitcher({ apps, onOpen, onClose }: AppSwitcherProps) {
  if (apps.length === 0) {
    return (
      <div className="tal-switcher tal-switcher--empty">
        <EmptyState
          isCompact
          title="Nothing open"
          description="Apps you open show up here."
        />
      </div>
    );
  }
  return (
    <div className="tal-switcher">
      <ul className="tal-switcher__cards" aria-label="Open apps">
        {apps.map((app) => (
          <SwitcherCard
            key={app.id}
            app={app}
            onOpen={onOpen}
            onClose={onClose}
          />
        ))}
      </ul>
      <p className="tal-caption tal-switcher__hint">
        Flick a card up to close it.
      </p>
    </div>
  );
}
