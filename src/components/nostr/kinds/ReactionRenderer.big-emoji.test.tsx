/**
 * A reaction (kind 7) whose content is emoji-only is enlarged exactly like an
 * emoji-only note body, in the feed and in the detail view, when the "Big
 * emoji" setting is on. The detection and the tiers are RichText's own
 * (`src/lib/emoji-only.ts`); this file checks the wiring into the reaction.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EventStoreProvider } from "applesauce-react/providers";
import { DetailKindRenderer, KindRenderer } from "./index";
import { ReactionCompactPreview } from "../compact/ReactionCompactPreview";
import eventStore from "@/services/event-store";
import { settingsManager } from "@/services/settings";
import type { NostrEvent } from "@/types/nostr";

vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" }, state: {} }),
  useAddWindow: () => vi.fn(),
}));

const BLOB = "https://emoji.example/blob.png";

function reaction(content: string, tags: string[][] = []): NostrEvent {
  return {
    id: "0".repeat(64),
    pubkey: "1".repeat(64),
    created_at: 1,
    kind: 7,
    sig: "2".repeat(128),
    content,
    tags: [["e", "3".repeat(64)], ["p", "4".repeat(64)], ...tags],
  };
}

function inStore(node: ReactNode) {
  return renderToStaticMarkup(
    <EventStoreProvider eventStore={eventStore}>{node}</EventStoreProvider>,
  );
}

const views = [
  ["feed", (e: NostrEvent) => inStore(<KindRenderer event={e} />)],
  ["detail", (e: NostrEvent) => inStore(<DetailKindRenderer event={e} />)],
] as const;

afterEach(() => {
  settingsManager.reset();
});

describe.each(views)("a reaction in the %s view", (_view, render) => {
  it("enlarges a lone unicode emoji at the single tier", () => {
    const html = render(reaction("🤙"));
    expect(html).toContain('data-emoji-only="single"');
    expect(html).toContain("text-5xl");
    expect(html).not.toContain("text-xl");
  });

  it("enlarges a heart too, instead of the small heart icon", () => {
    const html = render(reaction("❤️"));
    expect(html).toContain('data-emoji-only="single"');
    expect(html).not.toContain("fill-red-500");
  });

  it("enlarges a short run at the multi tier", () => {
    expect(render(reaction("🔥🔥🔥"))).toContain('data-emoji-only="multi"');
  });

  it("enlarges a NIP-30 custom emoji with the tier's image size", () => {
    const html = render(reaction(":blob:", [["emoji", "blob", BLOB]]));
    expect(html).toContain('data-emoji-only="single"');
    expect(html).toContain("size-12");
    expect(html).toContain(`src="${BLOB}"`);
    expect(html).not.toContain("size-6");
  });

  it("does not enlarge a custom emoji whose URL cannot load", () => {
    const html = render(
      reaction(":blob:", [["emoji", "blob", "javascript:alert(1)"]]),
    );
    expect(html).not.toContain("data-emoji-only");
    expect(html).not.toContain("size-12");
  });

  it.each([
    ["+", "fill-red-500"],
    ["", "fill-red-500"],
  ])("keeps %j as the like icon", (content, icon) => {
    const html = render(reaction(content));
    expect(html).not.toContain("data-emoji-only");
    expect(html).toContain(icon);
  });

  it('keeps "-" as it is today', () => {
    const html = render(reaction("-"));
    expect(html).not.toContain("data-emoji-only");
    expect(html).toContain('<span class="text-xl">-</span>');
  });

  it("keeps a text reaction as it is today", () => {
    const html = render(reaction("lol"));
    expect(html).not.toContain("data-emoji-only");
    expect(html).toContain('<span class="text-xl">lol</span>');
  });

  it("renders exactly as today with the setting off", () => {
    settingsManager.updateSetting("appearance", "bigEmoji", false);
    const unicode = render(reaction("🤙"));
    expect(unicode).not.toContain("data-emoji-only");
    expect(unicode).toContain('<span class="text-xl">🤙</span>');

    expect(render(reaction("❤️"))).toContain("fill-red-500");

    const custom = render(reaction(":blob:", [["emoji", "blob", BLOB]]));
    expect(custom).not.toContain("data-emoji-only");
    expect(custom).toContain("size-6");
  });
});

describe("the one-line compact preview", () => {
  it("never enlarges a reaction", () => {
    const html = inStore(<ReactionCompactPreview event={reaction("🤙")} />);
    expect(html).not.toContain("data-emoji-only");
    expect(html).not.toContain("text-5xl");
  });
});
