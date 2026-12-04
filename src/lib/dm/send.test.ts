import { describe, it, expect, beforeEach, vi } from "vitest";
import { PrivateKeySigner } from "applesauce-signers";
import type { NostrEvent } from "nostr-tools";
import { nip19 } from "nostr-tools";
import db from "@/services/db";
import { listDmConversations, queryConversation } from "@/services/dm-store";

/**
 * Sending is where the anonymity guarantee is either kept or thrown away. The
 * peer's copy must leave over the unauthenticated pool and the self-copy must
 * not, and the only way to be sure of that is to watch which function each one
 * was handed to.
 */

import type { DmRelayResolution } from "./relays";

const resolveDmRelays = vi.fn(
  async (_peer: string): Promise<DmRelayResolution> => ({
    relays: ["wss://peer-inbox.example.com/"],
    source: "dm-relays",
  }),
);
const ownDmReadRelays = vi.fn(async () => ["wss://my-inbox.example.com/"]);
vi.mock("./relays", () => ({ resolveDmRelays, ownDmReadRelays }));

const publishGiftWrap = vi.fn(async (_wrap: NostrEvent, relays: string[]) =>
  relays.map((relay) => ({ relay, ok: true, authRequired: false })),
);
vi.mock("./publish", () => ({ publishGiftWrap }));

const publishEventToRelays = vi.fn(async () => {});
vi.mock("@/services/hub", () => ({ publishEventToRelays }));

// Loaded after the mocks above: their factories close over the plain consts
// they sit next to, and a static import of the module under test would run
// them before those consts are initialised.
const { sendDirectMessage, retryDirectMessage, discardUnsentMessage } =
  await import("./send");

const alice = PrivateKeySigner.fromKey(
  "0000000000000000000000000000000000000000000000000000000000000001",
);
const bob = PrivateKeySigner.fromKey(
  "0000000000000000000000000000000000000000000000000000000000000002",
);
// A real key, not a repeated nibble: gift-wrapping derives a shared secret, so
// a recipient that is not a point on the curve throws inside the crypto rather
// than failing the assertion the test is about.
const charlie = PrivateKeySigner.fromKey(
  "0000000000000000000000000000000000000000000000000000000000000003",
);

let ALICE = "";
let BOB = "";
let CHARLIE = "";

beforeEach(async () => {
  ALICE = await alice.getPublicKey();
  BOB = await bob.getPublicKey();
  CHARLIE = await charlie.getPublicKey();
  vi.clearAllMocks();
  resolveDmRelays.mockResolvedValue({
    relays: ["wss://peer-inbox.example.com/"],
    source: "dm-relays",
  });
  publishGiftWrap.mockImplementation(async (_wrap, relays) =>
    relays.map((relay) => ({ relay, ok: true, authRequired: false })),
  );
  // `clearAllMocks` keeps implementations, so a rejection queued by one test
  // would otherwise fail the self-copy in the next.
  publishEventToRelays.mockResolvedValue(undefined);
  await db.dmRumors.clear();
  await db.dmConversations.clear();
  await db.dmSeenWraps.clear();
  await db.dmKv.clear();
});

function send(content = "hi bob") {
  return sendDirectMessage({
    viewer: ALICE,
    signer: alice,
    peers: [BOB],
    content,
  });
}

/** Every relay says no. */
function refuseEverywhere(authRequired = false) {
  publishGiftWrap.mockImplementation(async (_wrap, relays) =>
    relays.map((relay) => ({
      relay,
      ok: false,
      authRequired,
      error: authRequired ? "auth-required: need auth" : "down",
    })),
  );
}

/** Alice's one stored row. */
async function storedRow() {
  const rows = await db.dmRumors.toArray();
  expect(rows).toHaveLength(1);
  return rows[0];
}

describe("sendDirectMessage", () => {
  it("routes the peer's copy to the anonymous publisher and ours to the hub", async () => {
    await send();

    expect(publishGiftWrap).toHaveBeenCalledTimes(1);
    const [peerWrap, peerRelays] = publishGiftWrap.mock.calls[0];
    expect(peerWrap.tags).toContainEqual(["p", BOB]);
    expect(peerRelays).toEqual(["wss://peer-inbox.example.com/"]);

    expect(publishEventToRelays).toHaveBeenCalledTimes(1);
    const [selfWrap, selfRelays] = publishEventToRelays.mock
      .calls[0] as unknown as [NostrEvent, string[]];
    expect(selfWrap.tags).toContainEqual(["p", ALICE]);
    expect(selfRelays).toEqual(["wss://my-inbox.example.com/"]);
  });

  it("wraps each copy under a different throwaway key", async () => {
    await send();

    const peerWrap = publishGiftWrap.mock.calls[0][0];
    const [selfWrap] = publishEventToRelays.mock.calls[0] as unknown as [
      NostrEvent,
    ];
    // Sharing one ephemeral key across both copies would let the recipient's
    // relay and ours link the two, which is most of what the wrap hides.
    expect(peerWrap.pubkey).not.toBe(selfWrap.pubkey);
  });

  it("shows the message locally before any relay has taken it", async () => {
    // The rumor is plaintext in hand, so echo costs nothing and does not depend
    // on the send succeeding — the sender did write it.
    publishGiftWrap.mockImplementation(async (_wrap, relays) =>
      relays.map((relay) => ({
        relay,
        ok: false,
        authRequired: false,
        error: "down",
      })),
    );

    await expect(send("into the void")).rejects.toThrow(/No relay accepted/);

    const [conversation] = await listDmConversations(ALICE);
    const rows = await queryConversation(ALICE, conversation.conversationId, {
      limit: 10,
    });
    expect(rows[0].content).toBe("into the void");
  });

  it("says so when the relay would only take it from an identified sender", async () => {
    publishGiftWrap.mockImplementation(async (_wrap, relays) =>
      relays.map((relay) => ({ relay, ok: false, authRequired: true })),
    );

    await expect(send()).rejects.toThrow(/identifying you as the sender/);
  });

  it("refuses to send to someone with nowhere to receive it", async () => {
    // Better than spraying private mail across relays the recipient never
    // nominated on the hope that they read them.
    resolveDmRelays.mockResolvedValue({ relays: [], source: "none" });

    await expect(send()).rejects.toThrow(/has not published anywhere/);
    expect(publishGiftWrap).not.toHaveBeenCalled();
  });

  it("marks its own self-copy seen, so it is never decrypted on the way back", async () => {
    await send();

    const [selfWrap] = publishEventToRelays.mock.calls[0] as unknown as [
      NostrEvent,
    ];
    expect(await db.dmSeenWraps.get([ALICE, selfWrap.id])).toMatchObject({
      opened: true,
    });
  });

  it("does not let a mentioned npub become a third recipient", async () => {
    // The content pipeline turns a bare npub into a `nostr:` mention AND adds a
    // p tag for it. In a public note that is right; here the p tags ARE the
    // recipient list and the conversation's identity, so mentioning someone
    // moved the message into a three-way conversation that does not exist —
    // the echo vanished from the thread and the peer filed it the same way.
    const stranger = nip19.npubEncode("c".repeat(64));
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB],
      content: `look at ${stranger}`,
    });

    const rows = await db.dmRumors.toArray();
    const recipients = rows[0].tags
      .filter((t) => t[0] === "p")
      .map((t) => t[1]);
    expect(recipients).toEqual([BOB]);

    const conversations = await listDmConversations(ALICE);
    expect(conversations).toHaveLength(1);
    // And the mention itself survives, as a reference rather than a recipient.
    expect(rows[0].content).toContain("nostr:");
  });

  it("sends a note to oneself as the self-copy alone", async () => {
    // There is no recipient to resolve and nobody to be anonymous from: the
    // self-copy IS the message, and it goes to our own relays where being
    // authenticated is expected.
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [ALICE],
      content: "reminder",
    });

    expect(publishGiftWrap).not.toHaveBeenCalled();
    expect(publishEventToRelays).toHaveBeenCalledTimes(1);
  });

  it("wraps a group message once per recipient", async () => {
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB, CHARLIE],
      content: "hello both",
    });

    expect(publishGiftWrap).toHaveBeenCalledTimes(2);
    const recipients = publishGiftWrap.mock.calls.map(
      ([wrap]) => wrap.tags.find((t: string[]) => t[0] === "p")?.[1],
    );
    expect(new Set(recipients)).toEqual(new Set([BOB, CHARLIE]));

    // Each under its own throwaway key: sharing one would let two relays link
    // the copies, which is most of what the wrap hides.
    const ephemeral = publishGiftWrap.mock.calls.map(([wrap]) => wrap.pubkey);
    expect(new Set(ephemeral).size).toBe(2);
  });

  it("files a group message under a conversation naming everyone", async () => {
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB, CHARLIE],
      content: "hello both",
    });

    // The p tags ARE the conversation's identity, so both have to be there —
    // dropping one files the message somewhere the sender is not looking.
    const [row] = await db.dmRumors.toArray();
    const tagged = row.tags.filter((t) => t[0] === "p").map((t) => t[1]);
    expect(new Set(tagged)).toEqual(new Set([BOB, CHARLIE]));
    expect(row.conversationId.split(":").sort()).toEqual(
      [ALICE, BOB, CHARLIE].sort(),
    );
  });

  it("still sends to the rest when one member has no inbox", async () => {
    resolveDmRelays.mockImplementation(async (peer: string) =>
      peer === CHARLIE
        ? { relays: [], source: "none" as const }
        : {
            relays: ["wss://peer-inbox.example.com/"],
            source: "dm-relays" as const,
          },
    );

    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB, CHARLIE],
      content: "hello both",
    });

    // One unreachable member is a caveat, not a failed send — everyone else
    // has the message and it is already in the sender's own history.
    expect(publishGiftWrap).toHaveBeenCalledTimes(1);
  });
});

describe("delivery state", () => {
  it("carries no mark once a relay accepted the peer's copy", async () => {
    await send();

    expect((await storedRow()).delivery).toBeUndefined();
  });

  it("shows the message as sending while relays are being tried", async () => {
    let settle!: () => void;
    publishGiftWrap.mockImplementation(
      (_wrap, relays) =>
        new Promise((resolve) => {
          settle = () =>
            resolve(
              relays.map((relay) => ({ relay, ok: true, authRequired: false })),
            );
        }),
    );

    const sending = send();
    await vi.waitFor(() => expect(publishGiftWrap).toHaveBeenCalled());
    expect((await storedRow()).delivery).toBe("sending");

    settle();
    await sending;
    expect((await storedRow()).delivery).toBeUndefined();
  });

  it("marks the message not sent when every relay refuses it", async () => {
    refuseEverywhere();

    await expect(send()).rejects.toThrow(/No relay accepted/);

    expect((await storedRow()).delivery).toBe("failed");
  });

  it("marks the message not sent when every relay demands auth", async () => {
    refuseEverywhere(true);

    await expect(send()).rejects.toThrow(/identifying you as the sender/);

    expect((await storedRow()).delivery).toBe("failed");
  });

  it("marks the message not sent when the signer refuses to wrap it", async () => {
    // A NIP-07 extension's user clicked Cancel. The rumor was already echoed
    // by then, so without a mark it sits in the timeline looking delivered.
    const refusing = {
      getPublicKey: () => alice.getPublicKey(),
      signEvent: async () => {
        throw new Error("User rejected");
      },
      nip44: alice.nip44,
    };

    await expect(
      sendDirectMessage({
        viewer: ALICE,
        signer: refusing,
        peers: [BOB],
        content: "cancelled",
      }),
    ).rejects.toThrow(/User rejected/);

    expect(publishGiftWrap).not.toHaveBeenCalled();
    expect((await storedRow()).delivery).toBe("failed");
  });

  it("keeps a message to someone with no inbox, marked not sent", async () => {
    // They wrote it, and the recipient may publish an inbox later — a failed
    // row with a Retry is more honest than a message that vanishes.
    resolveDmRelays.mockResolvedValue({ relays: [], source: "none" });

    await expect(send()).rejects.toThrow(/has not published anywhere/);

    expect((await storedRow()).delivery).toBe("failed");
  });

  it("marks a note to oneself not sent when its own relays refuse it", async () => {
    // For a self-note the self-copy IS the message, so a self-copy that
    // reached nothing is a message that reached nothing.
    publishEventToRelays.mockRejectedValue(
      new Error("Failed to publish to any relay"),
    );

    await expect(
      sendDirectMessage({
        viewer: ALICE,
        signer: alice,
        peers: [ALICE],
        content: "reminder",
      }),
    ).rejects.toThrow(/No relay/);

    expect((await storedRow()).delivery).toBe("failed");
  });

  it("does not fail a message to a peer over a lost self-copy", async () => {
    // Losing the self-copy costs another device its history, not the peer
    // their message. Best effort, as before.
    publishEventToRelays.mockRejectedValue(new Error("mine is down"));

    await expect(send()).resolves.toBeDefined();

    expect((await storedRow()).delivery).toBeUndefined();
  });

  it("fails rather than reports sent when a peer had no relay to publish to", async () => {
    // Zero deliveries used to pass the "did anyone take it" check vacuously.
    publishGiftWrap.mockResolvedValue([]);

    await expect(send()).rejects.toThrow(/No relay/);

    expect((await storedRow()).delivery).toBe("failed");
  });

  it("retries the same message and clears the mark once a relay accepts", async () => {
    refuseEverywhere();
    await expect(send("second try")).rejects.toThrow();
    const failed = await storedRow();
    expect(failed.delivery).toBe("failed");

    publishGiftWrap.mockImplementation(async (_wrap, relays) =>
      relays.map((relay) => ({ relay, ok: true, authRequired: false })),
    );
    const result = await retryDirectMessage({
      viewer: ALICE,
      signer: alice,
      id: failed.id,
    });

    // The SAME rumor, re-wrapped: the id the timeline shows is the id the
    // recipient gets, so a reply to it from either side points at one thing.
    expect(result.rumor.id).toBe(failed.id);
    const [wrap] = publishGiftWrap.mock.calls.at(-1)!;
    expect(wrap.tags).toContainEqual(["p", BOB]);
    const row = await storedRow();
    expect(row.id).toBe(failed.id);
    expect(row.delivery).toBeUndefined();
  });

  it("marks a retry that failed again as not sent", async () => {
    refuseEverywhere();
    await expect(send()).rejects.toThrow();
    const { id } = await storedRow();

    await expect(
      retryDirectMessage({ viewer: ALICE, signer: alice, id }),
    ).rejects.toThrow(/No relay accepted/);

    expect((await storedRow()).delivery).toBe("failed");
  });

  it("retries a message to someone who has since published an inbox", async () => {
    resolveDmRelays.mockResolvedValue({ relays: [], source: "none" });
    await expect(send()).rejects.toThrow(/has not published anywhere/);
    const { id } = await storedRow();

    resolveDmRelays.mockResolvedValue({
      relays: ["wss://peer-inbox.example.com/"],
      source: "dm-relays",
    });
    await retryDirectMessage({ viewer: ALICE, signer: alice, id });

    expect(publishGiftWrap).toHaveBeenCalledTimes(1);
    expect((await storedRow()).delivery).toBeUndefined();
  });

  it("discards an unsent message along with its conversation", async () => {
    refuseEverywhere();
    await expect(send()).rejects.toThrow();
    const { id } = await storedRow();

    await discardUnsentMessage(ALICE, id);

    expect(await db.dmRumors.toArray()).toEqual([]);
    // A sidebar row pointing at nothing is a ghost conversation.
    expect(await listDmConversations(ALICE)).toEqual([]);
  });

  it("refuses to discard a message a relay accepted", async () => {
    await send();
    const { id } = await storedRow();

    await expect(discardUnsentMessage(ALICE, id)).rejects.toThrow(/sent/);

    expect(await db.dmRumors.toArray()).toHaveLength(1);
  });
});

describe("replies", () => {
  /** A parent as it comes back out of the store. */
  function parent(kind = 14) {
    return {
      id: "a".repeat(64),
      kind,
      pubkey: BOB,
      created_at: 1,
      content: "the parent",
      tags: [["p", ALICE]],
    };
  }

  it("e-tags the message being replied to", async () => {
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB],
      content: "re",
      replyTo: parent(),
    });

    const [row] = await db.dmRumors.toArray();
    expect(row.tags).toContainEqual(["e", "a".repeat(64), "", "root"]);
  });

  it("keeps every recipient when replying in a group", async () => {
    // applesauce's `WrappedMessageFactory.reply` p-tags exactly ONE recipient,
    // so a reply carried a different participant set than the messages around
    // it — and the participant set IS the conversation, so the reply landed in
    // a different one.
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB, CHARLIE],
      content: "re",
      replyTo: parent(),
    });

    const [row] = await db.dmRumors.toArray();
    const tagged = row.tags.filter((t) => t[0] === "p").map((t) => t[1]);
    expect(new Set(tagged)).toEqual(new Set([BOB, CHARLIE]));
  });

  it("files a group reply in the same conversation as the parent", async () => {
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB, CHARLIE],
      content: "first",
    });
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB, CHARLIE],
      content: "re",
      replyTo: parent(),
    });

    // Two messages, one conversation — not a reply stranded in a 1:1 with
    // whoever happened to be first in the list.
    expect(await listDmConversations(ALICE)).toHaveLength(1);
  });

  it("e-tags a reply in Saved messages", async () => {
    // The note-to-self branch resolves no recipients and returns early, and it
    // returned before the `e` tag was added — so a reply to yourself sent as an
    // ordinary message with the thread silently dropped.
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [ALICE],
      content: "re",
      replyTo: { ...parent(), pubkey: ALICE, tags: [["p", ALICE]] },
    });

    const [row] = await db.dmRumors.toArray();
    expect(row.tags).toContainEqual(["e", "a".repeat(64), "", "root"]);
  });

  it("names the root, not the parent, when replying to a reply", async () => {
    // The whole point of the markers. Without a root the timeline has to walk
    // the parent chain, and the walk stops at the edge of the loaded window —
    // so a reply to an old reply threads nowhere until history pages in.
    const root = "c".repeat(64);
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB],
      content: "re re",
      replyTo: {
        ...parent(),
        tags: [
          ["p", ALICE],
          ["e", root, "", "root"],
        ],
      },
    });

    const [row] = await db.dmRumors.toArray();
    expect(row.tags).toContainEqual(["e", root, "", "root"]);
    expect(row.tags).toContainEqual(["e", "a".repeat(64), "", "reply"]);
  });

  it("threads onto a parent written before the markers existed", async () => {
    // Every reply in the conversations this shipped into carries one unmarked
    // `e`. applesauce reports it as the root, so the new reply threads there —
    // one level shallower than the truth, and visible.
    await sendDirectMessage({
      viewer: ALICE,
      signer: alice,
      peers: [BOB],
      content: "re",
      replyTo: {
        ...parent(),
        tags: [
          ["p", ALICE],
          ["e", "b".repeat(64)],
        ],
      },
    });

    const [row] = await db.dmRumors.toArray();
    expect(row.tags).toContainEqual(["e", "b".repeat(64), "", "root"]);
    expect(row.tags).toContainEqual(["e", "a".repeat(64), "", "reply"]);
  });

  it("can reply to a file message", async () => {
    // `.reply()` throws on any parent that is not kind 14, so replying to a
    // kind-15 attachment failed rather than sent.
    await expect(
      sendDirectMessage({
        viewer: ALICE,
        signer: alice,
        peers: [BOB],
        content: "nice picture",
        replyTo: parent(15),
      }),
    ).resolves.toBeDefined();
  });
});
