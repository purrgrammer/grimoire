// @vitest-environment jsdom
/**
 * Which per-window keys the profile, relay, wallet and list windows register
 * (issue #21), and what each one does. Network-facing hooks and services are
 * replaced; the wallet is the in-memory fake. Nothing here opens a socket.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { useEventStore } from "applesauce-react/hooks";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip19,
} from "nostr-tools";
import { emptyGrimoireState, renderInWindow } from "@/test/window-keys";
import { documentedWindowKeyActions } from "@/lib/window-key-docs";
import { grimoireStateAtom } from "@/core/state";
import type { GrimoireState } from "@/types/app";
import type { NostrEvent } from "@/types/nostr";
import type { RelayState } from "@/types/relay-state";
import type { LocalSpell, LocalSpellbook } from "@/services/db";
import type { SpellEvent, SpellbookEvent } from "@/types/spell";

// A throwaway key: the event store only keeps events whose signature verifies.
const SECRET = generateSecretKey();
const PUBKEY = getPublicKey(SECRET);

const hoisted = vi.hoisted(() => ({
  relays: {} as Record<string, unknown>,
  relayInfo: undefined as unknown,
  fetchRelayInfo: vi.fn(),
  profile: undefined as unknown,
  timelineEvents: [] as unknown[],
  checkServer: vi.fn(),
  listBlobs: vi.fn(),
  napplets: [] as unknown[],
  toastSuccess: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: hoisted.toastSuccess,
    error: vi.fn(),
    warning: vi.fn(),
    promise: vi.fn(),
  }),
}));
vi.mock("@/hooks/useRelayState", () => ({
  useRelayState: () => ({ relays: hoisted.relays, setAuthPreference: vi.fn() }),
}));
vi.mock("@/hooks/useRelayInfo", () => ({
  useRelayInfo: () => hoisted.relayInfo,
  useRelaySupportsNip: () => undefined,
}));
vi.mock("@/lib/nip11", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/nip11")>()),
  fetchRelayInfo: hoisted.fetchRelayInfo,
  getRelayInfo: async () => null,
}));
vi.mock("@/hooks/useProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useProfile")>()),
  useProfile: () => hoisted.profile,
}));
vi.mock("@/hooks/useReqTimeline", () => ({
  useReqTimeline: () => ({ events: hoisted.timelineEvents, loading: false }),
}));
vi.mock("@/hooks/useFavoriteList", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useFavoriteList")>()),
  useFavoriteList: () => ({
    items: [],
    isFavorite: () => false,
    toggleFavorite: vi.fn(),
    isUpdating: false,
    canWrite: false,
  }),
}));
// Loaders would query relays; these never answer.
vi.mock("@/services/loaders", async (importOriginal) => {
  const { NEVER } = await import("rxjs");
  return {
    ...(await importOriginal<typeof import("@/services/loaders")>()),
    addressLoader: () => NEVER,
    profileLoader: () => NEVER,
    eventLoader: () => NEVER,
  };
});
vi.mock("@/services/blossom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/blossom")>()),
  checkServer: hoisted.checkServer,
  listBlobs: hoisted.listBlobs,
}));
vi.mock("@/services/napplet-library", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/napplet-library")>()),
  listNapplets: async () => hoisted.napplets,
}));
// Virtuoso renders nothing without a measured viewport; list every row.
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: unknown[];
    itemContent: (index: number, item: unknown) => ReactNode;
  }) => (
    <div>
      {data.map((item, index) => (
        <div key={index}>{itemContent(index, item)}</div>
      ))}
    </div>
  ),
}));

import { ProfileViewer } from "./ProfileViewer";
import { RelayViewer } from "./RelayViewer";
import ConnViewer from "./ConnViewer";
import { SpellsViewer } from "./SpellsViewer";
import { SpellbooksViewer } from "./SpellbooksViewer";
import WalletViewer from "./WalletViewer";
import { BlossomViewer } from "./BlossomViewer";
import { NappletsViewer } from "./NappletsViewer";
import db from "@/services/db";
import {
  clearWallet,
  connectionStatus$,
  transactionsState$,
  wallet$,
} from "@/services/nwc";
import { createFakeNwcWallet, fakeTransaction } from "@/test/fake-nwc-wallet";

// A socket is a failure: refuse it, and the last test checks none was tried.
const socketsOpened: string[] = [];
vi.stubGlobal(
  "WebSocket",
  class {
    constructor(url: string) {
      socketsOpened.push(url);
      throw new Error(`socket opened in a test: ${url}`);
    }
  },
);

// Anything that would still reach the network (favicons, NIP-05) fails at once.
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

afterEach(async () => {
  cleanup();
  clearWallet();
  writeText.mockClear();
  hoisted.fetchRelayInfo.mockReset();
  hoisted.checkServer.mockReset();
  hoisted.listBlobs.mockReset();
  hoisted.toastSuccess.mockClear();
  hoisted.relays = {};
  hoisted.relayInfo = undefined;
  hoisted.profile = undefined;
  hoisted.timelineEvents = [];
  hoisted.napplets = [];
  await Promise.all([
    db.spells.clear(),
    db.spellbooks.clear(),
    db.relayInfo.clear(),
  ]);
  localStorage.removeItem("grimoire_v6");
});

/** Puts events in the window's event store before the viewer first renders. */
function Seeded({
  events,
  children,
}: {
  events: NostrEvent[];
  children: ReactNode;
}) {
  const store = useEventStore();
  useState(() => events.forEach((event) => store.add(event)));
  return children;
}

function event(overrides: Partial<NostrEvent>): NostrEvent {
  return finalizeEvent(
    {
      created_at: 1_700_000_000,
      kind: 1,
      tags: [],
      content: "",
      ...overrides,
    },
    SECRET,
  );
}

function stateWithAccount(extra: Partial<GrimoireState> = {}): GrimoireState {
  return {
    ...emptyGrimoireState(),
    activeAccount: { pubkey: PUBKEY, relays: [] },
    ...extra,
  } as GrimoireState;
}

const openedWindows = (view: ReturnType<typeof renderInWindow>) =>
  Object.values(view.store.get(grimoireStateAtom).windows);

describe("profile", () => {
  const kind0 = event({
    kind: 0,
    content: JSON.stringify({ name: "Test Person" }),
  });
  const mount = (events: NostrEvent[] = [kind0]) => {
    hoisted.profile = { name: "Test Person" };
    return renderInWindow(
      <Seeded events={events}>
        <ProfileViewer pubkey={PUBKEY} />
      </Seeded>,
    );
  };

  it("registers info and copy — there is no list and no refetch", () => {
    const view = mount();
    expect(view.actions()).toEqual(["copy", "info"]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("profile"));
  });

  it("c copies the npub", () => {
    const view = mount();
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith(nip19.npubEncode(PUBKEY));
  });

  it("i shows the kind 0 event's JSON, and declines without the event", async () => {
    const view = mount();
    expect(view.press("info")).toBe(true);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    cleanup();

    const empty = mount([]);
    expect(empty.press("info")).toBe(false);
  });
});

describe("relay", () => {
  const url = "wss://relay.example.com/";

  it("registers copy and refresh — there is no raw view for info", () => {
    const view = renderInWindow(<RelayViewer url={url} />);
    expect(view.actions()).toEqual(["copy", "refresh"]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("relay"));
  });

  it("c copies the relay's URL", () => {
    const view = renderInWindow(<RelayViewer url={url} />);
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith(url);
  });

  it("r fetches the information document again and stores it", async () => {
    hoisted.fetchRelayInfo.mockResolvedValue({ name: "Fresh name" });
    const view = renderInWindow(<RelayViewer url={url} />);

    expect(view.press("refresh")).toBe(true);

    expect(hoisted.fetchRelayInfo).toHaveBeenCalledWith(url);
    await waitFor(async () =>
      expect((await db.relayInfo.get(url))?.info.name).toBe("Fresh name"),
    );
  });
});

describe("conn", () => {
  const relay = (url: string, connectionState: string) =>
    ({
      url,
      connectionState,
      authStatus: "none",
      notices: [],
      errors: [],
      stats: {},
    }) as unknown as RelayState;
  const mount = () => {
    hoisted.relays = {
      "wss://down.example.com/": relay(
        "wss://down.example.com/",
        "disconnected",
      ),
      "wss://up.example.com/": relay("wss://up.example.com/", "connected"),
    };
    return renderInWindow(<ConnViewer />);
  };

  it("registers relay navigation, open and copy — nothing to refresh", () => {
    const view = mount();
    expect(view.actions()).toEqual([
      "clearItem",
      "copy",
      "nextItem",
      "openItem",
      "previousItem",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("conn"));
  });

  it("walks the relays in the order shown and copies the selected URL", () => {
    const view = mount();
    expect(view.press("copy")).toBe(false);

    view.press("nextItem");
    expect(view.status()).toBe("Relay 1 of 2 selected");
    expect(view.selected()).toContain("up.example.com");
    view.press("nextItem");
    expect(view.selected()).toContain("down.example.com");

    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("wss://down.example.com/");

    expect(view.press("clearItem")).toBe(true);
    expect(view.status()).toBe("");
  });

  it("Enter opens the selected relay", () => {
    const view = mount();
    view.press("nextItem");
    expect(view.press("openItem")).toBe(true);
    expect(openedWindows(view)).toMatchObject([
      { appId: "relay", props: { url: "wss://up.example.com/" } },
    ]);
  });
});

describe("spells", () => {
  const spellEvent = event({
    kind: 777,
    tags: [["cmd", "REQ"]],
  }) as SpellEvent;
  const published: LocalSpell = {
    id: spellEvent.id,
    name: "Published spell",
    command: "req -k 1 -l 5",
    createdAt: 2_000,
    isPublished: true,
    eventId: spellEvent.id,
    event: spellEvent,
  };
  const local: LocalSpell = {
    id: "local-1",
    name: "Local spell",
    command: "req -k 7",
    createdAt: 1_000,
    isPublished: false,
  };
  const mount = async () => {
    await db.spells.bulkPut([published, local]);
    const view = renderInWindow(<SpellsViewer />);
    await screen.findByText("Local spell");
    return view;
  };

  it("registers navigation, open, info and copy — nothing to refresh", async () => {
    const view = await mount();
    expect(view.actions()).toEqual([
      "clearItem",
      "copy",
      "info",
      "nextItem",
      "openItem",
      "previousItem",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("spells"));
  });

  it("c and i act on a published spell and decline on a local one", async () => {
    const view = await mount();

    view.press("nextItem");
    expect(view.status()).toBe("Spell 1 of 2 selected");
    expect(view.selected()).toContain("Published spell");
    expect(view.press("copy")).toBe(true);
    expect(nip19.decode(writeText.mock.calls[0][0]).data).toMatchObject({
      id: spellEvent.id,
      kind: 777,
    });

    view.press("nextItem");
    expect(view.selected()).toContain("Local spell");
    expect(view.press("copy")).toBe(false);
    expect(view.press("info")).toBe(false);

    view.press("previousItem");
    expect(view.press("info")).toBe(true);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("Enter runs the selected spell's command", async () => {
    const view = await mount();
    view.press("nextItem");
    view.press("nextItem");

    expect(view.press("openItem")).toBe(true);

    await waitFor(() =>
      expect(openedWindows(view)).toMatchObject([
        { appId: "req", spellId: "local-1" },
      ]),
    );
  });
});

describe("spellbooks", () => {
  const bookEvent = event({
    kind: 30777,
    tags: [["d", "my-book"]],
  }) as SpellbookEvent;
  const content = {
    version: 1,
    workspaces: {
      "ws-a": { id: "ws-a", number: 1, layout: null, windowIds: [] },
    },
    windows: {},
  } as unknown as LocalSpellbook["content"];
  const published: LocalSpellbook = {
    id: "book-1",
    slug: "my-book",
    title: "Published book",
    content,
    createdAt: 2_000,
    isPublished: true,
    eventId: bookEvent.id,
    event: bookEvent,
  };
  const local: LocalSpellbook = {
    id: "book-2",
    slug: "draft",
    title: "Local book",
    content,
    createdAt: 1_000,
    isPublished: false,
  };
  const mount = async () => {
    await db.spellbooks.bulkPut([published, local]);
    const view = renderInWindow(<SpellbooksViewer />);
    await screen.findByText("Local book");
    return view;
  };

  it("registers navigation, open, info and copy — nothing to refresh", async () => {
    const view = await mount();
    expect(view.actions()).toEqual([
      "clearItem",
      "copy",
      "info",
      "nextItem",
      "openItem",
      "previousItem",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("spellbooks"));
  });

  it("c copies a published book's naddr; a local book has nothing to copy", async () => {
    const view = await mount();

    view.press("nextItem");
    expect(view.status()).toBe("Spellbook 1 of 2 selected");
    expect(view.press("copy")).toBe(true);
    const decoded = nip19.decode(writeText.mock.calls[0][0]);
    expect(decoded.type).toBe("naddr");
    expect(decoded.data).toMatchObject({
      kind: 30777,
      pubkey: PUBKEY,
      identifier: "my-book",
    });
    expect(view.press("info")).toBe(true);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    cleanup();

    const again = await mount();
    again.press("nextItem");
    again.press("nextItem");
    expect(again.selected()).toContain("Local book");
    expect(again.press("copy")).toBe(false);
    expect(again.press("info")).toBe(false);
  });

  it("Enter loads the selected spellbook", async () => {
    const view = await mount();
    view.press("nextItem");

    expect(view.press("openItem")).toBe(true);

    expect(hoisted.toastSuccess).toHaveBeenCalledWith(
      "Spellbook loaded",
      expect.anything(),
    );
  });
});

describe("wallet (in-memory fake wallet)", () => {
  const older = fakeTransaction({
    created_at: 1_700_000_100,
    payment_hash: "1".repeat(64),
    description: "older payment",
  });
  const newer = fakeTransaction({
    type: "outgoing",
    created_at: 1_700_000_200,
    payment_hash: undefined,
    invoice: "lnbc1fakeinvoice",
    description: "newer payment",
  });
  const mount = async () => {
    const fake = createFakeNwcWallet([older, newer]);
    const getBalance = vi.spyOn(fake.wallet, "getBalance");
    wallet$.next(fake.wallet);
    connectionStatus$.next("connected");
    const view = renderInWindow(<WalletViewer />, {
      state: {
        ...emptyGrimoireState(),
        nwcConnection: {
          service: PUBKEY,
          relays: ["ws://localhost:1/"],
          secret: "0".repeat(64),
          info: { methods: ["get_balance", "list_transactions"] },
        },
      } as GrimoireState,
    });
    await waitFor(() => expect(transactionsState$.value.items).toHaveLength(2));
    await screen.findByText("older payment");
    return { view, fake, getBalance };
  };

  it("registers every key", async () => {
    const { view } = await mount();
    expect(view.actions()).toEqual([
      "clearItem",
      "copy",
      "info",
      "nextItem",
      "openItem",
      "previousItem",
      "refresh",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("wallet"));
  });

  it("walks the transactions; c copies the payment hash, else the invoice", async () => {
    const { view } = await mount();
    expect(view.press("copy")).toBe(false);

    view.press("nextItem"); // newest first: the one with only an invoice
    expect(view.status()).toBe("Transaction 1 of 2 selected");
    expect(view.selected()).toContain("newer payment");
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith("lnbc1fakeinvoice");

    view.press("nextItem");
    expect(view.selected()).toContain("older payment");
    expect(view.press("copy")).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith("1".repeat(64));
  });

  it("Enter opens the transaction's details", async () => {
    const { view } = await mount();
    view.press("nextItem");
    expect(view.press("openItem")).toBe(true);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Transaction Details");
    expect(dialog.textContent).not.toContain("lnbc1fakeinvoice");
  });

  it("i opens the details with the raw transaction shown", async () => {
    const { view } = await mount();
    expect(view.press("info")).toBe(false);
    view.press("nextItem");
    expect(view.press("info")).toBe(true);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain('"invoice"');
  });

  it("r asks the wallet for the balance and the transactions again", async () => {
    const { view, fake, getBalance } = await mount();
    const balanceCalls = getBalance.mock.calls.length;
    const listCalls = fake.listRequests.length;

    expect(view.press("refresh")).toBe(true);

    await waitFor(() => {
      expect(getBalance.mock.calls.length).toBe(balanceCalls + 1);
      expect(fake.listRequests.length).toBe(listCalls + 1);
    });
    await waitFor(() => expect(transactionsState$.value.items).toHaveLength(2));
  });
});

describe("blossom", () => {
  const servers = ["https://one.example.com/", "https://two.example.com/"];
  const serverList = event({
    kind: 10063,
    tags: servers.map((url) => ["server", url]),
  });
  const blobs = [
    {
      sha256: "1".repeat(64),
      url: `${servers[0]}${"1".repeat(64)}.png`,
      size: 10,
      type: "image/png",
      uploaded: 1_700_000_000,
    },
    {
      sha256: "2".repeat(64),
      url: `${servers[0]}${"2".repeat(64)}.txt`,
      size: 20,
      type: "text/plain",
      uploaded: 1_700_000_100,
    },
  ];

  it("documents the union of what its views register", () => {
    expect(documentedWindowKeyActions("blossom")).toEqual([
      "clearItem",
      "copy",
      "nextItem",
      "openItem",
      "previousItem",
      "refresh",
    ]);
  });

  describe("servers", () => {
    const mount = async () => {
      hoisted.checkServer.mockResolvedValue({ online: true, responseTime: 1 });
      const view = renderInWindow(
        <Seeded events={[serverList]}>
          <BlossomViewer subcommand="servers" />
        </Seeded>,
        { state: stateWithAccount() },
      );
      await screen.findByText(servers[1]);
      await waitFor(() => expect(hoisted.checkServer).toHaveBeenCalledTimes(2));
      await screen.findAllByText(/Online/);
      return view;
    };

    it("registers navigation, copy and refresh — a row has no Enter action", async () => {
      const view = await mount();
      expect(view.actions()).toEqual([
        "clearItem",
        "copy",
        "nextItem",
        "previousItem",
        "refresh",
      ]);
    });

    it("c copies the selected server's URL and r checks them all again", async () => {
      const view = await mount();
      expect(view.press("copy")).toBe(false);
      view.press("nextItem");
      view.press("nextItem");
      expect(view.status()).toBe("Server 2 of 2 selected");
      expect(view.press("copy")).toBe(true);
      expect(writeText).toHaveBeenCalledWith(servers[1]);

      expect(view.press("refresh")).toBe(true);
      await waitFor(() => expect(hoisted.checkServer).toHaveBeenCalledTimes(4));
    });
  });

  describe("server", () => {
    it("c copies the URL and r checks the server again", async () => {
      hoisted.checkServer.mockResolvedValue({ online: true, responseTime: 1 });
      const view = renderInWindow(
        <BlossomViewer subcommand="server" serverUrl={servers[0]} />,
      );
      expect(view.actions()).toEqual(["copy", "refresh"]);
      await screen.findByText(/Online/);

      expect(view.press("copy")).toBe(true);
      expect(writeText).toHaveBeenCalledWith(servers[0]);

      expect(view.press("refresh")).toBe(true);
      await waitFor(() => expect(hoisted.checkServer).toHaveBeenCalledTimes(2));
    });
  });

  describe("list (files)", () => {
    const mount = async () => {
      hoisted.listBlobs.mockResolvedValue(blobs);
      const view = renderInWindow(
        <Seeded events={[serverList]}>
          <BlossomViewer
            subcommand="list"
            pubkey={PUBKEY}
            serverUrl={servers[0]}
          />
        </Seeded>,
      );
      await screen.findByText("text/plain");
      return view;
    };

    it("registers navigation, open, copy and refresh", async () => {
      const view = await mount();
      expect(view.actions()).toEqual([
        "clearItem",
        "copy",
        "nextItem",
        "openItem",
        "previousItem",
        "refresh",
      ]);
    });

    it("walks the files, copies a URL and lists again on r", async () => {
      const view = await mount();
      view.press("nextItem");
      view.press("nextItem");
      expect(view.status()).toBe("File 2 of 2 selected");
      expect(view.press("copy")).toBe(true);
      expect(writeText).toHaveBeenCalledWith(blobs[1].url);

      expect(view.press("refresh")).toBe(true);
      await waitFor(() => expect(hoisted.listBlobs).toHaveBeenCalledTimes(2));
    });

    it("Enter opens the file's details; there c copies it and Esc goes back", async () => {
      const view = await mount();
      view.press("nextItem");

      expect(view.press("openItem")).toBe(true);
      await screen.findByText("Blob Details");
      expect(view.press("nextItem")).toBe(false);
      expect(view.press("copy")).toBe(true);
      expect(writeText).toHaveBeenCalledWith(blobs[0].url);

      expect(view.press("clearItem")).toBe(true);
      await screen.findByText("text/plain");
      // Back on the list with the same file still selected.
      expect(view.status()).toBe("File 1 of 2 selected");
    });
  });

  describe("blob (its own window)", () => {
    it("registers copy only, for the file's URL", () => {
      const view = renderInWindow(
        <BlossomViewer
          subcommand="blob"
          sha256={"3".repeat(64)}
          serverUrl="https://one.example.com"
        />,
      );
      expect(view.actions()).toEqual(["copy"]);
      expect(view.press("copy")).toBe(true);
      expect(writeText).toHaveBeenCalledWith(
        `https://one.example.com/${"3".repeat(64)}`,
      );
    });
  });

  it("registers nothing for the upload form", () => {
    const view = renderInWindow(<BlossomViewer subcommand="upload" />);
    expect(view.actions()).toEqual([]);
  });
});

describe("apps", () => {
  const mount = async () => {
    hoisted.napplets = [
      {
        coordinate: `35129:${PUBKEY}:first`,
        kind: 35129,
        pubkey: PUBKEY,
        identifier: "first",
        title: "First app",
        lastRunAt: 2,
        runCount: 1,
      },
      {
        coordinate: `35129:${PUBKEY}:second`,
        kind: 35129,
        pubkey: PUBKEY,
        identifier: "second",
        title: "Second app",
        lastRunAt: 1,
        runCount: 1,
      },
    ];
    const view = renderInWindow(<NappletsViewer />);
    await screen.findByText("Second app");
    return view;
  };

  it("registers navigation, open and copy — no event for info, no refetch", async () => {
    const view = await mount();
    expect(view.actions()).toEqual([
      "clearItem",
      "copy",
      "nextItem",
      "openItem",
      "previousItem",
    ]);
    expect(view.actions()).toEqual(documentedWindowKeyActions("apps"));
  });

  it("walks the apps and copies the selected one's naddr", async () => {
    const view = await mount();
    expect(view.press("copy")).toBe(false);
    view.press("nextItem");
    view.press("nextItem");
    expect(view.status()).toBe("App 2 of 2 selected");
    expect(view.selected()).toContain("Second app");

    expect(view.press("copy")).toBe(true);
    expect(nip19.decode(writeText.mock.calls[0][0]).data).toMatchObject({
      kind: 35129,
      pubkey: PUBKEY,
      identifier: "second",
    });
  });

  it("Enter runs the selected app", async () => {
    const view = await mount();
    view.press("nextItem");
    act(() => {
      view.press("openItem");
    });
    expect(openedWindows(view)).toMatchObject([
      { appId: "app", props: { pointer: { identifier: "first" } } },
    ]);
  });
});

describe("the tests above", () => {
  it("opened no socket", () => {
    expect(socketsOpened).toEqual([]);
  });
});
