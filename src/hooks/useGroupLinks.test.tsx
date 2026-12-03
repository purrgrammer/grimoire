// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { finalizeEvent, generateSecretKey } from "nostr-tools/pure";
import { addSeenRelay } from "applesauce-core/helpers/relays";
import eventStore from "@/services/event-store";
import { useGroupLinks } from "./useGroupLinks";
import type { NostrEvent } from "@/types/nostr";

const HERE = "wss://here.example.com/";
const ELSEWHERE = "wss://elsewhere.example.com/";
let counter = 0;

function publish(relay: string, d: string, tags: string[][]) {
  // A relay key per relay: kind 39000 is addressable, so two relays' copies
  // only coexist in the store because their authors differ.
  const event = finalizeEvent(
    {
      kind: 39000,
      content: "",
      created_at: Math.floor(Date.now() / 1000),
      tags: [["d", d], ...tags],
    },
    generateSecretKey(),
  ) as NostrEvent;
  addSeenRelay(event, relay);
  eventStore.add(event);
}

describe("useGroupLinks", () => {
  it("reads each group's links from the copy its own relay served", async () => {
    const child = `child-${Date.now()}-${counter++}`;
    // The same group id on two relays, parented differently.
    publish(HERE, child, [["parent", "tech"]]);
    publish(ELSEWHERE, child, [["parent", "social"]]);
    const groups = [
      { groupId: child, relayUrl: HERE },
      { groupId: child, relayUrl: ELSEWHERE },
    ];

    const { result } = renderHook(() => useGroupLinks(groups));

    await waitFor(() => expect(result.current.size).toBe(2));
    expect(result.current.get(`${HERE}'${child}`)?.parent).toBe("tech");
    expect(result.current.get(`${ELSEWHERE}'${child}`)?.parent).toBe("social");
  });

  it("has nothing to say about a group whose relay sent no metadata", async () => {
    const lonely = `lonely-${Date.now()}-${counter++}`;
    publish(ELSEWHERE, lonely, [["parent", "social"]]);
    const groups = [{ groupId: lonely, relayUrl: HERE }];

    const { result } = renderHook(() => useGroupLinks(groups));

    // Another relay's opinion of a same-named group is not this group's.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result.current.size).toBe(0);
  });
});
