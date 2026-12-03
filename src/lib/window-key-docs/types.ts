/**
 * What the per-window keys do in one kind of window, in words — the source for
 * the `?` cheat sheet and the KEYS section of `man <command>`.
 *
 * A key the viewer does not register is simply absent here; a test per viewer
 * holds the two in step.
 */
export interface WindowKeyDocs {
  /** What ↑/↓ walk, plural and lower-case: "events", "relays". */
  items?: string;
  /** `Enter` on the selected item. */
  open?: string;
  /** `i`. */
  info?: string;
  /** `c`. */
  copy?: string;
  /** `r`. */
  refresh?: string;
}
