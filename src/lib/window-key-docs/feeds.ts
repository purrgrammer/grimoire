import type { WindowKeyDocs } from "./types";

/** Event feeds and single events. Keyed by appId. */
export const FEEDS_KEY_DOCS: Record<string, WindowKeyDocs> = {
  req: {
    items: "events",
    open: "Open the selected event",
    info: "Selected event's JSON, or the query when none is selected",
    copy: "Copy the selected event's ID",
    refresh: "Ask the relays again",
  },
  count: {
    items: "relays (when counting on several)",
    open: "Open the selected relay",
    copy: "Copy the selected relay's URL",
    refresh: "Count again",
  },
  open: {
    info: "Show the event's JSON",
    copy: "Copy the event's ID",
  },
  log: {
    items: "log entries",
    open: "Expand or collapse the selected entry",
    info: "JSON of the selected published event",
    copy: "Copy the selected published event's ID",
  },
};
