import { describe, expect, it } from "vitest";
import type { NostrEvent } from "@/types/nostr";
import { getTrackImage, getTrackLyrics } from "./music-helpers";

function track(tags: string[][], content = ""): NostrEvent {
  return {
    id: Math.random().toString(16).slice(2).padEnd(64, "0"),
    pubkey: "a".repeat(64),
    created_at: 1_700_000_000,
    kind: 36787,
    tags: [["d", "t"], ["title", "Song"], ...tags],
    content,
    sig: "0".repeat(128),
  };
}

describe("getTrackLyrics", () => {
  // The shape 141 of 214 sampled kind-36787 events use: lyrics in `.content`,
  // line breaks significant, no `lyrics` tag anywhere.
  it("returns the content verbatim, line breaks included", () => {
    const lyrics = "[Verse 1]\nOne spark.\nOne voice.\n\nCredits:\nProducer: X";
    expect(getTrackLyrics(track([], lyrics))).toBe(lyrics);
  });

  it("treats empty and whitespace-only content as no lyrics", () => {
    expect(getTrackLyrics(track([], ""))).toBeUndefined();
    expect(getTrackLyrics(track([], " \n\t "))).toBeUndefined();
  });
});

describe("getTrackImage", () => {
  it("returns an http(s) image tag", () => {
    const url = "https://blossom.example/" + "ab".repeat(32) + ".jpg";
    expect(getTrackImage(track([["image", url]]))).toBe(url);
    expect(getTrackImage(track([["image", ` ${url} `]]))).toBe(url);
  });

  it("is undefined when the tag is missing or empty", () => {
    expect(getTrackImage(track([]))).toBeUndefined();
    expect(getTrackImage(track([["image", ""]]))).toBeUndefined();
  });

  it("drops anything that is not an http(s) URL", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:image/svg+xml;base64,AAAA",
      "file:///etc/passwd",
      "blob:https://example.com/x",
      "not a url",
      "/relative.png",
    ]) {
      expect(getTrackImage(track([["image", bad]]))).toBeUndefined();
    }
  });
});
