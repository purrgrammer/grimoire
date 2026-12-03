// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import type { NostrEvent } from "@/types/nostr";
// Static rather than per-test: see OnchainZapAmount.test.tsx.
import { MusicTrackDetailRenderer, TrackCoverArt } from "./MusicTrackRenderer";

/**
 * Two rules:
 *
 * 1. Album art in the feed is a request to a host the track's author chose, so
 *    it is made only while the "load media" setting is on. With it off the
 *    card must render no artwork at all — not a placeholder that loads later.
 * 2. Lyrics live in `.content` and reach the detail view with their line
 *    breaks intact.
 */

const settings = vi.hoisted(() => ({ loadMedia: true as boolean | undefined }));

vi.mock("@/hooks/useSettings", () => ({
  useSettings: () => ({
    settings:
      settings.loadMedia === undefined
        ? undefined
        : { appearance: { loadMedia: settings.loadMedia } },
  }),
}));

// The gate is under test, not the embed: a stub that issues the same `<img>`
// request keeps the event store and zoom dialog out of jsdom.
vi.mock("../MediaEmbed", () => ({
  MediaEmbed: ({
    url,
    type,
    alt,
  }: {
    url: string;
    type: string;
    alt?: string;
  }) =>
    type === "image" ? (
      <img src={url} alt={alt} />
    ) : (
      <audio data-testid="audio" src={url} />
    ),
}));
vi.mock("../UserName", () => ({ UserName: () => <span>author</span> }));
vi.mock("./BaseEventRenderer", () => ({
  BaseEventContainer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ClickableEventTitle: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

const ART = "https://blossom.example/" + "cd".repeat(32) + ".jpg";
const LYRICS = "[Verse 1]\nOne spark.\nOne voice.\n\nCredits:\nProducer: X";

function track(tags: string[][], content = ""): NostrEvent {
  return {
    id: "1".repeat(64),
    pubkey: "a".repeat(64),
    created_at: 1_700_000_000,
    kind: 36787,
    tags: [["d", "t"], ["title", "Chain Reaction"], ...tags],
    content,
    sig: "0".repeat(128),
  };
}

afterEach(() => {
  cleanup();
  settings.loadMedia = true;
});

describe("TrackCoverArt", () => {
  it("shows the album art when load media is on", () => {
    const { container } = render(
      <TrackCoverArt event={track([["image", ART]])} />,
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe(ART);
    expect(img?.getAttribute("alt")).toBe("Chain Reaction");
  });

  it("defaults to on while settings are still loading", () => {
    settings.loadMedia = undefined;
    const { container } = render(
      <TrackCoverArt event={track([["image", ART]])} />,
    );
    expect(container.querySelector("img")).not.toBeNull();
  });

  it("renders nothing at all when load media is off", () => {
    settings.loadMedia = false;
    const { container } = render(
      <TrackCoverArt event={track([["image", ART]])} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when the track has no usable image", () => {
    for (const tags of [[], [["image", "javascript:alert(1)"]]]) {
      const { container } = render(<TrackCoverArt event={track(tags)} />);
      expect(container.innerHTML).toBe("");
      cleanup();
    }
  });
});

describe("MusicTrackDetailRenderer lyrics", () => {
  it("renders content as lyrics with line breaks preserved", () => {
    const { container, getByText } = render(
      <MusicTrackDetailRenderer event={track([], LYRICS)} />,
    );
    expect(getByText("Lyrics")).toBeTruthy();
    const pre = container.querySelector("pre");
    expect(pre?.textContent).toBe(LYRICS);
    expect(pre?.className).toContain("whitespace-pre-wrap");
  });

  it("shows no lyrics section for empty content", () => {
    const { container, queryByText } = render(
      <MusicTrackDetailRenderer event={track([], "  \n ")} />,
    );
    expect(queryByText("Lyrics")).toBeNull();
    expect(container.querySelector("pre")).toBeNull();
  });
});
