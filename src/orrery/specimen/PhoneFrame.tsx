import type { ReactNode } from "react";

/**
 * A phone to show a scene in. On a wide screen it is a frame; on a phone the
 * frame goes away and the scene is the screen.
 */
export function PhoneFrame({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="tal-phone" role="group" aria-label={label}>
      <div className="tal-phone__screen">{children}</div>
    </div>
  );
}
