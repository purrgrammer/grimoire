/**
 * The conversation pane when nothing can be opened: no Community, or none
 * of its Channels readable with the keys held.
 *
 * It carries the same `h-8` header row every other pane has whenever the
 * sidebar is out of sight (a phone, where it lives in a sheet, or a desktop
 * that collapsed it). Without that row the sidebar toggle is gone with it,
 * and Invites, Direct messages and Groups can't be reached.
 */

import type { ReactNode } from "react";

export function EmptyConversationPane({
  headerPrefix,
  children,
}: {
  /** The sidebar toggle; omitted while the sidebar is on screen. */
  headerPrefix?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col">
      {headerPrefix && (
        <div className="flex h-8 shrink-0 items-center gap-1 border-b px-1.5">
          {headerPrefix}
        </div>
      )}
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
        <p className="max-w-sm">{children}</p>
      </div>
    </div>
  );
}
