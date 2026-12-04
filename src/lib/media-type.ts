/**
 * What kind of media a URL points at — beyond its extension.
 *
 * `isImageURL` and friends read the extension, and a content-addressed URL has
 * none: `https://blossom.example/<sha256>` is what every Blossom upload, and
 * every encrypted attachment, looks like. Those rendered as plain links in the
 * feed and as "Unable to preview this media type" in the dialog — an audio
 * file nobody could play.
 *
 * Three sources, in order of how much they know:
 *
 * 1. **The event.** An `imeta` tag (NIP-92) carries `m`, the sender's own
 *    statement of the MIME type; a kind 1063 (NIP-94) carries it as a top-level
 *    `m` tag. Synchronous, free, and for an ENCRYPTED attachment the only
 *    statement there is — the URL serves ciphertext, so a server would say
 *    `application/octet-stream` whatever is inside.
 * 2. **The extension**, when there is one.
 * 3. **The server**, asked with a `HEAD`. A Blossom server answers one for every
 *    blob (BUD-01), and so does any ordinary host that lets the browser read
 *    the answer. This is the only source that costs a request, so it is
 *    cached for the session, failures included, and is never attempted for a
 *    URL that is not `http(s)`.
 */
import {
  isAudioURL,
  isImageURL,
  isVideoURL,
} from "applesauce-core/helpers/url";
import {
  findImetaForUrl,
  parseFileMetadata,
  type ImetaEntry,
} from "@/lib/imeta";
import type { NostrEvent } from "@/types/nostr";

export type MediaType = "image" | "video" | "audio";

/** A statement about a URL's bytes: `m` is the MIME type, when it is known. */
export type MediaHint = Pick<ImetaEntry, "m">;

/** NIP-94 file metadata. */
const FILE_METADATA_KIND = 1063;

/** How long a server has to answer a `HEAD` before it is written off. */
const PROBE_TIMEOUT_MS = 8_000;

/** The media type a MIME type names, if it names one. */
export function mediaTypeFromMime(
  mime: string | undefined,
): MediaType | undefined {
  if (!mime) return undefined;
  const type = mime.trim().toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  return undefined;
}

/** The media type a URL's extension names, if it has one that does. */
export function mediaTypeFromUrl(url: string): MediaType | undefined {
  if (isImageURL(url)) return "image";
  if (isVideoURL(url)) return "video";
  if (isAudioURL(url)) return "audio";
  return undefined;
}

/**
 * What the event says about a URL it carries: its `imeta` entry, or for a
 * kind 1063 the file's own metadata when the URL is the file's.
 */
export function findMediaHint(
  event: NostrEvent | null | undefined,
  url: string,
): ImetaEntry | undefined {
  if (!event) return undefined;
  const imeta = findImetaForUrl(event, url);
  if (imeta) return imeta;
  if (event.kind === FILE_METADATA_KIND) {
    const metadata = parseFileMetadata(event);
    if (metadata.url === url) return metadata;
  }
  return undefined;
}

/**
 * The media type, from what is known synchronously: the hint's MIME type
 * first — the sender's statement, trusted for dispatch only — then the URL's
 * extension. `undefined` means neither said, and only a probe can tell.
 */
export function mediaTypeFromHints(
  url: string,
  hint?: MediaHint,
): MediaType | undefined {
  return mediaTypeFromMime(hint?.m) ?? mediaTypeFromUrl(url);
}

/**
 * Whether a URL is worth a `HEAD`: an `http(s)` URL whose last path segment has
 * no extension. One with an extension already said what it is (or that it is
 * not media — `.html`, `.pdf`), and a bare origin is a website, not a file.
 */
export function isProbeCandidate(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const last = parsed.pathname.split("/").pop() ?? "";
  return last.length > 0 && !last.includes(".");
}

/**
 * Probes in flight or settled, by URL. Settled failures are kept too — a host
 * that refused CORS once will refuse it on every re-render, and a feed
 * re-renders a lot.
 */
const probes = new Map<string, Promise<MediaType | undefined>>();

/** Forget every answer. For tests. */
export function resetMediaTypeProbeCache(): void {
  probes.clear();
}

/**
 * Ask the server what a URL is, with a `HEAD`.
 *
 * Never throws and never rejects: a network error, a CORS refusal, a non-2xx
 * answer, a missing or non-media `Content-Type`, a timeout, or a URL that is
 * not `http(s)` all resolve to `undefined`, which means "the fallback". No
 * credentials go with it — a cookie would let a host learn which of its files
 * a logged-in user is looking at, and a public blob needs none.
 */
export function probeMediaType(url: string): Promise<MediaType | undefined> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return Promise.resolve(undefined);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return Promise.resolve(undefined);
  }

  const cached = probes.get(url);
  if (cached) return cached;

  const probe = head(url);
  probes.set(url, probe);
  return probe;
}

async function head(url: string): Promise<MediaType | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "HEAD",
      mode: "cors",
      credentials: "omit",
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response.ok) return undefined;
    return mediaTypeFromMime(response.headers.get("content-type") ?? undefined);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
