import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Minus, MoveDiagonal2 } from "lucide-react";
import type { Post, WidgetModel, WidgetState } from "../types";

export interface WidgetProps {
  widget: WidgetModel;
  state?: WidgetState;
  isEditing?: boolean;
  onRetry?: () => void;
  onRemove?: (widget: WidgetModel) => void;
  /** Step to the next size. */
  onResize?: (widget: WidgetModel) => void;
}

const SIZE_WORD = { small: "Small", medium: "Medium", large: "Large" } as const;

function PostRow({ post }: { post: Post }) {
  return (
    <li className="tal-post">
      <span className="tal-post__author">{post.author}</span>
      <span className="tal-post__ago">{post.ago}</span>
      <p className="tal-post__text">{post.text}</p>
    </li>
  );
}

/**
 * A widget: what a spell found, on Home.
 *
 * Small is one number. Medium is the three latest posts. Large is a live
 * feed, and says so with the fresh dot. Each size has the same three other
 * states: loading keeps the shape of what is coming, empty and error say
 * what happened and what to do next.
 */
export function Widget({
  widget,
  state = "ready",
  isEditing = false,
  onRetry,
  onRemove,
  onResize,
}: WidgetProps) {
  const { size, title } = widget;
  const posts = widget.posts ?? [];
  const isLive = size === "large" && state === "ready";

  return (
    <section
      className="tal-widget"
      data-size={size}
      data-state={state}
      data-editing={isEditing || undefined}
      aria-label={`${title}, ${SIZE_WORD[size].toLowerCase()} widget`}
      aria-busy={state === "loading" || undefined}
    >
      <header className="tal-widget__head">
        <h3 className="tal-widget__title">{title}</h3>
        {isLive ? (
          <span className="tal-live">
            <span className="tal-live__dot" aria-hidden="true" />
            Live
          </span>
        ) : null}
      </header>

      {state === "loading" ? (
        <div className="tal-widget__body" data-testid="widget-loading">
          {size === "small" ? (
            <Skeleton width={72} height={64} radius={2} />
          ) : (
            Array.from({ length: size === "medium" ? 3 : 5 }, (_, index) => (
              <Skeleton key={index} height={36} radius={2} index={index} />
            ))
          )}
        </div>
      ) : null}

      {state === "empty" ? (
        <EmptyState
          isCompact
          headingLevel={4}
          title="Nothing yet"
          description="This fills in when people you follow post."
        />
      ) : null}

      {state === "error" ? (
        <div className="tal-widget__body tal-widget__trouble" role="alert">
          <p>Couldn't load this. The relays didn't answer.</p>
          <Button label="Try again" size="sm" onClick={onRetry} />
        </div>
      ) : null}

      {state === "ready" && size === "small" ? (
        <p className="tal-widget__reading">
          <span className="tal-reading">{widget.count ?? 0}</span>
          <span className="tal-widget__unit">{widget.countLabel}</span>
        </p>
      ) : null}

      {state === "ready" && size !== "small" ? (
        <ul className="tal-widget__posts">
          {(size === "medium" ? posts.slice(0, 3) : posts).map((post) => (
            <PostRow key={post.id} post={post} />
          ))}
        </ul>
      ) : null}

      {isEditing ? (
        <div className="tal-widget__edit">
          <button
            type="button"
            className="tal-seal__remove tal-seal__remove--static"
            aria-label={`Remove ${title} widget`}
            onClick={() => onRemove?.(widget)}
          >
            <Minus strokeWidth={2.5} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tal-widget__resize"
            aria-label={`Resize ${title} widget. Now ${SIZE_WORD[size].toLowerCase()}`}
            onClick={() => onResize?.(widget)}
          >
            <MoveDiagonal2 strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </section>
  );
}
