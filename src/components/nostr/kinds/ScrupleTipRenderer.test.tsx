/**
 * Kind 9322 (Scruple Tip) in the feed and in the compact row.
 *
 * The rule under test: a tip validated offline is never presented as paid.
 * Every state that draws a number also says it is not verified with the mint;
 * an invalid tip draws no number; and the message goes through RichText like
 * every other kind's content, so markup in it stays inert.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EventStoreProvider } from "applesauce-react/providers";

// Static rather than per-test: the registry pulls every renderer through.
import { KindRenderer } from "./index";
import { ScrupleTipCompactPreview } from "../compact/ScrupleTipCompactPreview";
import { compactRenderers } from "../compact";
import eventStore from "@/services/event-store";
import { SCRUPLE_TIP_KIND } from "@/constants/kinds";
import {
  buildTip,
  buildTipConfig,
  fill,
  PK_LEN,
} from "@/test/scruple-tip-fixtures";
import type { NostrEvent } from "@/types/nostr";

vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" }, state: {} }),
  useAddWindow: () => vi.fn(),
}));

function inStore(node: ReactNode) {
  return renderToStaticMarkup(
    <EventStoreProvider eventStore={eventStore}>{node}</EventStoreProvider>,
  );
}

const views = [
  ["feed", (e: NostrEvent) => inStore(<KindRenderer event={e} />)],
  [
    "compact",
    (e: NostrEvent) => inStore(<ScrupleTipCompactPreview event={e} />),
  ],
] as const;

const NEVER = /\b(paid|confirmed|received)\b/i;

// A distinct recipient per state, so one test's 10022 in the shared store
// cannot upgrade another's tip.
const recipientSk = (n: number) => fill(0x60 + n, 32);
const tipTo = (n: number, extra: Parameters<typeof buildTip>[0] = {}) => {
  const config = buildTipConfig({ sk: recipientSk(n) });
  return { config, tip: buildTip({ recipient: config.pubkey, ...extra }) };
};

describe("Scruple tip registration", () => {
  it("has a feed renderer and a compact preview", () => {
    expect(compactRenderers[SCRUPLE_TIP_KIND]).toBe(ScrupleTipCompactPreview);
  });
});

describe.each(views)("Scruple tip — %s", (_name, render) => {
  it("recipient-unchecked: amount, not-verified caveat, no paid wording", () => {
    const { tip } = tipTo(1, { amounts: [5000n] });
    const html = render(tip);
    expect(html).toContain("5,000 grains");
    expect(html).toContain("not verified");
    expect(html).toContain("℈");
    expect(html).not.toMatch(NEVER);
  });

  it("valid once the recipient's 10022 is in the store", () => {
    const { tip, config } = tipTo(2, { amounts: [50_000_000n] });
    expect(eventStore.add(config)).not.toBeNull();
    const html = render(tip);
    expect(html).toContain("0.5 XSL");
    expect(html).toContain("not verified");
    expect(html).not.toContain("recipient unchecked");
    expect(html).not.toMatch(NEVER);
  });

  it("refundable reads as pending", () => {
    const { tip } = tipTo(3, { locktime: 1_900_000_000n });
    const html = render(tip);
    expect(html).toContain("pending");
    expect(html).toContain("not verified");
    expect(html).not.toMatch(NEVER);
  });

  it("invalid shows no amount, just why", () => {
    const { tip, config } = tipTo(4, {
      amounts: [5000n],
      receiverPk: fill(0x99, PK_LEN),
    });
    eventStore.add(config);
    const html = render(tip);
    expect(html).toContain("could not be validated");
    expect(html).toMatch(/locked to a key/);
    expect(html).not.toMatch(/grains|XSL|℈|5,000/);
    expect(html).not.toContain("not verified");
  });

  it("a hostile message renders inert, through RichText", () => {
    const hostile =
      '<script>alert(1)</script><img src=x onerror="alert(2)"> [x](javascript:alert(3)) <a href="javascript:alert(4)">y</a>';
    const { tip } = tipTo(5, { content: hostile });
    const html = render(tip);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img[^>]*onerror/i);
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain("&lt;script&gt;");
    // The same body as a kind-1 note renders the same text: one path.
    const note = { ...tip, kind: 1, tags: [] };
    expect(inStore(<KindRenderer event={note} />)).toContain("&lt;script&gt;");
  });
});

describe("Scruple tip — feed only", () => {
  it("shows the federation and gateway host as plain text, never a link", () => {
    const { tip } = tipTo(6);
    const html = inStore(<KindRenderer event={tip} />);
    expect(html).toContain("a1a1a1a1…a1a1");
    expect(html).toContain("mint.example.com");
    expect(html).not.toMatch(/href="[^"]*mint\.example\.com/);
    expect(html).not.toContain("g1.scruple.money");
  });

  it("never prints the amount tag's figure", () => {
    const { tip } = tipTo(7, { amounts: [5000n], amountTag: "777777777" });
    const html = inStore(<KindRenderer event={tip} />);
    expect(html).toContain("5,000 grains");
    expect(html).not.toMatch(/777,?777,?777|7\.77777777/);
  });
});
