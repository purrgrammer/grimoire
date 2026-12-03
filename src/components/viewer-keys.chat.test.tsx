// @vitest-environment jsdom
/**
 * Which per-window keys the chat family registers (issue #21), and what each
 * does. `chat` is one appId and three windows, so every window asserts its own
 * explicit list. Adapters, relay hooks and services are replaced; nothing here
 * opens a socket.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { nip19 } from "nostr-tools";
import { of } from "rxjs";
import { renderInWindow } from "@/test/window-keys";
import {
  WINDOW_KEY_DOCS,
  documentedWindowKeyActions,
} from "@/lib/window-key-docs";
import {
  listWindowKeyActions,
  runWindowKeyAction,
} from "@/lib/window-key-actions";
import type { NostrEvent } from "@/types/nostr";
import type {
  Conversation,
  GroupIdentifier,
  Message,
  ProtocolIdentifier,
} from "@/types/chat";
import type { GroupEntry } from "@/hooks/useNip29GroupList";

const RELAY = "wss://groups.example.com/";
const ALICE = "a".repeat(64);
const BOB = "b".repeat(64);

function message(n: number, extra: Partial<Message> = {}): Message {
  const event: NostrEvent = {
    id: String(n).repeat(64),
    pubkey: n % 2 ? ALICE : BOB,
    created_at: 1_700_000_000 + n,
    kind: 9,
    tags: [["h", "room"]],
    content: `message ${n}`,
    sig: "c".repeat(128),
  };
  return {
    id: event.id,
    conversationId: "room",
    author: event.pubkey,
    content: event.content,
    timestamp: event.created_at,
    protocol: "nip-29",
    event,
    ...extra,
  };
}

const hoisted = vi.hoisted(() => ({
  messages: [] as unknown[],
  resolveFails: false,
  resolved: 0,
  idsArePrivate: false,
  groups: [] as unknown[],
  participants: [] as unknown[],
  conversations: [] as unknown[],
  refreshList: vi.fn(),
  refreshCommunity: vi.fn(),
  addWindow: vi.fn(),
}));

// The call windows import the media stack, whose noise-suppression node
// extends a class jsdom does not have. Nothing here ever constructs one.
vi.hoisted(() => {
  (globalThis as Record<string, unknown>).AudioWorkletNode ??= class {};
});

/** Stands in for every protocol adapter: one room, the messages above. */
vi.mock("@/lib/chat/adapters/nip-29-adapter", async () => {
  const { ChatProtocolAdapter } =
    await import("@/lib/chat/adapters/base-adapter");
  class Nip29Adapter extends ChatProtocolAdapter {
    protocol = "nip-29" as const;
    type = "group" as const;
    parseIdentifier() {
      return null;
    }
    async sendMessage() {}
    async sendReaction() {}
    async resolveConversation(named: ProtocolIdentifier) {
      const identifier = named as GroupIdentifier;
      hoisted.resolved++;
      if (hoisted.resolveFails) throw new Error("relay unreachable");
      return {
        id: identifier.value,
        type: "group",
        protocol: "nip-29",
        title: identifier.value,
        participants: [],
        unreadCount: 0,
        metadata: {
          groupId: identifier.value,
          relayUrl: "wss://groups.example.com",
        },
      } satisfies Conversation;
    }
    loadMessages() {
      return of(hoisted.messages as Message[]);
    }
    async loadMoreMessages() {
      return [];
    }
    getCapabilities() {
      return {
        supportsEncryption: false,
        supportsThreading: true,
        supportsModeration: false,
        supportsRoles: false,
        supportsGroupManagement: false,
        canCreateConversations: false,
        requiresRelay: true,
        messageIdsArePrivate: hoisted.idsArePrivate,
      };
    }
    getActions() {
      return [];
    }
    async loadReplyMessage() {
      return null;
    }
  }
  return { Nip29Adapter };
});

// The list waits for a container it can measure; jsdom never paints.
vi.mock("@/components/chat/use-painted-container", () => ({
  usePaintedContainer: () => ({ ref: { current: null }, painted: true }),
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
vi.mock("@/hooks/useNip29GroupList", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useNip29GroupList")>()),
  useNip29GroupList: () => ({
    groupListEvent: { id: "list" },
    groups: hoisted.groups,
  }),
}));
vi.mock("@/hooks/useGroupMetadata", () => ({
  useGroupMetadata: () => undefined,
}));
vi.mock("@/hooks/useNip29Participants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useNip29Participants")>()),
  useGroupParticipants: () => hoisted.participants,
}));

vi.mock("@/hooks/useConcord", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useConcord")>()),
  useConcordCommunities: () => ({
    communities: [],
    status: "ok",
    refresh: hoisted.refreshList,
  }),
  useConcordCommunity: () => ({
    state: undefined,
    loading: false,
    error: undefined,
    refresh: hoisted.refreshCommunity,
  }),
}));
vi.mock("@/hooks/useNip29Groups", () => ({
  useNip29Groups: () => ({
    groups: hoisted.groups,
    loading: false,
    unread: new Map(),
  }),
}));
vi.mock("@/hooks/useDirectMessages", () => ({
  useDirectMessages: () => ({
    conversations: hoisted.conversations,
    status: "ready",
    grantConsent: async () => {},
    refresh: () => {},
    rescan: async () => {},
    markAllRead: async () => {},
  }),
}));
vi.mock("@/core/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/core/state")>()),
  useAddWindow: () => hoisted.addWindow,
}));

import { ChatViewer } from "./ChatViewer";
import { GroupListViewer } from "./GroupListViewer";
import { ConcordViewer } from "./ConcordViewer";
import { Nip29CallViewer } from "./Nip29CallViewer";
import { CallViewer } from "./CallViewer";
import { PostViewer } from "./PostViewer";

// Anything that would reach the network (NIP-11, favicons) fails at once.
vi.stubGlobal(
  "fetch",
  vi.fn(async () => {
    throw new Error("offline in tests");
  }),
);

// jsdom has no media queries; every window here is a desktop one.
vi.stubGlobal(
  "matchMedia",
  vi.fn(() => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })),
);

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const writeText = vi.fn(async (_text: string) => {});
Object.defineProperty(navigator, "clipboard", {
  value: { writeText },
  configurable: true,
});

afterEach(() => {
  cleanup();
  writeText.mockClear();
  hoisted.messages = [];
  hoisted.resolveFails = false;
  hoisted.resolved = 0;
  hoisted.idsArePrivate = false;
  hoisted.groups = [];
  hoisted.participants = [];
  hoisted.conversations = [];
  hoisted.refreshList.mockClear();
  hoisted.refreshCommunity.mockClear();
  hoisted.addWindow.mockClear();
  localStorage.clear();
});

const CONVERSATION_KEYS = [
  "clearItem",
  "copy",
  "info",
  "nextItem",
  "openItem",
  "previousItem",
  "refresh",
];

describe("chat (a conversation)", () => {
  const mount = async () => {
    const view = renderInWindow(
      <ChatViewer
        protocol="nip-29"
        identifier={{ type: "group", value: "room", relays: [RELAY] }}
      />,
    );
    // The conversation resolves on a promise, and the messages after it.
    await act(async () => {});
    await act(async () => {});
    return view;
  };

  it("registers every key, as documented for the appId", async () => {
    hoisted.messages = [message(1), message(2)];
    const view = await mount();
    expect(view.actions()).toEqual(CONVERSATION_KEYS);
    expect(view.actions()).toEqual(documentedWindowKeyActions("chat"));
  });

  it("walks the messages from the newest, skipping day markers", async () => {
    hoisted.messages = [message(1), message(2), message(3)];
    const view = await mount();

    // Either arrow starts at the bottom, where the reader already is.
    expect(view.press("previousItem")).toBe(true);
    expect(view.status()).toBe("Message 3 of 3 selected");
    expect(view.selected()).toContain("message 3");
    view.press("nextItem"); // stops at the end
    expect(view.selected()).toContain("message 3");
    view.press("previousItem");
    view.press("previousItem");
    view.press("previousItem"); // stops at the start
    expect(view.status()).toBe("Message 1 of 3 selected");
    expect(view.selected()).toContain("message 1");
    view.press("nextItem");
    expect(view.selected()).toContain("message 2");

    expect(view.press("clearItem")).toBe(true);
    expect(view.selected()).toBeNull();
    expect(view.press("clearItem")).toBe(false);
    expect(view.press("nextItem")).toBe(true);
    expect(view.selected()).toContain("message 3");
  });

  it("c copies the selected message's nevent, else the chat's id", async () => {
    hoisted.messages = [message(1), message(2)];
    const view = await mount();

    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith("groups.example.com'room");

    view.press("nextItem");
    view.press("nextItem");
    expect(view.press("copy")).toBe(true);
    const decoded = nip19.decode(writeText.mock.calls[1][0]);
    expect(decoded.type).toBe("nevent");
    expect(decoded.data).toMatchObject({ id: "2".repeat(64), kind: 9 });
  });

  it("c declines on a message whose id is private, or still queued", async () => {
    hoisted.messages = [message(1, { delivery: "sending" }), message(2)];
    hoisted.idsArePrivate = true;
    const view = await mount();

    view.press("previousItem");
    expect(view.press("copy")).toBe(false);
    expect(view.press("info")).toBe(true); // JSON stays, as in the row menu

    hoisted.idsArePrivate = false;
    view.press("previousItem"); // the queued one names no event yet
    expect(view.press("copy")).toBe(false);
    expect(view.press("info")).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("i opens the selected message's JSON, and declines with none", async () => {
    hoisted.messages = [message(1)];
    const view = await mount();

    expect(view.press("info")).toBe(false);
    view.press("nextItem");
    expect(view.press("info")).toBe(true);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("Enter toggles the selected message's thread, and declines without one", async () => {
    // 2 and 3 answer 1, so they fold under it; 4 stands alone.
    const root = message(1);
    const reply = (n: number) =>
      message(n, {
        replyTo: { id: root.id },
        threadRoot: root.id,
      });
    hoisted.messages = [root, reply(2), reply(3), message(4)];
    const view = await mount();

    expect(view.press("openItem")).toBe(false); // nothing selected
    view.press("previousItem");
    view.press("previousItem");
    expect(view.status()).toBe("Message 1 of 2 selected");
    expect(screen.queryByText("Thread")).toBeNull();

    expect(view.press("openItem")).toBe(true);
    expect(screen.getByText("Thread")).toBeTruthy();
    expect(view.press("openItem")).toBe(true);
    expect(screen.queryByText("Thread")).toBeNull();

    view.press("nextItem"); // message 4 has no replies
    expect(view.press("openItem")).toBe(false);
  });

  it("r retries a conversation that failed, and declines one that loaded", async () => {
    hoisted.messages = [message(1)];
    const loaded = await mount();
    expect(loaded.press("refresh")).toBe(false);
    cleanup();

    hoisted.resolveFails = true;
    hoisted.resolved = 0;
    const failed = await mount();
    expect(screen.getByText("relay unreachable")).toBeTruthy();
    expect(hoisted.resolved).toBe(1);

    hoisted.resolveFails = false;
    expect(failed.press("refresh")).toBe(true);
    await act(async () => {});
    await act(async () => {});
    expect(hoisted.resolved).toBe(2);
    expect(screen.queryByText("relay unreachable")).toBeNull();
  });
});

describe("chat (the group list)", () => {
  const groups: GroupEntry[] = [
    { groupId: "one", relayUrl: RELAY },
    { groupId: "two", relayUrl: RELAY },
  ];
  const mount = () => {
    hoisted.groups = groups;
    return renderInWindow(
      <GroupListViewer
        identifier={{
          type: "group-list",
          value: { kind: 10009, pubkey: ALICE, identifier: "" },
          relays: [RELAY],
        }}
      />,
    );
  };

  it("registers every key: its own, and the open conversation's", () => {
    const view = mount();
    expect(view.actions()).toEqual(CONVERSATION_KEYS);
  });

  it("walks the groups, copies the selected one's address, and Enter opens it", async () => {
    const view = mount();
    expect(view.press("copy")).toBe(false);
    // Not the list's keys: nothing answers them until a conversation is used.
    expect(view.press("info")).toBe(false);
    expect(view.press("refresh")).toBe(false);

    view.press("nextItem");
    view.press("nextItem");
    expect(view.status()).toBe("Group 2 of 2 selected");
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("groups.example.com'two");

    hoisted.messages = [message(1)];
    expect(view.press("openItem")).toBe(true);
    await act(async () => {});
    await act(async () => {});
    expect(screen.getByText("message 1")).toBeTruthy();
  });

  it("gives the keys to the conversation once it is the half in use, and back", async () => {
    hoisted.messages = [message(1), message(2)];
    const view = mount();
    view.press("nextItem");
    view.press("openItem");
    await act(async () => {});
    await act(async () => {});

    // The conversation registered under its own id, not over the list's.
    expect(listWindowKeyActions("w-test:conversation")).toEqual(
      CONVERSATION_KEYS,
    );

    fireEvent.pointerDown(screen.getByText("message 1"));
    expect(view.press("nextItem")).toBe(true);
    // Each half keeps its own selection and announcement.
    const statuses = () =>
      Array.from(
        view.container.querySelectorAll("[data-keyboard-selection-status]"),
        (status) => status.textContent,
      );
    expect(statuses()).toEqual([
      "Group 1 of 2 selected",
      "Message 2 of 2 selected",
    ]);
    expect(view.press("info")).toBe(true);

    fireEvent.pointerDown(screen.getAllByText("one")[0]);
    view.press("nextItem");
    expect(statuses()[0]).toBe("Group 2 of 2 selected");
    expect(runWindowKeyAction("w-test", "copy")).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith("groups.example.com'two");
  });
});

describe("chat (the browser)", () => {
  const mount = () => {
    hoisted.groups = [
      { groupId: "one", relayUrl: RELAY },
      { groupId: "two", relayUrl: RELAY },
    ];
    hoisted.conversations = [
      {
        conversationId: [ALICE, BOB].sort().join(":"),
        participants: [ALICE, BOB],
        others: [BOB],
        isSelf: false,
        lastAt: 1_700_000_000,
        lastRead: 0,
        unreadCount: 0,
        unread: false,
        viewer: ALICE,
      },
    ];
    return renderInWindow(
      <ConcordViewer groupId="one" groupRelay={RELAY} windowId="w-test" />,
    );
  };
  const settle = async () => {
    await act(async () => {});
    await act(async () => {});
  };

  it("registers every key: the sidebar's, and the open conversation's", () => {
    const view = mount();
    expect(view.actions()).toEqual(CONVERSATION_KEYS);
  });

  it("walks the sidebar rows in the order they are drawn", async () => {
    const view = mount();
    await settle();

    // Direct messages is folded, Groups is open on the group it was given.
    const walked: (string | null)[] = [];
    for (let i = 0; i < 6; i++) {
      view.press("nextItem");
      walked.push(
        view.container
          .querySelector("[data-selected]")
          ?.getAttribute("data-key-row") ?? null,
      );
    }
    expect(walked).toEqual([
      "section:dm",
      "section:groups",
      `group:${RELAY}'one`,
      `group:${RELAY}'two`,
      "invites",
      "invites", // stops at the end
    ]);
    expect(
      view.container.querySelector("[data-keyboard-selection-status]")
        ?.textContent,
    ).toBe("Row 5 of 5 selected");
  });

  it("Enter clicks the selected row, and rows that appear join the walk", async () => {
    const view = mount();
    await settle();

    view.press("nextItem"); // Direct messages
    expect(screen.queryByText("New conversation")).toBeNull();
    expect(view.press("openItem")).toBe(true);
    await settle();
    expect(screen.getByText("New conversation")).toBeTruthy();

    view.press("nextItem"); // the conversation it revealed
    expect(
      view.container
        .querySelector("[data-selected]")
        ?.getAttribute("data-key-row"),
    ).toBe(`dm:${[ALICE, BOB].sort().join(":")}`);
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith(nip19.npubEncode(BOB));
  });

  it("c copies a group's address and declines on a heading", async () => {
    const view = mount();
    await settle();

    view.press("nextItem"); // Direct messages: names nothing
    expect(view.press("copy")).toBe(false);
    view.press("nextItem");
    view.press("nextItem");
    view.press("nextItem"); // "two"
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith("groups.example.com'two");
    // No info of its own.
    expect(view.press("info")).toBe(false);
  });

  it("r is the sidebar's refresh button", async () => {
    const view = mount();
    await settle();
    expect(view.press("refresh")).toBe(true);
    expect(hoisted.refreshList).toHaveBeenCalledTimes(1);
    expect(hoisted.refreshCommunity).toHaveBeenCalledTimes(1);
  });

  it("gives the keys to the open conversation once it is the half in use", async () => {
    hoisted.messages = [message(1), message(2)];
    const view = mount();
    await settle();
    expect(listWindowKeyActions("w-test:conversation")).toEqual(
      CONVERSATION_KEYS,
    );

    fireEvent.pointerDown(screen.getByText("message 2"));
    view.press("nextItem");
    expect(view.selected()).toContain("message 2");
    expect(view.press("info")).toBe(true);
    expect(hoisted.refreshList).not.toHaveBeenCalled();
  });
});

describe("call", () => {
  it("registers participant navigation, open and copy — no info, no refresh", () => {
    const view = renderInWindow(
      <Nip29CallViewer relayUrl={RELAY} groupId="room" windowId="w-test" />,
    );
    expect(view.actions()).toEqual([
      "clearItem",
      "copy",
      "nextItem",
      "openItem",
      "previousItem",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("call"));
  });

  it("a Concord call registers the same keys", () => {
    const view = renderInWindow(<CallViewer windowId="w-test" />);
    expect(view.actions()).toEqual(documentedWindowKeyActions("call"));
    // Nobody is here and no room was named: nothing to walk or copy.
    expect(view.press("nextItem")).toBe(false);
    expect(view.press("copy")).toBe(false);
  });

  it("walks the people in the room, opens a profile and copies an npub", () => {
    hoisted.participants = [ALICE, BOB];
    const view = renderInWindow(
      <Nip29CallViewer relayUrl={RELAY} groupId="room" windowId="w-test" />,
    );

    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith("groups.example.com'room");

    view.press("nextItem");
    view.press("nextItem");
    expect(view.status()).toBe("Participant 2 of 2 selected");
    expect(view.container.querySelectorAll("[data-selected]")).toHaveLength(1);

    expect(view.press("openItem")).toBe(true);
    expect(hoisted.addWindow).toHaveBeenCalledTimes(1);
    expect(hoisted.addWindow).toHaveBeenCalledWith("profile", { pubkey: BOB });

    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith(nip19.npubEncode(BOB));
  });
});

describe("post (the composer)", () => {
  it("registers nothing: the editor and the relay checklist own their keys", () => {
    const view = renderInWindow(<PostViewer windowId="w-test" />);
    expect(view.actions()).toEqual([]);
    expect(documentedWindowKeyActions("post")).toEqual([]);
  });
});

describe("chat docs", () => {
  it("cover messages and conversation lists under the one appId", () => {
    expect(WINDOW_KEY_DOCS.chat.items).toMatch(/messages/);
    expect(WINDOW_KEY_DOCS.chat.items).toMatch(/conversation/);
  });
});
