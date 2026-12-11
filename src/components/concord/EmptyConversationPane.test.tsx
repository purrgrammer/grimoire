/**
 * At 390px with no Communities the Concord view showed no header, so the
 * sidebar sheet (Invites, Direct messages, Groups) could not be opened.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { EmptyConversationPane } from "./EmptyConversationPane";
import { emptyPaneShowsToggle } from "./empty-pane";

describe("the empty conversation pane", () => {
  it("carries the sidebar toggle whenever the sidebar is out of sight", () => {
    expect(emptyPaneShowsToggle(true, true)).toBe(true);
    expect(emptyPaneShowsToggle(false, false)).toBe(true);
    expect(emptyPaneShowsToggle(false, true)).toBe(false);
  });

  it("renders the toggle in a header row above the message", () => {
    const html = renderToStaticMarkup(
      <EmptyConversationPane
        headerPrefix={<button type="button">Show channels</button>}
      >
        No channels here can be opened with the keys you hold.
      </EmptyConversationPane>,
    );
    expect(html.indexOf("Show channels")).toBeGreaterThan(-1);
    expect(html.indexOf("Show channels")).toBeLessThan(
      html.indexOf("No channels here"),
    );
  });
});
