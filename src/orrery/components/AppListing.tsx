import { Button } from "@astryxdesign/core/Button";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Check, X } from "lucide-react";
import { AppIcon } from "./AppIcon";
import { capabilityWords, KIND_LABEL, versionDate } from "../copy";
import type { OrreryApp, Verification } from "../types";

export interface AppListingProps {
  app: OrreryApp;
  /** Already on Home: the action is Open, not Add to Home. */
  isOnHome?: boolean;
  /** Signed in to read only: the app can read, and can't post. */
  isReadOnly?: boolean;
  verification?: Verification;
  onAdd?: (app: OrreryApp) => void;
  onOpen?: (app: OrreryApp) => void;
}

/**
 * An app's page in the store: what it is, who published it, what it can do
 * in plain words, and whether what you would run matches what they
 * published.
 */
export function AppListing({
  app,
  isOnHome = false,
  isReadOnly = true,
  verification = "checked",
  onAdd,
  onOpen,
}: AppListingProps) {
  const failed = verification === "failed";
  const noun = app.kind === "site" ? "site" : "app";
  return (
    <article
      className="tal-listing"
      aria-label={`${app.name}, ${KIND_LABEL[app.kind]}`}
    >
      <header className="tal-listing__head">
        <AppIcon
          app={app}
          state={failed ? "broken" : "default"}
          isLabelHidden
        />
        <div className="tal-listing__names">
          <h3 className="tal-listing__name">{app.name}</h3>
          <p className="tal-caption">
            {KIND_LABEL[app.kind]} by {app.publisher} ·{" "}
            {versionDate(app.updatedAt)}
          </p>
        </div>
      </header>

      <p className="tal-listing__summary">{app.summary}</p>

      {isOnHome ? (
        <Button
          label="Open"
          variant="primary"
          size="lg"
          width="100%"
          isDisabled={failed}
          onClick={() => onOpen?.(app)}
        />
      ) : (
        <Button
          label="Add to Home"
          variant="primary"
          size="lg"
          width="100%"
          isDisabled={failed}
          onClick={() => onAdd?.(app)}
        />
      )}

      <section className="tal-listing__section">
        <h4 className="tal-listing__heading">What it can do</h4>
        <ul className="tal-listing__can">
          {app.capabilities.map((capability) => (
            <li key={capability}>{capabilityWords(capability, isReadOnly)}</li>
          ))}
        </ul>
        {isReadOnly ? (
          <p className="tal-listing__note">
            You're signed in to read. This {noun} can read, and it can't post.
          </p>
        ) : null}
      </section>

      <p className="tal-check" data-verification={verification}>
        <span className="tal-check__mark" aria-hidden="true">
          {verification === "checked" ? (
            <Check strokeWidth={2.2} />
          ) : verification === "checking" ? (
            <Spinner size="sm" shade="inherit" aria-label="Checking" />
          ) : (
            <X strokeWidth={2.2} />
          )}
        </span>
        {verification === "checked"
          ? `Checked: matches what ${app.publisher} published`
          : verification === "checking"
            ? `Checking it against what ${app.publisher} published`
            : `Couldn't be verified. It doesn't match what ${app.publisher} published, so it won't open.`}
      </p>
    </article>
  );
}
