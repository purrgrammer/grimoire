// @vitest-environment jsdom
/**
 * The previous query's results must not survive into a new query's first
 * render. The state used to be reset by the subscribe effect, which runs after
 * the commit — so every query change rendered one frame of the old query's
 * events, EOSE and loading state under the new query.
 */

import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { Subject } from "rxjs";
import { EventStore } from "applesauce-core";
import { EventStoreProvider } from "applesauce-react/providers";
import { createElement, type PropsWithChildren } from "react";
import type { Filter, NostrEvent } from "nostr-tools";

const streams: { subject: Subject<NostrEvent>; onEose: () => void }[] = [];

vi.mock("@/lib/relay-subscription", () => ({
  streamWithEose: (
    _relays: string[],
    _filters: Filter[],
    opts: { onEose: () => void },
  ) => {
    const subject = new Subject<NostrEvent>();
    streams.push({ subject, onEose: opts.onEose });
    return subject;
  },
}));

vi.mock("@/lib/type-guards", () => ({
  isNostrEvent: (x: unknown) => typeof x === "object" && x !== null,
}));

import { useReqTimeline } from "./useReqTimeline";

function event(id: string): NostrEvent {
  return {
    id,
    pubkey: "aa".repeat(32),
    created_at: 1,
    kind: 1,
    tags: [],
    content: "",
    sig: "",
  };
}

const eventStore = new EventStore();
const wrapper = ({ children }: PropsWithChildren) =>
  createElement(EventStoreProvider, { eventStore }, children);

describe("useReqTimeline", () => {
  it("starts a new query empty and loading, not with the old results", () => {
    const renders: { ids: string[]; loading: boolean; eose: boolean }[] = [];
    const { rerender } = renderHook(
      ({ kind }: { kind: number }) => {
        const r = useReqTimeline(`q-${kind}`, { kinds: [kind] }, ["wss://r"]);
        renders.push({
          ids: r.events.map((e) => e.id),
          loading: r.loading,
          eose: r.eoseReceived,
        });
        return r;
      },
      { initialProps: { kind: 1 }, wrapper },
    );

    act(() => {
      streams[0].subject.next(event("old"));
      streams[0].onEose();
    });
    expect(renders.at(-1)).toEqual({
      ids: ["old"],
      loading: false,
      eose: true,
    });

    const before = renders.length;
    rerender({ kind: 2 });
    // Every render for the new query — the very first one included.
    for (const r of renders.slice(before)) {
      expect(r).toEqual({ ids: [], loading: true, eose: false });
    }

    act(() => {
      streams[1].subject.next(event("new"));
      // A late event from the superseded subscription is ignored (it was
      // unsubscribed), and could not be filed under the new query anyway.
      streams[0].subject.next(event("late"));
    });
    expect(renders.at(-1)?.ids).toEqual(["new"]);
  });

  it("is idle with no relays", () => {
    const { result } = renderHook(
      () => useReqTimeline("none", { kinds: [1] }, []),
      { wrapper },
    );
    expect(result.current.loading).toBe(false);
    expect(result.current.events).toEqual([]);
  });
});
