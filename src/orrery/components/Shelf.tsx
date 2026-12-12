import { Carousel } from "@astryxdesign/core/Carousel";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { AppIcon } from "./AppIcon";
import { KIND_LABEL } from "../copy";
import type { OrreryApp, ShelfModel } from "../types";

export interface ShelfProps {
  shelf: ShelfModel;
  state?: "ready" | "loading" | "empty";
  onOpen?: (app: OrreryApp) => void;
}

/**
 * A row of the store. Each shelf is what one spell found, so its title is
 * the spell's. The row runs off the edge: that is how it says there is more.
 */
export function Shelf({ shelf, state = "ready", onOpen }: ShelfProps) {
  return (
    <section className="tal-shelf" aria-label={shelf.title} data-state={state}>
      <h3 className="tal-shelf__title">{shelf.title}</h3>
      {state === "empty" ? (
        <p className="tal-shelf__empty">
          Nobody you follow has published an app or a site yet.
        </p>
      ) : (
        <Carousel
          label={shelf.title}
          hasButtons={false}
          hasEdgeFade={false}
          gap={3}
          padding={3}
          className="tal-shelf__row"
        >
          {state === "loading"
            ? Array.from({ length: 5 }, (_, index) => (
                <div key={index} className="tal-shelf__item" aria-hidden="true">
                  <Skeleton
                    width={58}
                    height={58}
                    radius="rounded"
                    index={index}
                  />
                  <Skeleton width={64} height={12} radius={1} index={index} />
                </div>
              ))
            : shelf.apps.map((app) => (
                <div key={app.id} className="tal-shelf__item">
                  <AppIcon app={app} onOpen={onOpen} />
                  <span className="tal-caption">
                    {KIND_LABEL[app.kind]} by {app.publisher}
                  </span>
                </div>
              ))}
        </Carousel>
      )}
    </section>
  );
}
