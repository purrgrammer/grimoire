import { describe, it, expect, vi } from "vitest";
import { EMPTY } from "rxjs";

/**
 * The Unicode emoji table is ~435 kB of JSON and used to be a static import
 * of this service, which `AppShell` creates at startup — so every page load
 * shipped it in the eager graph. It is now loaded on demand. These pin what
 * that must not change: a search never comes back without the standard
 * emojis, and clearing custom emojis keeps them.
 */

vi.mock("./loaders", () => ({ addressLoader: () => EMPTY }));
vi.mock("./relay-selection", () => ({ fetchRelayList: async () => {} }));
vi.mock("./emoji-set-cache", () => ({
  emojiSetCache: {
    setUserEmojiList: vi.fn(),
    setEmojiSet: vi.fn(),
    getUserEmojiList: vi.fn(async () => undefined),
    getEmojiSetsForAddresses: vi.fn(async () => []),
  },
}));
vi.mock("./emoji-usage", () => ({ getRecentEmojiKeys: () => [] }));

const { EmojiSearchService, default: emojiSearchService } =
  await import("./emoji-search");

const table = {
  UNICODE_EMOJIS: [
    { shortcode: "grinning_face", emoji: "😀" },
    { shortcode: "dog_face", emoji: "🐶" },
  ],
  EMOJI_KEYWORDS: {
    "😀": ["grinning_face", "face", "smile", "happy"],
    "🐶": ["dog_face", "animal", "pet"],
  },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("EmojiSearchService with an on-demand Unicode table", () => {
  it("holds a search until the table has arrived, then answers from it", async () => {
    const load = deferred<typeof table>();
    const service = new EmojiSearchService({ unicode: () => load.promise });

    let settled = false;
    const pending = service.search("grin").then((r) => {
      settled = true;
      return r;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(service.size).toBe(0);

    load.resolve(table);
    const results = await pending;
    expect(results.map((r) => r.shortcode)).toEqual(["grinning_face"]);
    expect(results[0]).toMatchObject({ source: "unicode", url: "😀" });
  });

  it("indexes emojilib keywords, not just shortcodes", async () => {
    const service = new EmojiSearchService({ unicode: async () => table });
    const byKeyword = await service.search("animal");
    expect(byKeyword.map((r) => r.shortcode)).toEqual(["dog_face"]);
  });

  it("keeps the Unicode emojis when custom ones are cleared", async () => {
    const service = new EmojiSearchService({ unicode: async () => table });
    await service.ready;
    await service.addEmoji("party", "https://example.com/party.png", "user");
    expect(service.getByShortcode("party")).toBeDefined();

    service.clearCustom();

    expect(service.getByShortcode("party")).toBeUndefined();
    expect(service.getByShortcode("grinning_face")).toBeDefined();
    expect((await service.search("happy")).map((r) => r.shortcode)).toEqual([
      "grinning_face",
    ]);
  });

  it("still lands the table if custom emojis are cleared before it arrives", async () => {
    const load = deferred<typeof table>();
    const service = new EmojiSearchService({ unicode: () => load.promise });
    service.clearCustom();
    load.resolve(table);
    await service.ready;
    expect(service.getByShortcode("dog_face")).toBeDefined();
    expect(service.size).toBe(2);
  });

  it("is usable with no table at all", async () => {
    const service = new EmojiSearchService();
    await service.ready;
    await service.addEmoji("party", "https://example.com/party.png", "user");
    expect((await service.search("par")).map((r) => r.shortcode)).toEqual([
      "party",
    ]);
  });

  it("the singleton loads the real table through its own chunk", async () => {
    await emojiSearchService.ready;
    expect(emojiSearchService.getByShortcode("grinning_face")).toMatchObject({
      source: "unicode",
      url: "😀",
    });
    expect(emojiSearchService.size).toBeGreaterThan(1000);
  });
});
