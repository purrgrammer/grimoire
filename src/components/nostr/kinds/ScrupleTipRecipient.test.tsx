// @vitest-environment jsdom
/**
 * The recipient lookup behind a Scruple tip (`useScrupleTip`).
 *
 * Without the recipient's kind 10022 a tip's amount is never shown: while the
 * lookup runs it reads "checking recipient…", once it settles empty the tip
 * is invalid, and a 10022 arriving later still upgrades it. The loaders are
 * stubbed so nothing here opens a socket.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { EMPTY, NEVER, Subject, type Observable } from "rxjs";
import { EventStoreProvider } from "applesauce-react/providers";

import { ScrupleTipCompactPreview } from "../compact/ScrupleTipCompactPreview";
import eventStore from "@/services/event-store";
import { TIP_CONFIG_WAIT_MS } from "@/hooks/useScrupleTip";
import { buildTip, buildTipConfig, fill } from "@/test/scruple-tip-fixtures";
import type { NostrEvent } from "@/types/nostr";

const loader = vi.hoisted(() => ({
  next: () => undefined as unknown as Observable<unknown>,
}));

vi.mock("@/services/loaders", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  batchedAddressLoader: () => loader.next(),
  addressLoader: () => EMPTY,
  eventLoader: () => EMPTY,
  profileLoader: () => EMPTY,
}));

vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" }, state: {} }),
  useAddWindow: () => vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

let n = 0;
function freshTip(amount = 5000n) {
  const config = buildTipConfig({ sk: fill(0xc0 + n++, 32) });
  return {
    config,
    tip: buildTip({ recipient: config.pubkey, amounts: [amount] }),
  };
}

function show(tip: NostrEvent) {
  return render(
    <EventStoreProvider eventStore={eventStore}>
      <ScrupleTipCompactPreview event={tip} />
    </EventStoreProvider>,
  );
}

describe("Scruple tip recipient lookup", () => {
  it("settles to invalid when the loader completes without a 10022", () => {
    loader.next = () => EMPTY;
    const { tip } = freshTip();
    const { container } = show(tip);
    expect(container.textContent).toContain(
      "recipient does not list Scruple tips",
    );
    expect(container.textContent).not.toMatch(/grains|XSL|5,000/);
  });

  it("settles to invalid after the backstop when the loader never answers", () => {
    vi.useFakeTimers();
    loader.next = () => NEVER;
    const { tip } = freshTip();
    const { container } = show(tip);
    expect(container.textContent).toContain("checking recipient…");
    expect(container.textContent).not.toMatch(/grains|5,000/);
    act(() => vi.advanceTimersByTime(TIP_CONFIG_WAIT_MS));
    expect(container.textContent).toContain(
      "recipient does not list Scruple tips",
    );
  });

  it("upgrades to valid when the 10022 arrives, even after settling", () => {
    const pending = new Subject<unknown>();
    loader.next = () => pending;
    const { tip, config } = freshTip(50_000_000n);
    const { container } = show(tip);
    act(() => pending.complete());
    expect(container.textContent).toContain(
      "recipient does not list Scruple tips",
    );
    act(() => {
      eventStore.add(config);
    });
    expect(container.textContent).toContain("0.5 XSL");
    expect(container.textContent).toContain("not verified");
  });
});
