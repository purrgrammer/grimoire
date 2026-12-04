import { useEffect, useState } from "react";
import {
  isProbeCandidate,
  mediaTypeFromUrl,
  probeMediaType,
  type MediaType,
} from "@/lib/media-type";

export interface ResolvedMediaType {
  /** What the URL is, or `undefined` when nothing could say. */
  type: MediaType | undefined;
  /**
   * Whether `type` is final. `false` only while a probe is in flight — a
   * renderer shows a placeholder then, not the "cannot preview" fallback that
   * would flash for the moment before the server answers.
   */
  settled: boolean;
}

/**
 * The media type of a URL, for a renderer: what the caller already knows
 * (`declared`, from the event's `imeta` or NIP-94 tags), else the extension,
 * else — when `probe` is on and the URL has no extension to go by — a `HEAD`
 * to the server, answered on a later render.
 *
 * `probe` is the caller's statement that the media is meant to load at all.
 * A compact preview, a reader with media loading off, or a `showMedia: false`
 * body must not make a request on the user's behalf just to pick an icon.
 */
export function useMediaType(
  url: string,
  declared?: MediaType,
  { probe = true }: { probe?: boolean } = {},
): ResolvedMediaType {
  const known = declared ?? mediaTypeFromUrl(url);
  const shouldProbe = known === undefined && probe && isProbeCandidate(url);

  const [probed, setProbed] = useState<{
    url: string;
    type: MediaType | undefined;
  } | null>(null);

  useEffect(() => {
    if (!shouldProbe) return;
    let cancelled = false;
    void probeMediaType(url).then((type) => {
      if (!cancelled) setProbed({ url, type });
    });
    return () => {
      cancelled = true;
    };
  }, [url, shouldProbe]);

  if (known !== undefined) return { type: known, settled: true };
  if (!shouldProbe) return { type: undefined, settled: true };
  if (probed?.url === url) return { type: probed.type, settled: true };
  return { type: undefined, settled: false };
}
