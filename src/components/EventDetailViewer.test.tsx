// @vitest-environment happy-dom
/**
 * The event window rendered a skeleton forever when no relay had the event:
 * it read `useNostrEvent`, which cannot tell "still loading" from "every relay
 * answered and none had it".
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { NostrEventStatus } from "@/hooks/useNostrEvent";

let state: { event: undefined; status: NostrEventStatus } = {
  event: undefined,
  status: "loading",
};
let asking: string[] = [];

vi.mock("@/hooks/useNostrEvent", () => ({
  useNostrEvent: () => state.event,
  useNostrEventState: () => state,
}));
vi.mock("@/hooks/useRelaysAskingForAuth", () => ({
  useRelaysAskingForAuth: () => ({ asking, authenticated: [] }),
}));

import { EventDetailViewer } from "./EventDetailViewer";

const pointer = { id: "ab".repeat(32), relays: ["wss://gated.example/"] };

afterEach(() => {
  cleanup();
  asking = [];
});

describe("EventDetailViewer without the event", () => {
  it("says the event was not found once every relay has answered", () => {
    state = { event: undefined, status: "not-found" };
    const { container } = render(<EventDetailViewer pointer={pointer} />);
    expect(container.textContent).toContain("Event not found");
    expect(container.textContent).toContain(pointer.id);
  });

  it("keeps the skeleton while the load is in flight", () => {
    state = { event: undefined, status: "loading" };
    const { container } = render(<EventDetailViewer pointer={pointer} />);
    expect(container.textContent).not.toContain("Event not found");
  });

  it("names the linked relays that want authentication", () => {
    state = { event: undefined, status: "not-found" };
    asking = ["wss://gated.example/"];
    const { container } = render(<EventDetailViewer pointer={pointer} />);
    expect(container.textContent).toContain("want authentication");
    expect(container.textContent).toContain("Authentication required");
    expect(container.textContent).toContain("None of the relays that answered");
  });
});
