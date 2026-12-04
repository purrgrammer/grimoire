// @vitest-environment jsdom
/**
 * How a body's link becomes a media row when its URL has no extension.
 *
 * The event's `imeta` already decided this before; what was missing is the URL
 * with no `imeta` at all — a bare Blossom link pasted into a note — which the
 * server has to be asked about. And the surfaces that must NOT ask: a compact
 * preview renders with `showMedia: false` and has to stay one line of text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { EventStoreProvider } from "applesauce-react/providers";
import { EventStore } from "applesauce-core";
import { RichText } from "../RichText";
import { resetMediaTypeProbeCache } from "@/lib/media-type";
import { settingsManager } from "@/services/settings";
import type { NostrEvent } from "@/types/nostr";

vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" }, state: {} }),
  useAddWindow: () => vi.fn(),
}));

const SHA = "c".repeat(64);
const BARE = `https://blossom.example/${SHA}`;

const fetchMock = vi.fn<typeof fetch>();

function headResponse(contentType: string): Response {
  return new Response(null, {
    status: 200,
    headers: { "content-type": contentType },
  });
}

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

function mount(event: NostrEvent, options = {}) {
  return render(
    <EventStoreProvider eventStore={new EventStore()}>
      <RichText event={event} options={options} />
    </EventStoreProvider>,
  );
}

const audioRow = (container: HTMLElement) =>
  container.querySelector("svg.lucide-mic");

beforeEach(() => {
  resetMediaTypeProbeCache();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  settingsManager.reset();
});

describe("a link with no extension", () => {
  it("becomes an audio row once the server says audio", async () => {
    fetchMock.mockResolvedValue(headResponse("audio/wav"));
    const { container } = mount(note(`listen ${BARE}`));

    await waitFor(() => expect(audioRow(container)).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(BARE);
  });

  it("is an audio row at once when the imeta says so, with no request", () => {
    const { container } = mount(
      note(`listen ${BARE}`, [["imeta", `url ${BARE}`, "m audio/wav"]]),
    );

    expect(audioRow(container)).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stays a plain link when the server will not say", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { container } = mount(note(`see ${BARE}`));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // Let the rejection settle, then make sure nothing changed.
    await new Promise((r) => setTimeout(r, 0));
    expect(audioRow(container)).toBeNull();
    expect(container.querySelector("a")?.getAttribute("href")).toBe(BARE);
  });

  it("is never probed in a compact preview (showMedia off): one line, no request", async () => {
    fetchMock.mockResolvedValue(headResponse("audio/wav"));
    const { container } = mount(note(`listen ${BARE}`), { showMedia: false });

    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector("a")?.getAttribute("href")).toBe(BARE);
    expect(container.querySelector("audio")).toBeNull();
  });

  it("is never probed when the reader turned media loading off", async () => {
    settingsManager.updateSetting("appearance", "loadMedia", false);
    fetchMock.mockResolvedValue(headResponse("audio/wav"));
    const { container } = mount(note(`listen ${BARE}`));

    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelector("a")?.getAttribute("href")).toBe(BARE);
  });
});
