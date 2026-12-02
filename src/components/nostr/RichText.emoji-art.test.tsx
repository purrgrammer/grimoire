/**
 * Emoji art: an emoji-only body of several rows, whose rows must touch.
 *
 * The detection is `src/lib/emoji-only.test.ts`. This is the layout it turns
 * on, and — as much — the bodies it must leave exactly as they were.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RichText } from "./RichText";
import { DefaultCompactPreview } from "./compact";
import { ChatMessageBody } from "@/components/chat/ChatMessageBody";
import { settingsManager } from "@/services/settings";
import type { NostrEvent } from "@/types/nostr";

vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" }, state: {} }),
  useAddWindow: () => vi.fn(),
}));

const EMOJI = "https://lokuyow.github.io/images/nostr/emoji/kubipaca_gaming";

/**
 * Content and emoji tags of the public note this was reported against
 * (eae318b2…b3416): a head on one line, a two-tile body on the next.
 */
const KUBIPACA_TAGS = [
  ["emoji", "kubipaca_kao_gaming", `${EMOJI}/kubipaca_kao_gaming.webp`],
  [
    "emoji",
    "kubipaca_karada_l_gaming",
    `${EMOJI}/kubipaca_karada_l_gaming.webp`,
  ],
  [
    "emoji",
    "kubipaca_karada_r_gaming",
    `${EMOJI}/kubipaca_karada_r_gaming.webp`,
  ],
];
const KUBIPACA =
  ":kubipaca_kao_gaming:\n:kubipaca_karada_l_gaming::kubipaca_karada_r_gaming:";

function note(content: string, tags: string[][] = []): NostrEvent {
  return {
    id: "0".repeat(64),
    pubkey: "1".repeat(64),
    created_at: 1,
    kind: 1,
    sig: "2".repeat(128),
    content,
    tags,
  };
}

function body(event: NostrEvent, bigEmoji = true) {
  return renderToStaticMarkup(
    <RichText event={event} className="text-sm" options={{ bigEmoji }} />,
  );
}

/**
 * The class list of the body element: the first `div`, since React hoists
 * `<link rel="preload">` for the images ahead of it in a static render.
 */
function rootClasses(html: string) {
  return (html.match(/<div[^>]* class="([^"]*)"/)?.[1] ?? "").split(" ");
}

afterEach(() => {
  settingsManager.reset();
});

describe("the reported post", () => {
  it("renders rows one emoji tall, in the multi tier", () => {
    const html = body(note(KUBIPACA, KUBIPACA_TAGS));
    const classes = rootClasses(html);

    expect(html).toContain("data-emoji-art");
    expect(html).toContain('data-emoji-only="multi"');
    // The line is as tall as the 32px image, not the tier's looser leading.
    expect(classes).toContain("leading-8");
    expect(classes).not.toContain("leading-tight");
    expect(classes).not.toContain("leading-relaxed");
    expect(html.match(/<img /g)).toHaveLength(3);
    for (const img of html.match(/<img [^>]*>/g) ?? []) {
      expect(img).toContain("size-8");
      expect(img).toContain("align-bottom");
      expect(img).not.toContain("align-text-bottom");
    }
  });

  it("tiles at normal size with Big emoji switched off", () => {
    settingsManager.updateSetting("appearance", "bigEmoji", false);
    const html = body(note(KUBIPACA, KUBIPACA_TAGS));
    const classes = rootClasses(html);

    expect(html).toContain("data-emoji-art");
    expect(html).not.toContain("data-emoji-only");
    expect(classes).toContain("text-sm");
    expect(classes).toContain("leading-5");
    expect(classes).not.toContain("leading-relaxed");
    for (const img of html.match(/<img [^>]*>/g) ?? []) {
      expect(img).toContain("size-5");
      expect(img).toContain("align-bottom");
    }
  });

  it("keeps alt text, title and source on every tile", () => {
    const html = body(note(KUBIPACA, KUBIPACA_TAGS));
    for (const [, code, url] of KUBIPACA_TAGS) {
      expect(html).toContain(`alt=":${code}:"`);
      expect(html).toContain(`title=":${code}:"`);
      expect(html).toContain(`src="${url}"`);
    }
  });

  it("keeps the line break and adds nothing between adjacent tiles", () => {
    const html = body(note(KUBIPACA, KUBIPACA_TAGS));
    // head, newline, then the two body tiles back to back
    expect(html).toMatch(
      /<img [^>]*><span dir="auto">\n<\/span><img [^>]*><img /,
    );
  });
});

describe("a drawing past the big-emoji limit", () => {
  const grid = Array.from({ length: 5 }, () =>
    ":kubipaca_karada_l_gaming::kubipaca_karada_r_gaming:".repeat(12),
  ).join("\n");

  it("tiles at normal size, with the setting on or off", () => {
    const on = body(note(grid, KUBIPACA_TAGS));
    settingsManager.updateSetting("appearance", "bigEmoji", false);
    const off = body(note(grid, KUBIPACA_TAGS));

    expect(on).toBe(off);
    expect(on).toContain("data-emoji-art");
    expect(on).not.toContain("data-emoji-only");
    expect(rootClasses(on)).toEqual(
      expect.arrayContaining(["text-sm", "leading-5"]),
    );
    expect(on.match(/<img /g)).toHaveLength(120);
  });

  it("scrolls sideways instead of wrapping a row", () => {
    const classes = rootClasses(body(note(grid, KUBIPACA_TAGS)));
    expect(classes).toContain("whitespace-pre");
    expect(classes).not.toContain("whitespace-pre-wrap");
    expect(classes).toContain("overflow-x-auto");
    expect(classes).toContain("overflow-y-hidden");
  });

  it("keeps a space the author typed between tiles", () => {
    const html = body(
      note(
        ":kubipaca_kao_gaming: :kubipaca_kao_gaming:\n:kubipaca_kao_gaming:",
        KUBIPACA_TAGS,
      ),
    );
    expect(html).toMatch(/<img [^>]*><span dir="auto"> <\/span><img /);
  });
});

describe("native emoji art", () => {
  it("uses a one-em line when no image sets the height", () => {
    const classes = rootClasses(body(note("🟥🟥\n🟥🟥")));
    expect(classes).toContain("leading-none");
    expect(classes).toContain("text-3xl");
  });

  it("lets an image set the line when rows mix both kinds", () => {
    const classes = rootClasses(
      body(note("🟥:kubipaca_kao_gaming:\n🟥🟥", KUBIPACA_TAGS)),
    );
    expect(classes).toContain("leading-8");
  });
});

describe("bodies the art layout must not touch", () => {
  const untouched = (html: string) => {
    const classes = rootClasses(html);
    expect(html).not.toContain("data-emoji-art");
    expect(html).not.toContain("align-bottom");
    expect(classes).toContain("whitespace-pre-wrap");
    expect(classes).not.toContain("overflow-x-auto");
    return classes;
  };

  it("leaves prose with inline custom emoji on its relaxed leading", () => {
    const classes = untouched(
      body(
        note(
          "gm :kubipaca_kao_gaming: a line of prose\nand :kubipaca_karada_l_gaming: another",
          KUBIPACA_TAGS,
        ),
      ),
    );
    expect(classes).toContain("leading-relaxed");
    expect(classes).toContain("text-sm");
  });

  it("leaves a drawing with a caption under it alone", () => {
    const classes = untouched(
      body(note(`${KUBIPACA}\nkubipaca!`, KUBIPACA_TAGS)),
    );
    expect(classes).toContain("leading-relaxed");
  });

  it("leaves a plain multi-line text post alone", () => {
    untouched(body(note("one\ntwo\nthree")));
  });

  it("leaves a single line of emoji on the big-emoji leading", () => {
    const html = body(note(":kubipaca_kao_gaming:", KUBIPACA_TAGS));
    untouched(html);
    expect(html).toContain("leading-tight");
    expect(html).toContain("align-text-bottom");
  });

  it("leaves a RichText that did not opt in alone", () => {
    untouched(body(note(KUBIPACA, KUBIPACA_TAGS), false));
  });

  it("leaves a compact one-line preview alone", () => {
    const html = renderToStaticMarkup(
      <DefaultCompactPreview event={note(KUBIPACA, KUBIPACA_TAGS)} />,
    );
    expect(html).not.toContain("data-emoji-art");
    expect(html).not.toContain("align-bottom");
    expect(html).toContain("line-clamp-1");
    expect(html).toContain("size-5");
  });
});

describe("a chat message", () => {
  const message = { ...note(KUBIPACA, KUBIPACA_TAGS), kind: 9 };

  it("tiles the same way", () => {
    const html = renderToStaticMarkup(<ChatMessageBody event={message} />);
    expect(html).toContain("data-emoji-art");
    expect(rootClasses(html)).toContain("leading-8");
    expect(rootClasses(html)).not.toContain("leading-tight");
  });

  it("tiles only the body under a reply quote", () => {
    const html = renderToStaticMarkup(
      <ChatMessageBody event={message} replyPreview={<span>quote</span>} />,
    );
    // The outer element, which holds the quote, keeps the chat's own type…
    expect(rootClasses(html)).toEqual(
      expect.arrayContaining([
        "text-sm",
        "leading-tight",
        "whitespace-pre-wrap",
      ]),
    );
    // …and one inner wrapper carries the art layout.
    expect(html).toMatch(
      /<span>quote<\/span><div class="[^"]*leading-8[^"]*" data-emoji-only="multi" data-emoji-art="true">/,
    );
    expect(html.match(/data-emoji-art/g)).toHaveLength(1);
  });
});
