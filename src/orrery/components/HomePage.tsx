import { useEffect, useRef, useState } from "react";
import { Carousel, type CarouselHandle } from "@astryxdesign/core/Carousel";
import { useSnapPaging } from "@astryxdesign/core/SnapPaging";
import { Button } from "@astryxdesign/core/Button";
import { AppIcon } from "./AppIcon";
import { PageStrokes } from "./PageStrokes";
import { Widget } from "./Widget";
import type { HomePageModel, OrreryApp, WidgetModel } from "../types";

export interface HomePageProps {
  pages: HomePageModel[];
  isEditing?: boolean;
  onEditingChange?: (isEditing: boolean) => void;
  badges?: Record<string, number>;
  /** Show each app's name under its seal. */
  showNames?: boolean;
  onOpen?: (app: OrreryApp) => void;
  onRemoveApp?: (app: OrreryApp) => void;
  onRemoveWidget?: (widget: WidgetModel) => void;
  onResizeWidget?: (widget: WidgetModel) => void;
}

/**
 * Home: pages of widgets and seals.
 *
 * Swipe between pages (Astryx's Carousel with snap paging: one flick, one
 * page). The next page shows at the edge, which is what says there is one;
 * the strokes below count them. Hold a seal until it lifts to edit; the Edit
 * button does the same for anyone who doesn't hold.
 */
export function HomePage({
  pages,
  isEditing = false,
  onEditingChange,
  badges = {},
  showNames = true,
  onOpen,
  onRemoveApp,
  onRemoveWidget,
  onResizeWidget,
}: HomePageProps) {
  const paging = useSnapPaging();
  const handle = useRef<CarouselHandle>(null);
  const pageRefs = useRef<(HTMLElement | null)[]>([]);
  const [current, setCurrent] = useState(0);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const index = pageRefs.current.indexOf(entry.target as HTMLElement);
          if (index >= 0) setCurrent(index);
        }
      },
      { threshold: 0.6 },
    );
    for (const page of pageRefs.current) if (page) observer.observe(page);
    return () => observer.disconnect();
  }, [pages.length]);

  return (
    <div className="tal-home" data-editing={isEditing || undefined}>
      <div className="tal-home__bar">
        <Button
          label={isEditing ? "Done" : "Edit Home"}
          size="sm"
          variant={isEditing ? "primary" : "ghost"}
          onClick={() => onEditingChange?.(!isEditing)}
        />
      </div>
      <Carousel
        label="Home pages"
        hasSnap={paging}
        hasButtons={false}
        hasEdgeFade={false}
        gap={2}
        handleRef={handle}
        className="tal-home__pages"
      >
        {pages.map((page, index) => (
          <section
            key={page.id}
            ref={(element) => {
              pageRefs.current[index] = element;
            }}
            className="tal-home__page"
            aria-label={`${page.name}, page ${index + 1} of ${pages.length}`}
          >
            <div className="tal-home__widgets">
              {page.widgets.map((widget) => (
                <Widget
                  key={widget.id}
                  widget={widget}
                  isEditing={isEditing}
                  onRemove={onRemoveWidget}
                  onResize={onResizeWidget}
                />
              ))}
            </div>
            <ul className="tal-home__grid">
              {page.apps.map((app) => (
                <li key={app.id}>
                  <AppIcon
                    app={app}
                    badge={badges[app.id]}
                    isEditing={isEditing}
                    isLabelHidden={!showNames}
                    onOpen={onOpen}
                    onRemove={onRemoveApp}
                    onHold={() => onEditingChange?.(true)}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </Carousel>
      <PageStrokes
        names={pages.map((page) => page.name)}
        current={current}
        onSelect={(index) => {
          setCurrent(index);
          handle.current?.scrollTo(index);
        }}
      />
    </div>
  );
}
