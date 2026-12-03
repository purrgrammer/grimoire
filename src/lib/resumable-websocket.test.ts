import { describe, it, expect, afterEach } from "vitest";
import { createResumableSockets } from "./resumable-websocket";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";

const relays: MockRelay[] = [];
afterEach(async () => {
  await Promise.all(relays.splice(0).map((r) => r.close()));
});

type Socket = {
  onopen: (() => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  readyState: number;
  send: (data: string) => void;
  close: () => void;
};

async function open() {
  const relay = await startMockRelay({ kind: "normal" });
  relays.push(relay);
  const sockets = createResumableSockets();
  const socket = new sockets.WebSocket(relay.url) as Socket;
  const closes: CloseEvent[] = [];
  socket.onclose = (event) => closes.push(event);
  await new Promise<void>((resolve) => (socket.onopen = resolve));
  const closed = async () => {
    for (let i = 0; i < 200 && closes.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    return closes;
  };
  return { relay, sockets, socket, closes, closed };
}

describe("resumable WebSocket", () => {
  it("reports a close the relay initiated as unclean, so it is retried", async () => {
    const { relay, closed } = await open();
    relay.closeCleanly(1001);
    const [event] = await closed();
    expect(event.wasClean).toBe(false);
    expect(event.code).toBe(1001);
  });

  it("keeps a close we asked for clean", async () => {
    const { socket, closed } = await open();
    socket.close();
    const [event] = await closed();
    expect(event.wasClean).toBe(true);
  });

  it("aborts a half-open socket at once, without waiting for a handshake", async () => {
    const { relay, sockets, socket, closes } = await open();
    relay.blackhole();

    expect(sockets.abort(relay.url, "gone")).toBe(true);

    // Synchronous: the peer will never answer a closing handshake.
    expect(closes).toHaveLength(1);
    expect(closes[0].wasClean).toBe(false);
    expect(closes[0].code).toBe(1006);
    expect(socket.readyState).toBe(3);
  });

  it("delivers nothing from a socket after it was aborted", async () => {
    const { relay, sockets, socket, closes } = await open();
    const messages: unknown[] = [];
    socket.onmessage = (event) => messages.push(event.data);
    socket.send(JSON.stringify(["REQ", "a", { kinds: [1] }]));
    sockets.abort(relay.url, "gone");
    await new Promise((r) => setTimeout(r, 150));
    expect(messages).toEqual([]);
    expect(closes).toHaveLength(1); // the real close did not report twice
  });

  it("has nothing to abort for an unknown or already closed url", async () => {
    const { relay, sockets, socket, closed } = await open();
    expect(sockets.abort("ws://localhost:1", "x")).toBe(false);
    socket.close();
    await closed();
    expect(sockets.abort(relay.url, "x")).toBe(false);
  });

  it("does not abort another pool's socket to the same relay", async () => {
    const { relay, closes } = await open();
    expect(createResumableSockets().abort(relay.url, "x")).toBe(false);
    expect(closes).toEqual([]);
  });
});
