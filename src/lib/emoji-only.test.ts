import { describe, expect, it } from "vitest";
import {
  getParsedContent,
  textNoteTransformers,
} from "applesauce-content/text";
import {
  MAX_BIG_EMOJI,
  MAX_BIG_EMOJI_LINE_BREAKS,
  getEmojiOnlyBody,
  getEmojiOnlyTier,
  isEmojiGrapheme,
} from "./emoji-only";
import type { NostrEvent } from "@/types/nostr";

const BLOB = "https://emoji.example/blob.png";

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

/** The tier of a post, parsed the way `RichText` parses it. */
function tierOf(content: string, tags: string[][] = []) {
  return getEmojiOnlyTier(
    getParsedContent(
      note(content, tags),
      undefined,
      textNoteTransformers,
      null,
    ),
  );
}

describe("isEmojiGrapheme", () => {
  it.each([
    ["plain", "😀"],
    ["variation selector", "❤️"],
    ["skin tone", "👍🏽"],
    ["ZWJ family", "👨‍👩‍👧‍👦"],
    ["ZWJ with selector", "🏳️‍🌈"],
    ["flag", "🇸🇪"],
    ["subdivision flag", "🏴󠁧󠁢󠁳󠁣󠁴󠁿"],
    ["keycap", "1️⃣"],
    ["keycap #", "#️⃣"],
  ])("accepts %s", (_name, grapheme) => {
    expect(isEmojiGrapheme(grapheme)).toBe(true);
  });

  it.each([
    ["digit", "1"],
    ["hash", "#"],
    ["asterisk", "*"],
    ["letter", "a"],
    ["punctuation", "!"],
    ["text-style heart, no selector", "\u2764"],
    ["trademark", "™"],
    ["copyright", "©"],
    ["emoji forced to text style", "😀\uFE0E"],
    ["keycap without selector", "1\u20E3"],
    ["half a flag", "🇸"],
    ["a bare joiner", "\u200D"],
    ["a bare selector", "\uFE0F"],
  ])("rejects %s", (_name, grapheme) => {
    expect(isEmojiGrapheme(grapheme)).toBe(false);
  });
});

describe("getEmojiOnlyTier", () => {
  it("is null without a tree", () => {
    expect(getEmojiOnlyTier(undefined)).toBeNull();
  });

  it("puts a lone emoji in the single tier, however long its sequence", () => {
    expect(tierOf("😀")).toBe("single");
    expect(tierOf("👨‍👩‍👧‍👦")).toBe("single");
    expect(tierOf("🇸🇪")).toBe("single");
    expect(tierOf("1️⃣")).toBe("single");
    expect(tierOf("👍🏽")).toBe("single");
  });

  it("puts two to ten emoji in the multi tier", () => {
    expect(tierOf("😀😀")).toBe("multi");
    expect(tierOf("🇸🇪🇧🇷")).toBe("multi");
    expect(tierOf("😀".repeat(MAX_BIG_EMOJI))).toBe("multi");
  });

  it("leaves a wall of emoji at normal size", () => {
    expect(tierOf("😀".repeat(MAX_BIG_EMOJI + 1))).toBeNull();
    expect(tierOf("😀".repeat(500))).toBeNull();
  });

  it("ignores spaces and newlines between emoji", () => {
    expect(tierOf("😀 🎉")).toBe("multi");
    expect(tierOf("😀\n🎉")).toBe("multi");
    expect(tierOf("  😀\t\n\n 🎉  ")).toBe("multi");
    expect(tierOf(" 😀 ")).toBe("single");
  });

  it("bounds the line breaks, counting CRLF once", () => {
    const breaks = (n: number, nl = "\n") => `😀${nl.repeat(n)}😀`;
    expect(tierOf(breaks(MAX_BIG_EMOJI_LINE_BREAKS))).toBe("multi");
    expect(tierOf(breaks(MAX_BIG_EMOJI_LINE_BREAKS + 1))).toBeNull();
    expect(tierOf(breaks(MAX_BIG_EMOJI_LINE_BREAKS, "\r\n"))).toBe("multi");
  });

  it("is null for an empty or whitespace-only post", () => {
    expect(tierOf("")).toBeNull();
    expect(tierOf("  \n ")).toBeNull();
  });

  it("counts a custom emoji whose shortcode has a matching tag", () => {
    expect(tierOf(":blob:", [["emoji", "blob", BLOB]])).toBe("single");
    expect(tierOf(":blob::blob:", [["emoji", "blob", BLOB]])).toBe("multi");
    expect(tierOf(":blob: :blob:\n:blob:", [["emoji", "blob", BLOB]])).toBe(
      "multi",
    );
  });

  it("mixes custom and native emoji", () => {
    expect(tierOf("😀 :blob: 🇸🇪", [["emoji", "blob", BLOB]])).toBe("multi");
    expect(tierOf(":blob:👨‍👩‍👧‍👦", [["emoji", "blob", BLOB]])).toBe("multi");
  });

  it("counts custom and native emoji against the same limit", () => {
    const tags = [["emoji", "blob", BLOB]];
    expect(tierOf(":blob:".repeat(5) + "😀".repeat(5), tags)).toBe("multi");
    expect(tierOf(":blob:".repeat(5) + "😀".repeat(6), tags)).toBeNull();
    expect(tierOf(":blob:".repeat(MAX_BIG_EMOJI + 1), tags)).toBeNull();
  });

  it("treats a shortcode with no matching tag as text", () => {
    expect(tierOf(":blob:")).toBeNull();
    expect(tierOf(":blob:", [["emoji", "other", BLOB]])).toBeNull();
    expect(tierOf("😀 :nope:", [["emoji", "blob", BLOB]])).toBeNull();
  });

  it("does not count a custom emoji whose URL cannot load", () => {
    expect(tierOf(":blob:", [["emoji", "blob", "javascript:alert(1)"]])).toBe(
      null,
    );
    expect(tierOf(":blob:", [["emoji", "blob", "not a url"]])).toBeNull();
    expect(tierOf(":blob:", [["emoji", "blob", ""]])).toBeNull();
    expect(tierOf(":blob:", [["emoji", "blob"]])).toBeNull();
  });

  it.each([
    ["text after", "😀 nice"],
    ["text before", "gm 😀"],
    ["punctuation", "😀!"],
    ["only punctuation", "!!!"],
    ["a digit", "1"],
    ["digits and symbols", "1 # *"],
    ["emoji then digit", "😀1"],
    ["text-style symbol", "\u2764"],
    ["a link", "😀 https://example.com"],
    ["an image link", "https://example.com/a.png"],
    ["a hashtag", "😀 #nostr"],
    ["a markdown wrapper", "**😀**"],
    ["an inline code wrapper", "`😀`"],
    ["a code fence", "```\n😀\n```"],
    ["a quote marker", "> 😀"],
  ])("is null with %s", (_name, content) => {
    expect(tierOf(content)).toBeNull();
  });

  it("is null when the post mentions or quotes something", () => {
    const npub =
      "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
    expect(tierOf(`😀 nostr:${npub}`)).toBeNull();
  });
});

/** What `RichText` learns about a post's body. */
function bodyOf(content: string, tags: string[][] = []) {
  return getEmojiOnlyBody(
    getParsedContent(
      note(content, tags),
      undefined,
      textNoteTransformers,
      null,
    ),
  );
}

describe("getEmojiOnlyBody — emoji art", () => {
  const tags = [
    ["emoji", "a", "https://emoji.example/a.webp"],
    ["emoji", "b", "https://emoji.example/b.webp"],
    ["emoji", "c", "https://emoji.example/c.webp"],
  ];

  it("calls custom emoji on two lines art, and still sizes it", () => {
    // The shape of the post that prompted this: a head over a two-tile body.
    expect(bodyOf(":a:\n:b::c:", tags)).toEqual({
      tier: "multi",
      art: true,
      hasCustom: true,
    });
  });

  it("keeps a grid past the big-emoji limit as art, at normal size", () => {
    const grid = Array.from({ length: 12 }, () => ":a::b:".repeat(10)).join(
      "\n",
    );
    expect(bodyOf(grid, tags)).toEqual({
      tier: null,
      art: true,
      hasCustom: true,
    });
  });

  it("allows blank lines and spaces inside the drawing", () => {
    expect(bodyOf(":a::b:\n\n:c: :a:\r\n:b:", tags)?.art).toBe(true);
  });

  it("covers native emoji, alone or mixed with custom ones", () => {
    expect(bodyOf("🟥🟥\n🟥🟥")).toEqual({
      tier: "multi",
      art: true,
      hasCustom: false,
    });
    expect(bodyOf("🟥:a:\n:b:🟥", tags)).toMatchObject({
      art: true,
      hasCustom: true,
    });
  });

  it("is not art on a single line, however long", () => {
    expect(bodyOf(":a::b::c:", tags)?.art).toBe(false);
    expect(bodyOf("😀".repeat(40))).toEqual({
      tier: null,
      art: false,
      hasCustom: false,
    });
  });

  it("does not count lines that hold no emoji as rows", () => {
    const parsed = { children: [{ type: "text", value: "\n\n😀 \n \n" }] };
    expect(getEmojiOnlyBody(parsed as never)?.art).toBe(false);
  });

  it("is null as soon as a line holds text, a link or an unknown code", () => {
    expect(bodyOf(":a:\n:b::c:\nkubipaca!", tags)).toBeNull();
    expect(bodyOf("look\n:a:\n:b:", tags)).toBeNull();
    expect(bodyOf(":a:\nhttps://example.com", tags)).toBeNull();
    expect(bodyOf(":a:\n:nope:", tags)).toBeNull();
    expect(bodyOf("🟥\n#art")).toBeNull();
  });

  it("is null when a custom emoji's URL cannot load", () => {
    expect(
      bodyOf(":a:\n:x:", [...tags, ["emoji", "x", "javascript:alert(1)"]]),
    ).toBeNull();
  });
});
