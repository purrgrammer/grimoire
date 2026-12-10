// @vitest-environment happy-dom
/**
 * The event window treated "a relay wants authentication" as "not found":
 * nothing told it which relays were holding reads back. This hook is that
 * signal, read off the singleton pool's relays.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Filter } from "nostr-tools";
import { generateSecretKey } from "nostr-tools/pure";
import { PrivateKeySigner } from "applesauce-signers";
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

/**
 * Open a REQ on the relay, as the event loader would. The loader reports
 * errors rather than throwing them, and so does this: a REQ refused again
 * after authenticating ends in AuthRequiredError, which an error-less
 * subscribe() would turn into an unhandled exception that fails the run.
 */
function ask(url: string, filter: Filter = { kinds: [1] }) {
  return pool
    .relay(url)
    .subscription(filter, { authTimeout: false })
    .subscribe({ error: () => {} });
}

describe("useRelaysAskingForAuth", () => {
  it("lists a relay that sent an AUTH challenge nobody answered", async () => {
    const gated = await relay({ kind: "nip42-gated" });
    const sub = ask(gated.url, { kinds: [1], authors: ["a".repeat(64)] });

    const { result } = renderHook(() => useRelaysAskingForAuth([gated.url]));
    await waitFor(() =>
      expect(result.current.asking).toEqual([`${gated.url}/`]),
    );
    sub.unsubscribe();
  });

  it("moves a relay to authenticated once the reader authenticates", async () => {
    const gated = await relay({ kind: "nip42-gated" });
    const sub = ask(gated.url, { kinds: [1], authors: ["a".repeat(64)] });
    const { result } = renderHook(() => useRelaysAskingForAuth([gated.url]));
    await waitFor(() => expect(result.current.asking).toHaveLength(1));

    await pool
      .relay(gated.url)
      .authenticate(new PrivateKeySigner(generateSecretKey()));

    await waitFor(() =>
      expect(result.current).toEqual({
        asking: [],
        authenticated: [`${gated.url}/`],
      }),
    );
    sub.unsubscribe();
  });

  it("lists a relay that refused a read without sending a challenge", async () => {
    const refusing = await relay({ kind: "auth-required" });
    const sub = ask(refusing.url);

    const { result } = renderHook(() => useRelaysAskingForAuth([refusing.url]));
    await waitFor(() =>
      expect(result.current.asking).toEqual([`${refusing.url}/`]),
    );
    sub.unsubscribe();
  });

  it("does not list a relay that serves reads", async () => {
    const open = await relay({ kind: "normal" });
    const sub = ask(open.url);
    await waitFor(() => expect(pool.relay(open.url).connected).toBe(true));

    const { result } = renderHook(() => useRelaysAskingForAuth([open.url]));
    expect(result.current.asking).toEqual([]);
    sub.unsubscribe();
  });

  it("ignores relays the pool has never connected to", () => {
    const { result } = renderHook(() =>
      useRelaysAskingForAuth(["wss://never-asked.example"]),
    );
    expect(result.current).toEqual({ asking: [], authenticated: [] });
  });
});
