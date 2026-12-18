/**
 * Kind 9322 (Scruple Tip) in the feed, the compact row and the detail view.
 *
 * The feed and compact rows look like a zap: amount, recipient, message, the
 * tipped event, and nothing else. The federation, the gateway and the "not
 * verified with the mint" caveat live in the detail view, as inert text. A
 * tip is never presented as paid, a malformed token draws no number, and the
 * message goes through RichText like every other kind's content.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EventStoreProvider } from "applesauce-react/providers";
import { finalizeEvent } from "nostr-tools/pure";

// Static rather than per-test: the registry pulls every renderer through.
import { DetailKindRenderer, KindRenderer, detailRenderers } from "./index";
import {
  MAX_TIP_EMBED_DEPTH,
  ScrupleTipDetailRenderer,
} from "./ScrupleTipRenderer";
import { ScrupleTipCompactPreview } from "../compact/ScrupleTipCompactPreview";
import { compactRenderers } from "../compact";
import eventStore from "@/services/event-store";
import { SCRUPLE_TIP_KIND } from "@/constants/kinds";
import { derivePlaceholderName } from "@/lib/nostr-utils";
import {
  FED_HEX,
  RECIPIENT,
  buildTip,
  fill,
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

const feed = (e: NostrEvent) => inStore(<KindRenderer event={e} />);
const compact = (e: NostrEvent) =>
  inStore(<ScrupleTipCompactPreview event={e} />);
const detail = (e: NostrEvent) => inStore(<DetailKindRenderer event={e} />);

const views = [
  ["feed", feed],
  ["compact", compact],
  ["detail", detail],
] as const;

const NEVER = /\b(paid|confirmed|received)\b/i;
const HOSTILE =
  '<script>alert(1)</script><img src=x onerror="alert(2)"> [x](javascript:alert(3)) <a href="javascript:alert(4)">y</a>';

// Each test signs its own tip; no recipient config is ever involved.
let n = 0;
const tip = (extra: Parameters<typeof buildTip>[0] = {}) =>
  buildTip({ sk: fill(0x60 + n++, 32), ...extra });

let noteN = 0;
function note(content: string): NostrEvent {
  const e = finalizeEvent(
    { kind: 1, created_at: 1_800_000_000 + noteN++, content, tags: [] },
    fill(0x90 + noteN, 32),
  ) as NostrEvent;
  expect(eventStore.add(e)).not.toBeNull();
  return e;
}

/** The root element's class list. */
function rootClass(html: string): string[] {
  return (html.match(/^<[a-z]+ class="([^"]*)"/)?.[1] ?? "").split(/\s+/);
}

describe("Scruple tip registration", () => {
  it("has a feed renderer, a compact preview and a detail renderer", () => {
    expect(compactRenderers[SCRUPLE_TIP_KIND]).toBe(ScrupleTipCompactPreview);
    expect(detailRenderers[SCRUPLE_TIP_KIND]).toBe(ScrupleTipDetailRenderer);
  });
});

describe.each(views)("Scruple tip — %s", (_name, render) => {
  it("a well-formed token shows its amount", () => {
    const html = render(tip({ amounts: [50_000_000n] }));
    expect(html).toContain("0.5 XSL");
    expect(html).toContain("℈");
    expect(html).not.toMatch(/checking|Invalid Scruple tip/);
    expect(html).not.toMatch(NEVER);
  });

  it("a malformed token shows no amount, just why", () => {
    const html = render(tip({ scash: "scashAAAAA" }));
    expect(html).toContain("Invalid Scruple tip");
    expect(html).toMatch(/token rejected/);
    expect(html).not.toMatch(/grains|XSL|℈/);
    expect(html).not.toContain("not verified");
  });

  it("a hostile message renders inert, through RichText", () => {
    const event = tip({ content: HOSTILE });
    const html = render(event);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img[^>]*onerror/i);
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain("&lt;script&gt;");
    // The same body as a kind-1 note renders the same text: one path.
    const asNote = { ...event, kind: 1, tags: [] };
    expect(feed(asNote)).toContain("&lt;script&gt;");
  });

  it("never prints the amount tag's figure", () => {
    const html = render(tip({ amounts: [5000n], amountTag: "777777777" }));
    expect(html).toContain("5,000 grains");
    expect(html).not.toMatch(/777,?777,?777|7\.77777777/);
  });
});

describe("Scruple tip — feed row looks like a zap", () => {
  it("shows amount, recipient, message and the tipped note, nothing else", () => {
    const target = note("the tipped note body");
    const html = feed(
      tip({ amounts: [5000n], content: "thanks for this", e: target.id }),
    );
    expect(html).toContain("5,000 grains");
    expect(html).toContain(derivePlaceholderName(RECIPIENT));
    expect(html).toContain("thanks for this");
    expect(html).toContain("the tipped note body");
    expect(html).not.toMatch(/not verified/i);
    expect(html).not.toMatch(/federation/i);
    expect(html).not.toContain(FED_HEX.slice(0, 8));
    expect(html).not.toContain("mint.example.com");
    expect(html).not.toContain("g1.scruple.money");
  });

  it("uses the zap row's amount line", () => {
    const html = feed(tip());
    expect(html).toContain('class="flex flex-col gap-2"');
    expect(html).toContain('class="flex items-center gap-2"');
    expect(html).toMatch(/class="[^"]*text-lg font-light text-zap/);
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
    const html = feed(target);
    expect(html).toContain("nested too deep");
    // Depths 0, 1 and 2 draw an amount; the fourth tip is never embedded.
    expect(html.match(/decoded from the tip/g)).toHaveLength(
      MAX_TIP_EMBED_DEPTH + 1,
    );
  });
});

describe("Scruple tip — compact row is one line", () => {
  it("is a single truncating flex row, with the tipped note inline", () => {
    const target = note("compact tipped body");
    const html = compact(
      tip({
        content: "a long tip message ".repeat(20),
        e: target.id,
      }),
    );
    const cls = rootClass(html);
    expect(cls).toEqual(
      expect.arrayContaining(["flex", "items-center", "truncate"]),
    );
    expect(cls).not.toContain("flex-wrap");
    expect(cls).not.toContain("whitespace-normal");
    expect(html).not.toContain("flex-wrap");
    expect(html).toContain("compact tipped body");
    expect(html).not.toMatch(/not verified/i);
  });

  it("previews a tipped zap through its zap request, like the zap row", () => {
    const zapper = fill(0xc1, 32);
    const request = finalizeEvent(
      {
        kind: 9734,
        created_at: 1_800_000_000,
        content: "zap request comment",
        tags: [
          ["p", RECIPIENT],
          ["amount", "21000"],
          ["relays", "wss://relay.example.com"],
        ],
      },
      zapper,
    );
    const receipt = finalizeEvent(
      {
        kind: 9735,
        created_at: 1_800_000_001,
        content: "",
        tags: [
          ["p", RECIPIENT],
          ["description", JSON.stringify(request)],
        ],
      },
      fill(0xc2, 32),
    ) as NostrEvent;
    expect(eventStore.add(receipt)).not.toBeNull();
    const html = compact(tip({ e: receipt.id }));
    expect(html).toContain("zap request comment");
  });

  it("an invalid token is one truncated line", () => {
    const cls = rootClass(compact(tip({ scash: "scashAAAAA" })));
    expect(cls).toContain("truncate");
    expect(cls).not.toContain("whitespace-normal");
  });
});

describe("Scruple tip — detail view", () => {
  it("shows federation, gateways, validation and notes", () => {
    const html = detail(
      tip({
        amounts: [3000n, 2000n],
        gatewayUrl: "https://gw.token.example/",
        uGateway: "https://gw.utag.example/",
        memo: "for the coffee",
      }),
    );
    expect(html).toContain(FED_HEX);
    expect(html).toContain("not verified with the mint");
    expect(html).toContain("checksum ok");
    expect(html).toContain("2 notes");
    expect(html).toContain("3,000 grains");
    expect(html).toContain("2,000 grains");
    expect(html).toContain("5,000 grains");
    expect(html).toContain("for the coffee");
  });

  it("links an http(s) gateway, cleaned, in a new tab", () => {
    const html = detail(
      tip({
        gatewayUrl: "https://gw.token.example/path",
        uGateway: "  HTTPS://GW.UTAG.EXAMPLE  ",
      }),
    );
    for (const href of [
      "https://gw.token.example/path",
      "https://gw.utag.example/",
    ]) {
      const anchor = html.match(
        new RegExp(`<a [^>]*href="${href.replace(/[.?/]/g, "\\$&")}"[^>]*>`),
      )?.[0];
      expect(anchor).toBeDefined();
      expect(anchor).toContain('target="_blank"');
      expect(anchor).toContain('rel="noopener noreferrer"');
    }
    // The raw, uncleaned spelling is never an href.
    expect(html).not.toContain('href="  HTTPS');
  });

  it.each([
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:text/html,<script>alert(1)</script>"],
    ["file:", "file:///etc/passwd"],
    ["tab in the scheme", "java\tscript:alert(1)"],
    ["newline in the scheme", " java\nscript:alert(1) "],
    ["relative path", "/gateway/path"],
    ["protocol-relative", "//evil.example/"],
    ["garbage", "not a url at all"],
  ])("a %s gateway is inert text: no anchor, no href", (_l, value) => {
    const html = detail(tip({ gatewayUrl: value, uGateway: value }));
    expect(html).not.toMatch(/<a\b/);
    expect(html).not.toMatch(/href=/);
    expect(html).not.toMatch(/<script/i);
  });

  it("renders a hostile memo and gateway escaped", () => {
    const html = detail(
      tip({
        gatewayUrl: "javascript:alert(1)",
        uGateway: '<script>alert("u")</script>',
        memo: '<img src=x onerror="alert(2)">',
      }),
    );
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain("javascript:alert(1)");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=x");
  });

  it("clips a long gateway for display, never in the href", () => {
    const long = "https://x.example/" + "a".repeat(1000);
    const html = detail(tip({ uGateway: long }));
    expect(html).toContain(`href="${long}"`);
    expect(html).toContain(`>${long.slice(0, 256)}…<`);
  });
});
