// @vitest-environment jsdom
/**
 * Which per-window keys the event viewers register (issue #21), and what the
 * ones with a behaviour of their own do. Network-facing hooks are replaced;
 * nothing here opens a socket.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { nip19 } from "nostr-tools";
import { renderInWindow } from "@/test/window-keys";
import { documentedWindowKeyActions } from "@/lib/window-key-docs";
import type { NostrEvent } from "@/types/nostr";
import type { LogEntry } from "@/services/event-log";

const note: NostrEvent = {
  id: "a".repeat(64),
  pubkey: "b".repeat(64),
  created_at: 1_700_000_000,
  kind: 1,
  tags: [],
  content: "hello from a test",
  sig: "c".repeat(128),
};

const hoisted = vi.hoisted(() => ({
  event: null as unknown,
  entries: [] as unknown[],
  count: vi.fn(),
  reqEvents: [] as unknown[],
  reqIds: [] as string[],
}));

vi.mock("@/hooks/useNostrEvent", () => ({
  useNostrEvent: () => hoisted.event,
  useNostrEventState: () => ({
    event: hoisted.event,
    status: hoisted.event ? "found" : "loading",
  }),
}));
vi.mock("@/hooks/useReqTimelineEnhanced", () => ({
  useReqTimelineEnhanced: (id: string) => {
    hoisted.reqIds.push(id);
    return {
      events: hoisted.reqEvents,
      loading: false,
      error: null,
      eoseReceived: true,
      relayStates: new Map(),
      overallState: { status: "live" },
    };
  },
}));
vi.mock("@/hooks/useEventLog", () => ({
  useEventLog: () => ({
    entries: hoisted.entries,
    clear: vi.fn(),
    retryFailedRelays: vi.fn(),
    retryRelay: vi.fn(),
    totalCount: hoisted.entries.length,
    typeCounts: {},
  }),
}));
// NIP-11 lookups would be HTTP requests; "unknown" lets COUNT proceed.
vi.mock("@/lib/nip11", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/nip11")>()),
  getRelayInfo: async () => null,
}));
// Virtuoso renders nothing without a measured viewport; list every row.
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: unknown[];
    itemContent: (index: number, item: unknown) => React.ReactNode;
  }) => (
    <div>
      {data.map((item, index) => (
        <div key={index}>{itemContent(index, item)}</div>
      ))}
    </div>
  ),
}));
import { EventDetailViewer } from "./EventDetailViewer";
import { EventLogViewer } from "./EventLogViewer";
import CountViewer from "./CountViewer";
import ReqViewer from "./ReqViewer";
import pool from "@/services/relay-pool";
import { NEVER } from "rxjs";

// COUNT never answers and never opens a socket; each call is recorded.
vi.spyOn(pool, "relay").mockImplementation(((url: string) => {
  hoisted.count(url);
  return { count: () => NEVER, information$: NEVER };
}) as unknown as typeof pool.relay);

// Anything that would reach the network (NIP-11, favicons) fails at once.
vi.stubGlobal(
  "fetch",
  vi.fn(async () => {
    throw new Error("offline in tests");
  }),
);

const writeText = vi.fn(async (_text: string) => {});
Object.defineProperty(navigator, "clipboard", {
  value: { writeText },
  configurable: true,
});

afterEach(() => {
  cleanup();
  writeText.mockClear();
  hoisted.count.mockClear();
  hoisted.event = null;
  hoisted.entries = [];
  hoisted.reqEvents = [];
  hoisted.reqIds = [];
  localStorage.removeItem("grimoire_v6");
});

describe("req (timeline)", () => {
  const second: NostrEvent = { ...note, id: "d".repeat(64), content: "two" };
  const mountReq = () => {
    hoisted.reqEvents = [note, second];
    return renderInWindow(
      <ReqViewer
        filter={{ kinds: [1] }}
        relays={["wss://relay.example.com/"]}
        view="compact"
        windowId="w-test"
      />,
    );
  };

  it("registers every key", () => {
    const view = mountReq();
    expect(view.actions()).toEqual([
      "clearItem",
      "copy",
      "info",
      "nextItem",
      "openItem",
      "previousItem",
      "refresh",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("req"));
  });

  it("selects events and copies the selected one's id", () => {
    const view = mountReq();
    expect(view.press("copy")).toBe(false);

    view.press("nextItem");
    view.press("nextItem");
    expect(view.status()).toBe("Event 2 of 2 selected");
    expect(view.press("copy")).toBe(true);
    expect(nip19.decode(writeText.mock.calls[0][0]).data).toMatchObject({
      id: second.id,
    });
  });

  it("r re-issues the query under a new id and drops the selection", () => {
    const view = mountReq();
    view.press("nextItem");
    const before = hoisted.reqIds.at(-1);

    expect(view.press("refresh")).toBe(true);

    expect(hoisted.reqIds.at(-1)).not.toBe(before);
    expect(view.status()).toBe("");
  });
});

describe("open (event detail)", () => {
  it("registers info and copy, and nothing it has no meaning for", () => {
    hoisted.event = note;
    const view = renderInWindow(
      <EventDetailViewer pointer={{ id: note.id }} />,
    );
    expect(view.actions()).toEqual(["copy", "info"]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("open"));
  });

  it("c copies the event's nevent with kind and author", () => {
    hoisted.event = note;
    const view = renderInWindow(
      <EventDetailViewer pointer={{ id: note.id }} />,
    );

    expect(view.press("copy")).toBe(true);

    const decoded = nip19.decode(writeText.mock.calls[0][0] as string);
    expect(decoded.type).toBe("nevent");
    expect(decoded.data).toMatchObject({ id: note.id, kind: 1 });
  });

  it("i opens the JSON dialog", async () => {
    hoisted.event = note;
    const view = renderInWindow(
      <EventDetailViewer pointer={{ id: note.id }} />,
    );

    expect(view.press("info")).toBe(true);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("declines both while the event is still loading", () => {
    const view = renderInWindow(
      <EventDetailViewer pointer={{ id: note.id }} />,
    );
    expect(view.press("copy")).toBe(false);
    expect(view.press("info")).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("log (event log)", () => {
  const publish = {
    id: "log-1",
    type: "PUBLISH",
    timestamp: 1_700_000_000_000,
    event: note,
    relays: ["wss://relay.example.com/"],
    relayStatus: new Map(),
    status: "success",
    publishId: "p1",
  } as unknown as LogEntry;
  const connect = {
    id: "log-2",
    type: "CONNECT",
    timestamp: 1_700_000_001_000,
    relay: "wss://relay.example.com/",
  } as unknown as LogEntry;

  it("registers navigation, open, info and copy — and no refresh", () => {
    hoisted.entries = [publish, connect];
    const view = renderInWindow(<EventLogViewer />);
    expect(view.actions()).toEqual([
      "clearItem",
      "copy",
      "info",
      "nextItem",
      "openItem",
      "previousItem",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("log"));
  });

  it("walks the entries and announces them", () => {
    hoisted.entries = [publish, connect];
    const view = renderInWindow(<EventLogViewer />);

    view.press("nextItem");
    expect(view.status()).toBe("Log entry 1 of 2 selected");
    view.press("nextItem");
    expect(view.status()).toBe("Log entry 2 of 2 selected");
  });

  it("c copies a publish entry's event id and declines on other entries", () => {
    hoisted.entries = [publish, connect];
    const view = renderInWindow(<EventLogViewer />);

    expect(view.press("copy")).toBe(false); // nothing selected
    view.press("nextItem");
    expect(view.press("copy")).toBe(true);
    expect(writeText.mock.calls[0][0]).toMatch(/^nevent1/);

    view.press("nextItem"); // the connect entry carries no event
    expect(view.press("copy")).toBe(false);
    expect(view.press("info")).toBe(false);
  });
});

describe("count", () => {
  const relays = ["wss://one.example.com/", "wss://two.example.com/"];

  it("registers refresh, relay navigation, open and copy — and no info", () => {
    const view = renderInWindow(
      <CountViewer filter={{ kinds: [1] }} relays={relays} />,
    );
    expect(view.actions()).toEqual([
      "clearItem",
      "copy",
      "nextItem",
      "openItem",
      "previousItem",
      "refresh",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("count"));
  });

  it("r counts again on every relay", async () => {
    const view = renderInWindow(
      <CountViewer filter={{ kinds: [1] }} relays={relays} />,
    );
    await waitFor(() => expect(hoisted.count).toHaveBeenCalledTimes(2));

    expect(view.press("refresh")).toBe(true);

    await waitFor(() => expect(hoisted.count).toHaveBeenCalledTimes(4));
    expect(hoisted.count.mock.calls.slice(2).map(([url]) => url)).toEqual(
      relays,
    );
  });

  it("c copies the selected relay's URL", () => {
    const view = renderInWindow(
      <CountViewer filter={{ kinds: [1] }} relays={relays} />,
    );
    view.press("nextItem");
    view.press("nextItem");

    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith(relays[1]);
  });

  it("has nothing to walk when counting a single relay", () => {
    const view = renderInWindow(
      <CountViewer filter={{ kinds: [1] }} relays={[relays[0]]} />,
    );
    expect(view.press("nextItem")).toBe(false);
  });
});
