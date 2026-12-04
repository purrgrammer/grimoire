/**
 * Media type detection beyond the file extension.
 *
 * A Blossom URL is `https://host/<sha256>` — no extension — and so is most
 * audio hosted anywhere content-addressed. Extension-only detection called
 * those "Unable to preview this media type" in the dialog, and a plain link in
 * the feed. The type has to come from somewhere else: the event's own `imeta`
 * (NIP-92) or NIP-94 tags, or failing that, the server's `Content-Type`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  findMediaHint,
  mediaTypeFromHints,
  probeMediaType,
  resetMediaTypeProbeCache,
} from "./media-type";
import type { NostrEvent } from "@/types/nostr";

const SHA = "a".repeat(64);
const BARE = `https://blossom.example/${SHA}`;

function headResponse(contentType: string | null, status = 200): Response {
  const headers = new Headers();
  if (contentType) headers.set("content-type", contentType);
  return new Response(null, { status, headers });
}

function event(tags: string[][], kind = 1): NostrEvent {
  return {
    id: "0".repeat(64),
    pubkey: "1".repeat(64),
    created_at: 1,
    kind,
    sig: "2".repeat(128),
    content: BARE,
    tags,
  };
}

describe("mediaTypeFromHints", () => {
  it("believes an imeta `m audio/mpeg` for an extension-less URL", () => {
    expect(mediaTypeFromHints(BARE, { m: "audio/mpeg" })).toBe("audio");
  });

  it("believes a NIP-94 kind 1063 `m` tag for the file's URL", () => {
    const hint = findMediaHint(
      event(
        [
          ["url", BARE],
          ["m", "audio/ogg"],
        ],
        1063,
      ),
      BARE,
    );
    expect(hint?.m).toBe("audio/ogg");
    expect(mediaTypeFromHints(BARE, hint)).toBe("audio");
  });

  it("finds the imeta for a URL on an ordinary note", () => {
    const hint = findMediaHint(
      event([["imeta", `url ${BARE}`, "m video/mp4"]]),
      BARE,
    );
    expect(mediaTypeFromHints(BARE, hint)).toBe("video");
  });

  it("still reads .jpg and .mp4 from the extension, with no hint", () => {
    expect(mediaTypeFromHints("https://x.example/a.jpg")).toBe("image");
    expect(mediaTypeFromHints("https://x.example/a.mp4")).toBe("video");
    expect(mediaTypeFromHints("https://x.example/a.mp3")).toBe("audio");
  });

  it("is undefined for an extension-less URL with no hint", () => {
    expect(mediaTypeFromHints(BARE)).toBeUndefined();
    expect(mediaTypeFromHints(BARE, { m: "application/pdf" })).toBeUndefined();
  });
});

describe("probeMediaType", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    resetMediaTypeProbeCache();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("reads audio from a HEAD Content-Type, without credentials", async () => {
    fetchMock.mockResolvedValue(headResponse("audio/ogg; codecs=opus"));

    await expect(probeMediaType(BARE)).resolves.toBe("audio");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(BARE);
    expect(init).toMatchObject({
      method: "HEAD",
      mode: "cors",
      credentials: "omit",
      redirect: "follow",
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reads image and video the same way", async () => {
    fetchMock.mockResolvedValueOnce(headResponse("image/png"));
    await expect(probeMediaType(`${BARE}1`)).resolves.toBe("image");
    fetchMock.mockResolvedValueOnce(headResponse("video/webm"));
    await expect(probeMediaType(`${BARE}2`)).resolves.toBe("video");
  });

  it("is undefined, and does not throw, when CORS or the network refuses", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(probeMediaType(BARE)).resolves.toBeUndefined();
  });

  it("is undefined for a non-2xx answer or a non-media type", async () => {
    fetchMock.mockResolvedValueOnce(headResponse("audio/ogg", 404));
    await expect(probeMediaType(`${BARE}1`)).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(headResponse("text/html"));
    await expect(probeMediaType(`${BARE}2`)).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(headResponse(null));
    await expect(probeMediaType(`${BARE}3`)).resolves.toBeUndefined();
  });

  it("asks once per URL — a second call, and a concurrent one, reuse the answer", async () => {
    fetchMock.mockResolvedValue(headResponse("audio/wav"));

    const [a, b] = await Promise.all([
      probeMediaType(BARE),
      probeMediaType(BARE),
    ]);
    const c = await probeMediaType(BARE);

    expect([a, b, c]).toEqual(["audio", "audio", "audio"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("remembers a failure too, so a refusing host is not asked again", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    await probeMediaType(BARE);
    await probeMediaType(BARE);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never fetches anything but http(s)", async () => {
    await expect(
      probeMediaType("blob:https://x/1234"),
    ).resolves.toBeUndefined();
    await expect(
      probeMediaType("data:audio/wav;base64,UklGRg=="),
    ).resolves.toBeUndefined();
    await expect(
      probeMediaType("ftp://x.example/track"),
    ).resolves.toBeUndefined();
    await expect(probeMediaType("not a url")).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives up on a host that never answers", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );

    const pending = probeMediaType(BARE);
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(pending).resolves.toBeUndefined();
  });
});
