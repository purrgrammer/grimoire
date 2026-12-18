// @vitest-environment jsdom
/**
 * A Scruple tip renders from the event alone: the amount shows at once, and
 * nothing asks a relay for the recipient's kind 10022. The loaders are
 * stubbed and counted so nothing here opens a socket.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { EMPTY } from "rxjs";
import { EventStoreProvider } from "applesauce-react/providers";

import { ScrupleTipCompactPreview } from "../compact/ScrupleTipCompactPreview";
import { KindRenderer } from "./index";
import eventStore from "@/services/event-store";
import { SCRUPLE_TIP_CONFIG_KIND } from "@/constants/kinds";
import { buildTip, fill } from "@/test/scruple-tip-fixtures";

const asked = vi.hoisted(() => ({ kinds: [] as number[] }));

vi.mock("@/services/loaders", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  batchedAddressLoader: (p: { kind: number }) => {
    asked.kinds.push(p.kind);
    return EMPTY;
  },
  addressLoader: (p: { kind: number }) => {
    asked.kinds.push(p.kind);
    return EMPTY;
  },
  eventLoader: () => EMPTY,
  profileLoader: () => EMPTY,
}));

vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" }, state: {} }),
  useAddWindow: () => vi.fn(),
}));

afterEach(() => {
  cleanup();
  asked.kinds = [];
});

describe("Scruple tip without the recipient's config", () => {
  it.each([
    ["compact", ScrupleTipCompactPreview],
    ["feed", KindRenderer],
  ])("%s: shows the amount at once and requests no 10022", (_l, View) => {
    const tip = buildTip({ amounts: [5000n], sk: fill(0x71, 32) });
    const { container } = render(
      <EventStoreProvider eventStore={eventStore}>
        <View event={tip} />
      </EventStoreProvider>,
    );
    expect(container.textContent).toContain("5,000 grains");
    expect(container.textContent).toContain("not verified");
    expect(container.textContent).not.toMatch(
      /checking|could not be validated/,
    );
    expect(asked.kinds).not.toContain(SCRUPLE_TIP_CONFIG_KIND);
  });
});
