import { Minus } from "lucide-react";
import { Spinner } from "@astryxdesign/core/Spinner";
import { appIconName } from "../copy";
import { useHold } from "../hooks/useHold";
import { tokens } from "../theme/tokens";
import type { AppIconState, OrreryApp } from "../types";

export interface AppIconProps {
  app: OrreryApp;
  state?: AppIconState;
  /** How many fresh things it has. Shown as the cinnabar dot. */
  badge?: number;
  /** Edit mode: the seal stays lifted and offers a remove control. */
  isEditing?: boolean;
  /** Hide the name under the seal (the dock can). */
  isLabelHidden?: boolean;
  onOpen?: (app: OrreryApp) => void;
  onRemove?: (app: OrreryApp) => void;
  /** Called when a hold completes. Home uses it to start editing. */
  onHold?: (app: OrreryApp) => void;
}

/**
 * An app on Home, drawn as a seal.
 *
 * A whole disc is an app; a disc inside its own ring is a site; an open
 * dashed disc couldn't be verified. Built-in views carry a glyph, published
 * apps the first letter of their name. The accessible name says all of it in
 * words, so nothing depends on reading the shape.
 */
export function AppIcon({
  app,
  state = "default",
  badge,
  isEditing = false,
  isLabelHidden = false,
  onOpen,
  onRemove,
  onHold,
}: AppIconProps) {
  const hold = useHold(onHold ? () => onHold(app) : undefined);
  const Glyph = app.glyph;
  const isBroken = state === "broken";
  const isLoading = state === "loading";

  return (
    <div
      className="tal-seal"
      data-kind={app.kind}
      data-state={state}
      data-editing={isEditing || undefined}
      data-holding={hold.isHolding || undefined}
    >
      <button
        type="button"
        className="tal-seal__button"
        aria-label={appIconName(app, { state, badge })}
        aria-busy={isLoading || undefined}
        onClick={() => {
          if (hold.consumeClick() || isEditing) return;
          onOpen?.(app);
        }}
        {...hold.handlers}
      >
        <span className="tal-seal__disc">
          {isBroken ? (
            <span className="tal-seal__letter">?</span>
          ) : isLoading ? (
            <Spinner size="md" shade="inherit" aria-label="Opening" />
          ) : app.kind === "system" ? (
            <Glyph
              className="tal-seal__glyph"
              strokeWidth={tokens.seal.glyphStroke}
              aria-hidden="true"
            />
          ) : (
            <span className="tal-seal__letter">{app.name.charAt(0)}</span>
          )}
        </span>
        {badge ? (
          <span className="tal-seal__dot" aria-hidden="true">
            {badge > 9 ? "9+" : badge}
          </span>
        ) : null}
        {isLabelHidden ? null : (
          <span className="tal-seal__label" aria-hidden="true">
            {app.name}
          </span>
        )}
      </button>
      {isEditing ? (
        <button
          type="button"
          className="tal-seal__remove"
          aria-label={`Remove ${app.name}`}
          onClick={() => onRemove?.(app)}
        >
          <Minus strokeWidth={2.5} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
