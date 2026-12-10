// @vitest-environment happy-dom
/**
 * The event window treated "a relay wants authentication" as "not found":
 * nothing told it which relays were holding reads back. This hook is that
 * signal, read off the singleton pool's relays.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import pool from "@/services/relay-pool";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import { useRelaysAskingForAuth } from "./useRelaysAskingForAuth";

const relays: MockRelay[] = [];

afterEach(async () => {
  cleanup();
  pool.close();
  await Promise.all(relays.splice(0).map((r) => r.close()));
});

async function relay(...args: Parameters<typeof startMockRelay>) {
  const r = await startMockRelay(...args);
  relays.push(r);
  return r;
}

/** Open a REQ on the relay, as the event loader would. */
function ask(url: string, filter: Record<string, unknown> = { kinds: [1] }) {
  // eslint-disable-next-line no-restricted-syntax -- test: one relay on purpose
  return pool
    .relay(url)
    .subscription(filter, { authTimeout: false })
    .subscribe();
}

describe("useRelaysAskingForAuth", () => {
  it("lists a relay that sent an AUTH challenge nobody answered", async () => {
    const gated = await relay({ kind: "nip42-gated" });
    const sub = ask(gated.url, { kinds: [1], authors: ["a".repeat(64)] });

    const { result } = renderHook(() => useRelaysAskingForAuth([gated.url]));
    await waitFor(() => expect(result.current).toEqual([`${gated.url}/`]));
    sub.unsubscribe();
  });

  it("lists a relay that refused a read without sending a challenge", async () => {
    const refusing = await relay({ kind: "auth-required" });
    const sub = ask(refusing.url);

    const { result } = renderHook(() => useRelaysAskingForAuth([refusing.url]));
    await waitFor(() => expect(result.current).toEqual([`${refusing.url}/`]));
    sub.unsubscribe();
  });

  it("does not list a relay that serves reads", async () => {
    const open = await relay({ kind: "normal" });
    const sub = ask(open.url);
    // eslint-disable-next-line no-restricted-syntax -- test: one relay on purpose
    await waitFor(() => expect(pool.relay(open.url).connected).toBe(true));

    const { result } = renderHook(() => useRelaysAskingForAuth([open.url]));
    expect(result.current).toEqual([]);
    sub.unsubscribe();
  });

  it("ignores relays the pool has never connected to", () => {
    const { result } = renderHook(() =>
      useRelaysAskingForAuth(["wss://never-asked.example"]),
    );
    expect(result.current).toEqual([]);
  });
});
