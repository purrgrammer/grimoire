// @vitest-environment happy-dom
/**
 * The bug this file exists for: a REQ window re-issued EVERY relay's REQ each
 * time relay selection was revised.
 *
 * Selection is revised repeatedly after mount — `$contacts` watches hundreds of
 * pubkeys whose kind:10002s trickle in over several seconds, and the kind-10006
 * blocked list lands after startup too. The subscribe effect was keyed on the
 * whole relay array, so one relay joining or leaving tore down and re-opened
 * every per-relay subscription. Measured on a real `$contacts` load: three full
 * re-subscribes, which relays see as REQ churn and the user sees as a feed that
 * will not settle.
 *
 * The invariant: a relay already subscribed keeps its in-flight REQ when the
 * relay SET changes. Only the delta is opened or closed. Nothing about that is
 * visible to the compiler, and no other test counts REQ frames.
 */

import { describe, it, expect, afterEach } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { EventStore } from "applesauce-core";
import { EventStoreProvider } from "applesauce-react/providers";
import type { PropsWithChildren } from "react";
import { createElement } from "react";
import { useReqTimelineEnhanced } from "./useReqTimelineEnhanced";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import { setBlockedRelays } from "@/services/blocked-relays";
import pool from "@/services/relay-pool";
import { getEventValidity } from "@/lib/event-validity";
import { RESUME_OVERLAP_SECONDS } from "@/lib/resume-cursor";
import {
  finalizeEvent,
  generateSecretKey,
  type NostrEvent,
} from "nostr-tools/pure";

const relays: MockRelay[] = [];

async function relay(...args: Parameters<typeof startMockRelay>) {
  const r = await startMockRelay(...args);
  relays.push(r);
  return r;
}

/**
 * The hook talks to the SINGLETON pool, which outlives every test in this
 * file. A mock relay that is merely shut down stays in it as a failed relay:
 * `ready` false, with applesauce's reconnect backoff (1s and up) running. The
 * OS is free to hand a later mock relay the same port — measured on Linux,
 * 0.8% of runs of a file this size — and that relay then inherits the dead
 * one's backoff, so its first REQ leaves a second or more late and whichever
 * `waitFor` was watching for the answer times out. That is the one-in-many CI
 * failure of "lets the genuine event replace a forged copy".
 *
 * So each test leaves nothing behind: unmount first (RTL's own cleanup runs
 * after this hook, which would be too late), then drop every relay from the
 * pool, then stop the servers.
 */
async function teardown() {
  cleanup();
  pool.close();
  await Promise.all(relays.splice(0).map((r) => r.close()));
  setBlockedRelays([], null);
}

afterEach(teardown);

function wrapper(eventStore: EventStore) {
  return ({ children }: PropsWithChildren) =>
    createElement(EventStoreProvider, { eventStore }, children);
}

describe("useReqTimelineEnhanced relay-set changes", () => {
  it("keeps an existing relay's REQ when another relay joins", async () => {
    const a = await relay({ kind: "normal" });
    const b = await relay({ kind: "normal" });
    const eventStore = new EventStore();

    const { rerender } = renderHook(
      ({ urls }: { urls: string[] }) =>
        useReqTimelineEnhanced("test-req", { kinds: [1] }, urls, {
          stream: true,
        }),
      { initialProps: { urls: [a.url] }, wrapper: wrapper(eventStore) },
    );

    await waitFor(() => expect(a.reqCount()).toBe(1));

    // Relay selection revises: b joins, a stays.
    await act(async () => {
      rerender({ urls: [a.url, b.url] });
      await new Promise((res) => setTimeout(res, 300));
    });

    await waitFor(() => expect(b.reqCount()).toBe(1));

    // The point of the test: `a` was not torn down and re-issued.
    expect(a.reqCount()).toBe(1);
  });

  it("closes only the relay that left the set", async () => {
    const a = await relay({ kind: "normal" });
    const b = await relay({ kind: "normal" });
    const eventStore = new EventStore();

    const { rerender } = renderHook(
      ({ urls }: { urls: string[] }) =>
        useReqTimelineEnhanced("test-req-2", { kinds: [1] }, urls, {
          stream: true,
        }),
      {
        initialProps: { urls: [a.url, b.url] },
        wrapper: wrapper(eventStore),
      },
    );

    await waitFor(() => {
      expect(a.reqCount()).toBe(1);
      expect(b.reqCount()).toBe(1);
    });

    await act(async () => {
      rerender({ urls: [a.url] });
      await new Promise((res) => setTimeout(res, 300));
    });

    // `a` survived untouched; `b` was not re-issued on its way out.
    expect(a.reqCount()).toBe(1);
    expect(b.reqCount()).toBe(1);
  });

  it("re-issues every REQ when the FILTER changes", async () => {
    // The other half of the invariant: a different query is a different
    // question, and every relay has to be asked again.
    const a = await relay({ kind: "normal" });
    const eventStore = new EventStore();

    const { rerender } = renderHook(
      ({ kinds }: { kinds: number[] }) =>
        useReqTimelineEnhanced("test-req-3", { kinds }, [a.url], {
          stream: true,
        }),
      { initialProps: { kinds: [1] }, wrapper: wrapper(eventStore) },
    );

    await waitFor(() => expect(a.reqCount()).toBe(1));

    await act(async () => {
      rerender({ kinds: [7] });
      await new Promise((res) => setTimeout(res, 300));
    });

    await waitFor(() => expect(a.reqCount()).toBe(2));
  });

  it("restarts overallState.queryStartedAt when the query changes", async () => {
    // It used to be read from a ref inside a memo that did not list it, and
    // stayed fresh only because a re-issued REQ also changes relay state and
    // so recomputes the memo. It is state now; this pins the outcome.
    const a = await relay({ kind: "normal" });
    const eventStore = new EventStore();

    const { result, rerender } = renderHook(
      ({ kinds }: { kinds: number[] }) =>
        useReqTimelineEnhanced("test-req-started", { kinds }, [a.url], {
          stream: true,
        }),
      { initialProps: { kinds: [1] }, wrapper: wrapper(eventStore) },
    );

    await waitFor(() => expect(result.current.eoseReceived).toBe(true));
    const firstStart = result.current.overallState.queryStartedAt;

    await new Promise((res) => setTimeout(res, 20));
    await act(async () => {
      rerender({ kinds: [7] });
      await new Promise((res) => setTimeout(res, 300));
    });

    await waitFor(() => expect(a.reqCount()).toBe(2));
    expect(result.current.overallState.queryStartedAt).toBeGreaterThan(
      firstStart,
    );
  });

  it("stays EOSE'd when the relay set only SHRINKS", async () => {
    // The regression this guards, and the feature itself triggers it: blocking
    // a relay shrinks `activeRelays` in every mounted hook. The effect re-runs,
    // opens no new subscription, and an already-EOSE'd relay never re-emits
    // EOSE — so resetting `eoseReceived` unconditionally left every open window
    // reporting PARTIAL (or FAILED with no events) until the 15s deadline.
    const a = await relay({ kind: "normal" });
    const b = await relay({ kind: "normal" });
    const eventStore = new EventStore();

    const { result, rerender } = renderHook(
      ({ urls }: { urls: string[] }) =>
        useReqTimelineEnhanced("test-req-shrink", { kinds: [1] }, urls, {
          stream: true,
        }),
      {
        initialProps: { urls: [a.url, b.url] },
        wrapper: wrapper(eventStore),
      },
    );

    await waitFor(() => expect(result.current.eoseReceived).toBe(true));

    await act(async () => {
      rerender({ urls: [a.url] });
      await new Promise((res) => setTimeout(res, 500));
    });

    // Well inside the 15s deadline: nothing new was asked, so nothing is
    // outstanding, and the window must not claim to be waiting.
    expect(result.current.eoseReceived).toBe(true);
    expect(result.current.overallState.status).not.toBe("partial");
    expect(result.current.overallState.status).not.toBe("failed");
  });
});

/**
 * #285. This hook renders the relay's own copy of each event rather than what
 * the store retained, so the store refusing a forged event protected nothing:
 * `eventStore.add()` returned null, the return value was ignored, and the copy
 * went into the timeline as its claimed author's.
 */
describe("useReqTimelineEnhanced event validation", () => {
  function signedNote(content: string): NostrEvent {
    return finalizeEvent(
      { kind: 1, created_at: 1_700_000_000, tags: [], content },
      generateSecretKey(),
    );
  }

  it("does not return an event whose signature does not verify", async () => {
    const good = signedNote("genuine");
    // A relay re-attributing its own text to someone else's pubkey.
    const forged = {
      ...signedNote("x"),
      content: "forged",
      id: "f".repeat(64),
    };
    const a = await relay({ kind: "normal", events: [good, forged] });
    const eventStore = new EventStore();

    const { result } = renderHook(
      () => useReqTimelineEnhanced("validate-1", { kinds: [1] }, [a.url]),
      { wrapper: wrapper(eventStore) },
    );

    await waitFor(() => expect(result.current.eoseReceived).toBe(true));

    expect(result.current.events.map((e) => e.content)).toEqual(["genuine"]);
    expect(eventStore.getEvent(forged.id)).toBeUndefined();
  });

  it("returns invalid events, identifiable as such, when asked to", async () => {
    const good = signedNote("genuine");
    const tampered = { ...signedNote("original"), content: "tampered" };
    const a = await relay({ kind: "normal", events: [good, tampered] });
    const eventStore = new EventStore();

    const { result } = renderHook(
      () =>
        useReqTimelineEnhanced("validate-2", { kinds: [1] }, [a.url], {
          includeInvalid: true,
        }),
      { wrapper: wrapper(eventStore) },
    );

    await waitFor(() => expect(result.current.events).toHaveLength(2));

    const byContent = new Map(
      result.current.events.map((e) => [e.content, getEventValidity(e)]),
    );
    expect(byContent.get("genuine")).toEqual({ valid: true });
    expect(byContent.get("tampered")).toEqual({ valid: false, reason: "id" });
    // Shown is not stored: nothing else in the app can read it back.
    expect(eventStore.getEvent(tampered.id)).toBeUndefined();
  });

  it("lets the genuine event replace a forged copy with the same id", async () => {
    // The timeline dedupes by id, and an id is only a claim until the event
    // verifies. A relay that answers first with a mangled copy must not hold
    // the slot against the real one.
    const good = signedNote("genuine");
    const forged = { ...good, content: "forged" };
    const liar = await relay({ kind: "normal", events: [forged] });
    const eventStore = new EventStore();

    const { result, rerender } = renderHook(
      ({ urls }: { urls: string[] }) =>
        useReqTimelineEnhanced("validate-3", { kinds: [1] }, urls, {
          stream: true,
          includeInvalid: true,
        }),
      { initialProps: { urls: [liar.url] }, wrapper: wrapper(eventStore) },
    );

    await waitFor(() =>
      expect(result.current.events.map((e) => e.content)).toEqual(["forged"]),
    );

    const honest = await relay({ kind: "normal", events: [good] });
    rerender({ urls: [liar.url, honest.url] });

    await waitFor(() =>
      expect(result.current.events.map((e) => e.content)).toEqual(["genuine"]),
    );
  });
});

describe("test isolation from the shared relay pool", () => {
  it("leaves no relay behind for the next test to inherit", async () => {
    const first = await relay({ kind: "normal" });
    const port = Number(new URL(first.url).port);

    const mounted = renderHook(
      () => useReqTimelineEnhanced("isolation-1", { kinds: [1] }, [first.url]),
      { wrapper: wrapper(new EventStore()) },
    );
    await waitFor(() => expect(first.reqCount()).toBe(1));
    mounted.unmount();

    await teardown();

    // The mechanism, not a timing: a relay still in the pool here is one in
    // backoff, and whoever gets its port next waits that backoff out.
    expect(
      [...pool.relays.keys()].filter((url) => new URL(url).port === `${port}`),
    ).toEqual([]);

    // And the consequence: a new relay on the very same port is asked at once.
    const second = await relay({ kind: "normal" }, { port });
    const { result } = renderHook(
      () => useReqTimelineEnhanced("isolation-2", { kinds: [1] }, [second.url]),
      { wrapper: wrapper(new EventStore()) },
    );
    await waitFor(() => expect(result.current.eoseReceived).toBe(true));
    expect(second.reqCount()).toBe(1);
  });
});

describe("useReqTimelineEnhanced and relays that demand authentication", () => {
  // `nip42-gated` sends an AUTH challenge on connect and refuses any REQ whose
  // `authors` are not authenticated on the socket with `CLOSED auth-required:`.
  // applesauce keeps that REQ open waiting for authentication (authTimeout:
  // false), so nothing reaches the error callback: the row used to sit in
  // "waiting" until the 15s deadline and then read as an empty, healthy relay.
  const author = "a".repeat(64);

  it("marks a relay that refused the REQ as needing authentication", async () => {
    const gated = await relay({ kind: "nip42-gated" });
    const { result } = renderHook(
      () =>
        useReqTimelineEnhanced("auth-1", { kinds: [1], authors: [author] }, [
          gated.url,
        ]),
      { wrapper: wrapper(new EventStore()) },
    );

    // Well inside the 15s deadline: an auth refusal is an answer.
    await waitFor(() => expect(result.current.eoseReceived).toBe(true), {
      timeout: 3_000,
    });
    const row = result.current.relayStates.get(gated.url);
    expect(row?.errorType).toBe("auth");
    expect(row?.eoseTimedOut).toBeFalsy();
    expect(result.current.loading).toBe(false);
    // Not a clean, complete answer.
    expect(result.current.overallState.status).not.toBe("closed");
  });

  it("marks a relay that refused without a challenge the same way", async () => {
    const refusing = await relay({ kind: "auth-required" });
    const { result } = renderHook(
      () => useReqTimelineEnhanced("auth-2", { kinds: [1] }, [refusing.url]),
      { wrapper: wrapper(new EventStore()) },
    );

    await waitFor(
      () =>
        expect(result.current.relayStates.get(refusing.url)?.errorType).toBe(
          "auth",
        ),
      { timeout: 3_000 },
    );
    expect(result.current.eoseReceived).toBe(true);
  });

  it("does not flag a relay that answered normally", async () => {
    const open = await relay({ kind: "normal" });
    const { result } = renderHook(
      () => useReqTimelineEnhanced("auth-3", { kinds: [1] }, [open.url]),
      { wrapper: wrapper(new EventStore()) },
    );
    await waitFor(() => expect(result.current.eoseReceived).toBe(true));
    expect(result.current.relayStates.get(open.url)?.errorType).toBeUndefined();
  });
});

describe("useReqTimelineEnhanced resume after a reconnect", () => {
  const now = Math.floor(Date.now() / 1000);

  function noteAt(created_at: number, content: string): NostrEvent {
    return finalizeEvent(
      { kind: 1, created_at, tags: [], content },
      generateSecretKey(),
    );
  }

  it("re-asks a dropped relay only for what came after what it delivered", async () => {
    const delivered = noteAt(now - 3_600, "delivered");
    const r = await relay({ kind: "normal", events: [delivered] });
    const { result } = renderHook(
      () =>
        useReqTimelineEnhanced("resume-1", { kinds: [1] }, [r.url], {
          stream: true,
        }),
      { wrapper: wrapper(new EventStore()) },
    );
    await waitFor(() => expect(result.current.eoseReceived).toBe(true));

    r.drop();
    await waitFor(() => expect(r.reqFilters()).toHaveLength(2), {
      timeout: 5_000,
    });

    const [first, second] = r.reqFilters();
    expect(first.since).toBeUndefined();
    expect(second.since).toBe(delivered.created_at - RESUME_OVERLAP_SECONDS);
  });

  it("does not let an event that fails verification move the cursor", async () => {
    // A forged event stamped "now" would otherwise push `since` past every
    // genuine event this relay published during the outage.
    const genuine = noteAt(now - 3_600, "genuine");
    const forged = { ...noteAt(now, "x"), content: "forged" };
    const r = await relay({ kind: "normal", events: [genuine, forged] });
    const { result } = renderHook(
      () =>
        useReqTimelineEnhanced("resume-2", { kinds: [1] }, [r.url], {
          stream: true,
        }),
      { wrapper: wrapper(new EventStore()) },
    );
    await waitFor(() => expect(result.current.eoseReceived).toBe(true));
    expect(result.current.events.map((e) => e.content)).toEqual(["genuine"]);

    r.drop();
    await waitFor(() => expect(r.reqFilters()).toHaveLength(2), {
      timeout: 5_000,
    });

    expect(r.reqFilters()[1].since).toBe(
      genuine.created_at - RESUME_OVERLAP_SECONDS,
    );
  });
});
