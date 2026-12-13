import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Switch } from "@astryxdesign/core/Switch";
import { AppIcon } from "./AppIcon";
import { Sheet } from "./Sheet";
import { MODES, type Mode } from "../theme/theme";
import type { OrreryApp } from "../types";

const DOCK_SIZES = [3, 4, 5] as const;

export interface CustomizeFormProps {
  mode: Mode;
  onModeChange: (mode: Mode) => void;
  dock: (OrreryApp | null)[];
  onDockChange: (dock: (OrreryApp | null)[]) => void;
  showNames: boolean;
  onShowNamesChange: (showNames: boolean) => void;
}

const resize = (dock: (OrreryApp | null)[], size: number) =>
  Array.from({ length: size }, (_, index) => dock[index] ?? null);

function move<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * Make it yours: the stone (theme) and the dock. Everything here is a
 * choice that stays on this device. The content of CustomizeSheet; the
 * specimen also shows it at rest.
 */
export function CustomizeForm({
  mode,
  onModeChange,
  dock,
  onDockChange,
  showNames,
  onShowNamesChange,
}: CustomizeFormProps) {
  return (
    <div className="tal-form">
      <h3 className="tal-form__title">Make it yours</h3>

      <section className="tal-form__group">
        <h4 className="tal-form__heading">Stone</h4>
        <SegmentedControl
          label="Theme"
          value={mode}
          onChange={(value) => onModeChange(value as Mode)}
          layout="fill"
          size="lg"
        >
          {MODES.map((option) => (
            <SegmentedControlItem
              key={option.id}
              value={option.id}
              label={option.label}
            />
          ))}
        </SegmentedControl>
      </section>

      <section className="tal-form__group">
        <h4 className="tal-form__heading">Dock</h4>
        <SegmentedControl
          label="Dock slots"
          value={String(dock.length)}
          onChange={(value) => onDockChange(resize(dock, Number(value)))}
          layout="fill"
          size="lg"
        >
          {DOCK_SIZES.map((size) => (
            <SegmentedControlItem
              key={size}
              value={String(size)}
              label={`${size} slots`}
            />
          ))}
        </SegmentedControl>
        <ol className="tal-dockedit">
          {dock.map((app, index) => (
            <li
              key={app ? app.id : `empty-${index}`}
              className="tal-dockedit__row"
            >
              {app ? (
                <AppIcon app={app} isLabelHidden />
              ) : (
                <span className="tal-dock__empty" aria-hidden="true" />
              )}
              <span className="tal-dockedit__name">
                {app ? app.name : "Empty slot"}
              </span>
              <button
                type="button"
                className="tal-frame__control"
                aria-label={`Move ${app ? app.name : "empty slot"} earlier`}
                disabled={index === 0}
                onClick={() => onDockChange(move(dock, index, index - 1))}
              >
                <ArrowUp strokeWidth={1.8} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="tal-frame__control"
                aria-label={`Move ${app ? app.name : "empty slot"} later`}
                disabled={index === dock.length - 1}
                onClick={() => onDockChange(move(dock, index, index + 1))}
              >
                <ArrowDown strokeWidth={1.8} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="tal-frame__control"
                aria-label={
                  app ? `Take ${app.name} out of the dock` : "Slot is empty"
                }
                disabled={!app}
                onClick={() =>
                  onDockChange(
                    dock.map((slot, slotIndex) =>
                      slotIndex === index ? null : slot,
                    ),
                  )
                }
              >
                <Minus strokeWidth={1.8} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
        <Switch
          label="Show names under seals"
          value={showNames}
          onChange={(checked) => onShowNamesChange(checked)}
          labelSpacing="spread"
          labelPosition="start"
          width="100%"
        />
      </section>
    </div>
  );
}

export interface CustomizeSheetProps extends CustomizeFormProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}

export function CustomizeSheet({
  isOpen,
  onOpenChange,
  ...form
}: CustomizeSheetProps) {
  return (
    <Sheet label="Make it yours" isOpen={isOpen} onOpenChange={onOpenChange}>
      <CustomizeForm {...form} />
    </Sheet>
  );
}
