// @vitest-environment jsdom
/**
 * What the media dialog renders for a URL whose extension says nothing.
 *
 * The dialog is reached from an audio row the feed already identified as audio
 * — from the event's `imeta` — and then decided for itself, by extension alone,
 * that it could not preview it. The hint has to reach the dialog, and with no
 * hint the server's `Content-Type` is the last word before the fallback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MediaDialog } from "./MediaDialog";
import { resetMediaTypeProbeCache } from "@/lib/media-type";

const SHA = "b".repeat(64);
const BARE = `https://blossom.example/${SHA}`;

const fetchMock = vi.fn<typeof fetch>();

function headResponse(contentType: string | null, status = 200): Response {
  const headers = new Headers();
  if (contentType) headers.set("content-type", contentType);
  return new Response(null, { status, headers });
}

beforeEach(() => {
  resetMediaTypeProbeCache();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const audioIn = (container: ParentNode) => container.querySelector("audio");

describe("MediaDialog with an extension-less URL", () => {
  it("renders <audio> when the event's imeta said it is audio, without probing", async () => {
    render(
      <MediaDialog
        open
        onOpenChange={() => {}}
        urls={[BARE]}
        types={{ [BARE]: "audio" }}
      />,
    );

    const audio = await waitFor(() => {
      const el = audioIn(document.body);
      expect(el).not.toBeNull();
      return el!;
    });
    expect(audio.getAttribute("src")).toBe(BARE);
    expect(screen.queryByText(/Unable to preview/)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("renders <img> and <video> from a hint the same way", async () => {
    const { rerender } = render(
      <MediaDialog
        open
        onOpenChange={() => {}}
        urls={[BARE]}
        types={{ [BARE]: "image" }}
      />,
    );
    await waitFor(() =>
      expect(document.body.querySelector("img")?.getAttribute("src")).toBe(
        BARE,
      ),
    );

    const other = `${BARE}2`;
    rerender(
      <MediaDialog
        open
        onOpenChange={() => {}}
        urls={[other]}
        types={{ [other]: "video" }}
      />,
    );
    await waitFor(() =>
      expect(document.body.querySelector("video")?.getAttribute("src")).toBe(
        other,
      ),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks the server when there is no hint, and plays what it says", async () => {
    fetchMock.mockResolvedValue(headResponse("audio/wav"));

    render(<MediaDialog open onOpenChange={() => {}} urls={[BARE]} />);

    await waitFor(() => expect(audioIn(document.body)).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "HEAD",
      credentials: "omit",
    });
  });

  it("falls back to a link when the server will not say", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    render(<MediaDialog open onOpenChange={() => {}} urls={[BARE]} />);

    await screen.findByText(/Unable to preview/);
    const link = screen.getByRole("link", { name: /Open in new tab/ });
    expect(link.getAttribute("href")).toBe(BARE);
    expect(audioIn(document.body)).toBeNull();
  });

  it("still renders a .jpg as an image without touching the network", async () => {
    const jpg = "https://pics.example/photo.jpg";
    render(<MediaDialog open onOpenChange={() => {}} urls={[jpg]} />);

    await waitFor(() =>
      expect(document.body.querySelector("img")?.getAttribute("src")).toBe(jpg),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
