import { useCallback, useEffect, useRef, useState } from "react";
import { resolveBlobFallback } from "@/services/blossom-fallback";

export type BlobRecovery =
  /** `src` now points at another server; let the element load again. */
  | "recovered"
  /** No other server has it (or the URL is not a blob): show the error. */
  | "failed"
  /** The URL changed or the component went away while looking: do nothing. */
  | "stale";

/**
 * Blossom fallback for one media element (BUD-03).
 *
 * `recover()` is called from the element's `onError`, and from nowhere else —
 * that is what keeps this honest about the load-media setting: nothing is
 * probed unless the browser was already told to fetch the media and failed.
 * Each URL gets one recovery; if the fallback fails to load too, that is final.
 */
export function useBlobFallback(url: string, author?: string) {
  const [found, setFound] = useState<{ from: string; url: string } | null>(
    null,
  );
  const attempted = useRef<string | null>(null);
  const latest = useRef<string | null>(url);

  useEffect(() => {
    latest.current = url;
    return () => {
      latest.current = null;
    };
  }, [url]);

  const recover = useCallback(async (): Promise<BlobRecovery> => {
    if (attempted.current === url) return "failed";
    attempted.current = url;

    const next = await resolveBlobFallback(url, author);
    if (latest.current !== url) return "stale";
    if (!next) return "failed";

    setFound({ from: url, url: next });
    return "recovered";
  }, [url, author]);

  /** Start over from the original URL (the Retry button). */
  const reset = useCallback(() => {
    attempted.current = null;
    setFound(null);
  }, []);

  return { src: found?.from === url ? found.url : url, recover, reset };
}
