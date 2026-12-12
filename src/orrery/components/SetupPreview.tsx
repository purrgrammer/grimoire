import { Button } from "@astryxdesign/core/Button";
import { AppIcon } from "./AppIcon";
import type { SetupModel } from "../types";

export interface SetupPreviewProps {
  setup: SetupModel;
  state?: "ready" | "added";
  onAdd?: (setup: SetupModel) => void;
}

/**
 * A setup: someone's spellbook, read as pages you can add to Home. It shows
 * each page with its apps and feeds, calls out the apps you don't have yet
 * with the fresh dot, and says what adding it will not do.
 */
export function SetupPreview({
  setup,
  state = "ready",
  onAdd,
}: SetupPreviewProps) {
  const count = setup.pages.length;
  const pagesWord = count === 1 ? "1 page" : `${count} pages`;
  const fresh = new Set(setup.newAppIds);
  return (
    <article
      className="tal-setup"
      aria-label={`${setup.name}, a setup by ${setup.author}`}
    >
      <header>
        <h3 className="tal-setup__name">{setup.name}</h3>
        <p className="tal-caption">
          A setup by {setup.author} · {setup.summary}
        </p>
      </header>

      <ol className="tal-setup__pages">
        {setup.pages.map((page) => (
          <li key={page.name} className="tal-setup__page">
            <h4 className="tal-setup__page-name">{page.name}</h4>
            <ul className="tal-setup__apps">
              {page.apps.map((app) => (
                <li key={app.id}>
                  <AppIcon
                    app={app}
                    badge={fresh.has(app.id) ? 1 : undefined}
                  />
                </li>
              ))}
            </ul>
            <ul className="tal-setup__feeds">
              {page.feeds.map((feed) => (
                <li key={feed}>{feed}</li>
              ))}
            </ul>
          </li>
        ))}
      </ol>

      <p className="tal-setup__new">
        <span className="tal-live__dot" aria-hidden="true" />
        {fresh.size === 1
          ? "1 app is new to you. It gets added with the pages."
          : `${fresh.size} apps are new to you. They get added with the pages.`}
      </p>

      {state === "added" ? (
        <p className="tal-setup__done" role="status">
          Added. The new pages are after your own.
        </p>
      ) : (
        <Button
          label={`Add ${pagesWord}`}
          variant="primary"
          size="lg"
          width="100%"
          onClick={() => onAdd?.(setup)}
        />
      )}
      <p className="tal-setup__note">Your pages stay as they are.</p>
    </article>
  );
}
