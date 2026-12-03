import { getObject } from "@fiatjaf/git-natural-api";
import { useAsyncResult } from "./useAsyncResult";

interface UseGitBlobOptions {
  /** Git server URL */
  serverUrl: string | null;
  /** Blob hash to fetch */
  hash: string | null;
  /** Whether to fetch immediately */
  enabled?: boolean;
}

interface UseGitBlobResult {
  /** The blob content as Uint8Array */
  content: Uint8Array | null;
  /** Content decoded as text (if decodable) */
  text: string | null;
  /** Loading state */
  loading: boolean;
  /** Error if fetch failed */
  error: Error | null;
  /** Whether the content appears to be binary */
  isBinary: boolean;
  /** Refetch the blob */
  refetch: () => void;
}

/**
 * Check if content appears to be binary (contains null bytes or non-text characters)
 */
function detectBinary(data: Uint8Array): boolean {
  // Check first 8KB for binary indicators
  const checkLength = Math.min(data.length, 8192);
  for (let i = 0; i < checkLength; i++) {
    const byte = data[i];
    // Null byte is a strong indicator of binary
    if (byte === 0) return true;
    // Non-printable characters (except common whitespace) suggest binary
    if (byte < 9 || (byte > 13 && byte < 32)) return true;
  }
  return false;
}

/**
 * Hook to fetch a git blob (file content) by its hash
 *
 * @example
 * const { content, text, loading } = useGitBlob({
 *   serverUrl: 'https://github.com/user/repo.git',
 *   hash: 'abc123...'
 * })
 */
export function useGitBlob({
  serverUrl,
  hash,
  enabled = true,
}: UseGitBlobOptions): UseGitBlobResult {
  // Keyed on the server and hash, so picking another file while one is still
  // loading can never show the earlier file's content for the new one.
  const key = enabled && serverUrl && hash ? `${serverUrl}\n${hash}` : null;
  const { value, loading, error, refetch } = useAsyncResult(key, () =>
    fetchBlob(serverUrl!, hash!),
  );

  return {
    content: value?.content ?? null,
    text: value?.text ?? null,
    loading,
    error,
    isBinary: value?.isBinary ?? false,
    refetch,
  };
}

async function fetchBlob(
  serverUrl: string,
  hash: string,
): Promise<{ content: Uint8Array; text: string | null; isBinary: boolean }> {
  try {
    const object = await getObject(serverUrl, hash);

    if (!object || !object.data) {
      throw new Error("Empty or invalid blob");
    }

    const data = object.data;

    // Check if binary
    if (detectBinary(data)) {
      return { content: data, text: null, isBinary: true };
    }

    // Try to decode as text if not binary
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      return { content: data, text: decoder.decode(data), isBinary: false };
    } catch {
      // Decoding failed, treat as binary
      return { content: data, text: null, isBinary: true };
    }
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    console.warn(`[useGitBlob] Failed to fetch blob ${hash}:`, err.message);
    throw err;
  }
}
