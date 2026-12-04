import { MosaicWindow, type MosaicPath } from "react-mosaic-component";
import { WindowInstance } from "@/types/app";
import { WindowToolbar } from "./WindowToolbar";
import { WindowRenderer } from "./WindowRenderer";
import { useDynamicWindowTitle } from "./DynamicWindowTitle";
import { ErrorBoundary } from "./ErrorBoundary";
import { useAtomValue } from "jotai";
import { focusedWindowIdAtom, WINDOW_ID_ATTRIBUTE } from "@/core/window-focus";

interface WindowTileProps {
  id: string;
  window: WindowInstance;
  path: MosaicPath;
  onClose: (id: string) => void;
  onEditCommand: () => void; // Callback to open CommandLauncher
}

export function WindowTile({
  id,
  window,
  path,
  onClose,
  onEditCommand,
}: WindowTileProps) {
  const { title, icon, tooltip } = useDynamicWindowTitle(window);
  const Icon = icon;
  const isFocused = useAtomValue(focusedWindowIdAtom) === id;

  // Convert title to string for MosaicWindow (which only accepts strings)
  // The actual title (with React elements) is rendered in the custom toolbar
  const titleString =
    typeof title === "string"
      ? title
      : tooltip || window.title || window.appId.toUpperCase();

  // Custom toolbar renderer to include icon
  const renderToolbar = () => {
    return (
      <div
        className="mosaic-window-toolbar draggable flex items-center justify-between w-full outline-none"
        // The handle keyboard shortcuts find this window by, and focus when
        // moving between windows (issue #21).
        {...{ [WINDOW_ID_ATTRIBUTE]: id }}
        // State only: nothing styles it. The focused window draws no marker
        // (the inset top line #414 added was removed at the owner's request);
        // keyboard focus keeps the ordinary focus-visible outline.
        data-focused={isFocused || undefined}
        tabIndex={-1}
      >
        <div className="mosaic-window-title flex items-center gap-2 flex-1">
          {Icon && (
            <span title={tooltip} className="flex-shrink-0">
              <Icon className="size-4 text-muted-foreground" />
            </span>
          )}
          <span className="truncate" title={tooltip}>
            {title}
          </span>
        </div>
        <WindowToolbar
          window={window}
          windowName={titleString}
          onClose={() => onClose(id)}
          onEditCommand={onEditCommand}
        />
      </div>
    );
  };

  return (
    <MosaicWindow path={path} title={titleString} renderToolbar={renderToolbar}>
      <ErrorBoundary level="window">
        <WindowRenderer window={window} onClose={() => onClose(id)} />
      </ErrorBoundary>
    </MosaicWindow>
  );
}
