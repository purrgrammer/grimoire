import type { ReactNode } from "react";
import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { Lip } from "./Lip";

export interface SheetProps {
  label: string;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  /** `form` keeps typed text safe from a stray swipe or a tap outside. */
  purpose?: "info" | "form";
  children: ReactNode;
}

/**
 * A sheet that rises from the bottom edge. The behaviour is Astryx's
 * BottomSheet: it follows the finger 1:1 from its top edge, lets go on
 * distance or speed, can be caught mid-flight, traps and returns focus, and
 * fades instead of travelling under reduced motion. The look (stone, the
 * sheet radius, the lip) comes from our tokens.
 */
export function Sheet({
  label,
  isOpen,
  onOpenChange,
  purpose = "info",
  children,
}: SheetProps) {
  return (
    <BottomSheet
      label={label}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      purpose={purpose}
      height="hug"
      padding={0}
    >
      <div className="tal-sheet__content">{children}</div>
    </BottomSheet>
  );
}

/**
 * The same sheet, drawn in place and at rest: what the specimen shows inside
 * a phone frame, where a real sheet would cover the page.
 */
export function SheetAtRest({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="tal-sheet" role="group" aria-label={label}>
      <Lip />
      <div className="tal-sheet__content">{children}</div>
    </div>
  );
}
