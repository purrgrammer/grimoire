import type { ReactNode } from "react";
import { ChevronLeft, Ellipsis } from "lucide-react";
import { KIND_LABEL } from "../copy";
import { Lip } from "./Lip";
import { SiteBar } from "./SiteBar";
import type { OrreryApp, Verification } from "../types";

export interface AppFrameProps {
  app: OrreryApp;
  children: ReactNode;
  verification?: Verification;
  onHome?: () => void;
  onDetails?: (app: OrreryApp) => void;
}

/**
 * The chrome around an open app: as little as there can be. Back to Home on
 * the left, the app's name, its details on the right. A site gets its
 * SiteBar under that. The lip at the bottom is the Home bar: the edge you
 * pull up to leave.
 */
export function AppFrame({
  app,
  children,
  verification = "checked",
  onHome,
  onDetails,
}: AppFrameProps) {
  return (
    <div className="tal-frame" data-kind={app.kind}>
      <header className="tal-frame__bar">
        <button
          type="button"
          className="tal-frame__control"
          aria-label="Back to Home"
          onClick={onHome}
        >
          <ChevronLeft strokeWidth={1.8} aria-hidden="true" />
        </button>
        <div className="tal-frame__title">
          <span className="tal-frame__name">{app.name}</span>
          <span className="tal-caption">{KIND_LABEL[app.kind]}</span>
        </div>
        <button
          type="button"
          className="tal-frame__control"
          aria-label={`About ${app.name}`}
          onClick={() => onDetails?.(app)}
        >
          <Ellipsis strokeWidth={1.8} aria-hidden="true" />
        </button>
      </header>
      {app.kind === "site" && app.address ? (
        <SiteBar
          address={app.address}
          publisher={app.publisher}
          verification={verification}
        />
      ) : null}
      <div className="tal-frame__content">{children}</div>
      <button
        type="button"
        className="tal-frame__home"
        aria-label="Go Home"
        onClick={onHome}
      >
        <Lip />
      </button>
    </div>
  );
}
