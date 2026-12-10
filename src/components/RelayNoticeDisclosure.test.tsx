// @vitest-environment happy-dom
/**
 * Owner feedback: the "results may be incomplete" notices took a lot of the
 * window for something most readers do not act on. They are one line now,
 * collapsed by default, and the per-relay detail — with its Authenticate
 * buttons — opens on demand.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BehaviorSubject } from "rxjs";

const authenticateRelay = vi.fn(async () => {});

vi.mock("@/services/relay-pool", () => ({
  default: {
    relays: new Map([
      [
        "wss://gated.example/",
        {
          status$: new BehaviorSubject({
            challenge: "c",
            authenticated: false,
          }),
        },
      ],
    ]),
  },
}));
vi.mock("@/hooks/useAccount", () => ({
  useAccount: () => ({ canSign: true }),
}));
vi.mock("@/hooks/useRelayState", () => ({
  useRelayState: () => ({ authenticateRelay, relays: {} }),
}));
vi.mock("@/components/nostr/RelayLink", () => ({
  RelayLink: ({ url }: { url: string }) => <span>{url}</span>,
}));

import { ReqAuthNotice } from "./ReqAuthNotice";
import { RelayLoadNotice } from "./chat/RelayLoadNotice";

afterEach(cleanup);

const toggle = () => screen.getByRole("button", { expanded: false });

describe("ReqAuthNotice", () => {
  it("is one collapsed line by default", () => {
    render(
      <ReqAuthNotice
        relays={["wss://gated.example/"]}
        allRefused={false}
        empty={false}
      />,
    );
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().textContent).toContain(
      "1 relay needs auth · results may be incomplete",
    );
    expect(screen.queryByText("wss://gated.example/")).toBeNull();
    expect(screen.queryByRole("button", { name: "Authenticate" })).toBeNull();
  });

  it("says authentication is required without expanding when every relay refused", () => {
    render(
      <ReqAuthNotice relays={["wss://gated.example/"]} allRefused empty />,
    );
    expect(toggle().textContent).toContain(
      "No events: authentication required",
    );
  });

  it("expands to the relays and their Authenticate buttons", () => {
    render(
      <ReqAuthNotice
        relays={["wss://gated.example/"]}
        allRefused={false}
        empty
      />,
    );
    const button = toggle();
    fireEvent.click(button);

    expect(button.getAttribute("aria-expanded")).toBe("true");
    const details = document.getElementById(
      button.getAttribute("aria-controls")!,
    );
    expect(details?.textContent).toContain("wss://gated.example/");
    fireEvent.click(screen.getByRole("button", { name: "Authenticate" }));
    expect(authenticateRelay).toHaveBeenCalledWith("wss://gated.example/");

    // And closes again.
    fireEvent.click(button);
    expect(screen.queryByRole("button", { name: "Authenticate" })).toBeNull();
  });

  it("opens from the keyboard: it is a native button", () => {
    render(
      <ReqAuthNotice
        relays={["wss://gated.example/"]}
        allRefused={false}
        empty
      />,
    );
    const button = toggle();
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
  });

  it("still explains a relay that sent no challenge, once expanded", () => {
    render(
      <ReqAuthNotice
        relays={["wss://nochallenge.example/"]}
        allRefused
        empty
      />,
    );
    fireEvent.click(toggle());
    expect(screen.getByText(/sent no AUTH challenge/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Authenticate" })).toBeNull();
  });
});

describe("RelayLoadNotice (chat)", () => {
  it("collapses to one line and expands to the per-relay reasons", () => {
    render(
      <RelayLoadNotice
        state={{
          status: "partial",
          relays: {
            "wss://gated.example/": "auth-required",
            "wss://silent.example/": "timeout",
          },
        }}
      />,
    );
    const button = toggle();
    expect(button.textContent).toContain(
      "2 relays did not finish · history may be incomplete",
    );
    expect(screen.queryByText(/Timed out/)).toBeNull();

    fireEvent.click(button);
    expect(screen.getByText(/Timed out/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Authenticate" })).toBeTruthy();
  });
});
