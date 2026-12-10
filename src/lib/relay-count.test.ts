/**
 * NIP-45 COUNT against relays that want authentication.
 *
 * The COUNT window said "Timeout - relay did not respond" for a relay that had
 * answered at once — with `CLOSED auth-required:` — because applesauce holds a
 * refused COUNT waiting for authentication and the window's own 30s timer
 * fired first. `src/test/mock-relay.ts` does not speak COUNT, so these relays
 * are a few lines of `ws` each.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSecretKey } from "nostr-tools/pure";
import { PrivateKeySigner } from "applesauce-signers";
import { WebSocketServer } from "ws";
import { firstValueFrom, toArray } from "rxjs";
import pool from "@/services/relay-pool";
import { countFromRelay } from "./relay-count";

/**
 * `refuse`: CLOSED auth-required until the socket authenticates, then answer.
 * `ignore`: never answer a COUNT from an unauthenticated socket.
 * Any AUTH event is accepted — the client's handling is under test, not the
 * relay's verification.
 */
type CountMode = "refuse" | "answer" | "ignore";

const servers: WebSocketServer[] = [];

afterEach(async () => {
  pool.close();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) client.terminate();
          server.close(() => resolve());
        }),
    ),
  );
});

/** A relay that answers COUNT as `mode` says, optionally sending AUTH first. */
async function countRelay(mode: CountMode, challenge: boolean) {
  const server = new WebSocketServer({ port: 0 });
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  server.on("connection", (socket) => {
    let authed = false;
    if (challenge) socket.send(JSON.stringify(["AUTH", "challenge-123"]));
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (!Array.isArray(message)) return;
      if (message[0] === "AUTH") {
        authed = true;
        socket.send(JSON.stringify(["OK", message[1].id, true, ""]));
        return;
      }
      if (message[0] !== "COUNT") return;
      if (authed) {
        socket.send(JSON.stringify(["COUNT", message[1], { count: 7 }]));
      } else if (mode === "refuse") {
        socket.send(
          JSON.stringify(["CLOSED", message[1], "auth-required: sign in"]),
        );
      } else if (mode === "answer") {
        socket.send(JSON.stringify(["COUNT", message[1], { count: 42 }]));
      }
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return `ws://localhost:${port}/`;
}

const unknownNip11 = async () => null;

describe("countFromRelay", () => {
  it("reports a refused COUNT as auth-required at once, not as a timeout", async () => {
    const url = await countRelay("refuse", true);
    const started = Date.now();

    const first = await firstValueFrom(
      countFromRelay(url, { kinds: [1] }, { nip11: unknownNip11 }),
    );

    expect(first).toEqual({ url, status: "auth-required" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("does the same when the relay sent no AUTH challenge", async () => {
    const url = await countRelay("refuse", false);
    const first = await firstValueFrom(
      countFromRelay(url, { kinds: [1] }, { nip11: unknownNip11 }),
    );
    expect(first.status).toBe("auth-required");
  });

  it("keeps waiting after the refusal, so authenticating can still count", async () => {
    const url = await countRelay("refuse", true);
    const seen: unknown[] = [];
    let done = false;
    // `timeout` is applesauce's clock, suspended while waiting for auth: well
    // past it, the refused COUNT must neither time out nor finish.
    const sub = countFromRelay(
      url,
      { kinds: [1] },
      { nip11: unknownNip11, timeout: 200 },
    ).subscribe({
      next: (value) => seen.push(value),
      complete: () => (done = true),
    });
    await new Promise((resolve) => setTimeout(resolve, 800));
    sub.unsubscribe();

    expect(seen).toEqual([{ url, status: "auth-required" }]);
    expect(done).toBe(false);
  });

  it("blames the unanswered AUTH challenge when a COUNT times out", async () => {
    const url = await countRelay("ignore", true);
    const first = await firstValueFrom(
      countFromRelay(
        url,
        { kinds: [1] },
        { nip11: unknownNip11, timeout: 300 },
      ),
    );
    expect(first).toEqual({ url, status: "auth-required", unanswered: true });
  });

  it.each([
    ["refused", "refuse" as const],
    ["unanswered", "ignore" as const],
  ])("counts once the reader authenticates (%s)", async (_, mode) => {
    const url = await countRelay(mode, true);
    const results: unknown[] = [];
    const done = new Promise<void>((resolve) =>
      countFromRelay(
        url,
        { kinds: [1] },
        { nip11: unknownNip11, timeout: 300 },
      ).subscribe({
        next: (value) => results.push(value),
        complete: resolve,
      }),
    );
    await vi.waitFor(() => expect(results).toHaveLength(1));

    // eslint-disable-next-line no-restricted-syntax -- test: the counted relay
    await pool
      .relay(url)
      .authenticate(new PrivateKeySigner(generateSecretKey()));
    await done;

    expect(results.at(-1)).toEqual({ url, status: "success", count: 7 });
  });

  it("still reports a plain timeout for a relay that asks for nothing", async () => {
    const url = await countRelay("ignore", false);
    const results = await firstValueFrom(
      countFromRelay(
        url,
        { kinds: [1] },
        { nip11: unknownNip11, timeout: 300 },
      ).pipe(toArray()),
    );
    expect(results).toEqual([
      {
        url,
        status: "error",
        error: "Timeout - relay may not support NIP-45",
      },
    ]);
  });

  it("counts on a relay that answers", async () => {
    const url = await countRelay("answer", false);
    const results = await firstValueFrom(
      countFromRelay(url, { kinds: [1] }, { nip11: unknownNip11 }).pipe(
        toArray(),
      ),
    );
    expect(results).toEqual([{ url, status: "success", count: 42 }]);
  });
});
