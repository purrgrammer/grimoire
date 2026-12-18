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
import { MAX_TIP_EMBED_DEPTH } from "./ScrupleTipRenderer";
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

// A 10022 in the store is what lets an amount show at all.
const listed = (n: number, extra: Parameters<typeof buildTip>[0] = {}) => {
  const { tip, config } = tipTo(n, extra);
  expect(eventStore.add(config)).not.toBeNull();
  return tip;
};

describe.each(views)("Scruple tip — %s", (_name, render) => {
  it("without the recipient's 10022: checking, and no amount", () => {
    // SSR runs no effects, so the lookup never settles here: this is the
    // loading state. Settling is covered in ScrupleTipRecipient.test.tsx.
    const { tip } = tipTo(1, { amounts: [5000n] });
    const html = render(tip);
    expect(html).toContain("checking recipient…");
    expect(html).not.toMatch(/grains|XSL|℈|5,000/);
    expect(html).not.toMatch(NEVER);
  });

  it("valid once the recipient's 10022 is in the store", () => {
    const tip = listed(2, { amounts: [50_000_000n] });
    const html = render(tip);
    expect(html).toContain("0.5 XSL");
    expect(html).toContain("℈");
    expect(html).toContain("not verified");
    expect(html).not.toContain("checking recipient");
    expect(html).not.toContain("no sender proof");
    expect(html).not.toMatch(NEVER);
  });

  it("refundable reads as pending", () => {
    const tip = listed(3, { locktime: 1_900_000_000n });
    const html = render(tip);
    expect(html).toContain("pending");
    expect(html).toContain("not verified");
    expect(html).not.toMatch(NEVER);
  });

  it("invalid shows no amount, just why", () => {
    const tip = listed(4, { amounts: [5000n], receiverPk: fill(0x99, PK_LEN) });
    const html = render(tip);
    expect(html).toContain("could not be validated");
    expect(html).toMatch(/locked to a key/);
    expect(html).not.toMatch(/grains|XSL|℈|5,000/);
    expect(html).not.toContain("not verified");
  });

  it('review repro: a stray ["p"] tag cannot dodge the 10022 check', () => {
    const signed = listed(10, {
      amounts: [(1n << 62n) - 1n],
      receiverPk: fill(0x99, PK_LEN),
    });
    // The hook and the decoder must agree there is no single recipient.
    const tip = { ...signed, tags: [...signed.tags, ["p"]] };
    const html = render(tip);
    expect(html).toContain("could not be validated");
    expect(html).not.toMatch(/XSL|grains|46,116/);
  });

  it("a tip without a salt says it has no sender proof", () => {
    const tip = listed(8, { salt: null });
    const html = render(tip);
    expect(html).toContain("no sender proof");
    expect(html).toContain("not verified");
  });

  it("a hostile message renders inert, through RichText", () => {
    const hostile =
      '<script>alert(1)</script><img src=x onerror="alert(2)"> [x](javascript:alert(3)) <a href="javascript:alert(4)">y</a>';
    const tip = listed(5, { content: hostile });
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
  it("shows only the shortened federation id: no gateway host, no link", () => {
    const tip = listed(6);
    const html = inStore(<KindRenderer event={tip} />);
    expect(html).toContain("a1a1a1a1…a1a1");
    // The `u` tag's gateway hint is the sender's word, not the recipient's.
    expect(html).not.toContain("mint.example.com");
    expect(html).not.toContain("g1.scruple.money");
  });

  it("never prints the amount tag's figure", () => {
    const tip = listed(7, { amounts: [5000n], amountTag: "777777777" });
    const html = inStore(<KindRenderer event={tip} />);
    expect(html).toContain("5,000 grains");
    expect(html).not.toMatch(/777,?777,?777|7\.77777777/);
  });

  it("stops embedding tipped tips at the quote depth limit", () => {
    // A chain: tip4 → tip3 → tip2 → tip1 → note, all to the same recipient.
    const { config } = tipTo(9);
    eventStore.add(config);
    let target = buildTip({ recipient: config.pubkey, amounts: [1000n] });
    eventStore.add(target);
    for (let i = 0; i < 3; i++) {
      target = buildTip({
        recipient: config.pubkey,
        amounts: [1000n],
        e: target.id,
        createdAt: 1_800_000_001 + i,
      });
      expect(eventStore.add(target)).not.toBeNull();
    }
    const html = inStore(<KindRenderer event={target} />);
    expect(html).toContain("nested too deep");
    // Depths 0, 1 and 2 draw an amount; the fourth tip is never embedded.
    expect(html.match(/decoded from the tip/g)).toHaveLength(
      MAX_TIP_EMBED_DEPTH + 1,
    );
  });
});
