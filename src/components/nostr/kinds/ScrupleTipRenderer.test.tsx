/**
 * Kind 9322 (Scruple Tip) in the feed and in the compact row.
 *
 * The rule under test: a tip validated offline is never presented as paid.
 * Every amount also says it is not verified with the mint, and no recipient
 * config is needed to draw one; a malformed token draws no number; and the message goes through RichText like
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
import { buildTip, fill } from "@/test/scruple-tip-fixtures";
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

// Each test signs its own tip; no recipient config is ever involved.
let n = 0;
const tip = (extra: Parameters<typeof buildTip>[0] = {}) =>
  buildTip({ sk: fill(0x60 + n++, 32), ...extra });

describe("Scruple tip registration", () => {
  it("has a feed renderer and a compact preview", () => {
    expect(compactRenderers[SCRUPLE_TIP_KIND]).toBe(ScrupleTipCompactPreview);
  });
});

describe.each(views)("Scruple tip — %s", (_name, render) => {
  it("a well-formed token shows its amount, not verified with the mint", () => {
    const html = render(tip({ amounts: [50_000_000n] }));
    expect(html).toContain("0.5 XSL");
    expect(html).toContain("℈");
    expect(html).toContain("not verified");
    expect(html).not.toMatch(/checking|could not be validated/);
    expect(html).not.toMatch(NEVER);
  });

  it("a malformed token shows no amount, just why", () => {
    const html = render(tip({ scash: "scashAAAAA" }));
    expect(html).toContain("could not be validated");
    expect(html).toMatch(/token rejected/);
    expect(html).not.toMatch(/grains|XSL|℈/);
    expect(html).not.toContain("not verified");
  });

  it("a hostile message renders inert, through RichText", () => {
    const hostile =
      '<script>alert(1)</script><img src=x onerror="alert(2)"> [x](javascript:alert(3)) <a href="javascript:alert(4)">y</a>';
    const event = tip({ content: hostile });
    const html = render(event);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img[^>]*onerror/i);
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain("&lt;script&gt;");
    // The same body as a kind-1 note renders the same text: one path.
    const note = { ...event, kind: 1, tags: [] };
    expect(inStore(<KindRenderer event={note} />)).toContain("&lt;script&gt;");
  });
});

describe("Scruple tip — feed only", () => {
  it("shows only the shortened federation id: no gateway host, no link", () => {
    const html = inStore(<KindRenderer event={tip()} />);
    expect(html).toContain("a1a1a1a1…a1a1");
    // The `u` tag's gateway hint and the token's gateway URL are the
    // sender's word.
    expect(html).not.toContain("mint.example.com");
    expect(html).not.toContain("g1.scruple.money");
  });

  it("never prints the amount tag's figure", () => {
    const html = inStore(
      <KindRenderer
        event={tip({ amounts: [5000n], amountTag: "777777777" })}
      />,
    );
    expect(html).toContain("5,000 grains");
    expect(html).not.toMatch(/777,?777,?777|7\.77777777/);
  });

  it("stops embedding tipped tips at the quote depth limit", () => {
    // A chain: tip4 → tip3 → tip2 → tip1.
    let target = tip({ amounts: [1000n] });
    eventStore.add(target);
    for (let i = 0; i < 3; i++) {
      target = tip({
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
