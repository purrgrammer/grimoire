/**
 * LNURL utilities for Lightning address resolution and zap support (NIP-57)
 */

export interface LnUrlPayResponse {
  callback: string;
  maxSendable: number;
  minSendable: number;
  metadata: string;
  tag: "payRequest";
  allowsNostr?: boolean;
  nostrPubkey?: string;
  commentAllowed?: number;
}

export interface LnUrlCallbackResponse {
  pr: string; // BOLT11 invoice
  successAction?: {
    tag: string;
    message?: string;
  };
  routes?: any[];
}

/**
 * Resolve a Lightning address (lud16) to LNURL-pay endpoint data
 * Converts user@domain.com to https://domain.com/.well-known/lnurlp/user
 */
export async function resolveLightningAddress(
  address: string,
): Promise<LnUrlPayResponse> {
  const parts = address.split("@");
  if (parts.length !== 2) {
    throw new Error(
      "Invalid Lightning address format. Expected: user@domain.com",
    );
  }

  const [username, domain] = parts;
  const url = `https://${domain}/.well-known/lnurlp/${username}`;

  try {
    // Add timeout to prevent hanging
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout

    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(
        `Failed to fetch LNURL data: ${response.status} ${response.statusText}`,
      );
    }

    const data = (await response.json()) as LnUrlPayResponse;

    // Validate required fields
    if (data.tag !== "payRequest") {
      throw new Error(
        `Invalid LNURL response: expected tag "payRequest", got "${data.tag}"`,
      );
    }

    if (!data.callback) {
      throw new Error("LNURL response missing callback URL");
    }

    return data;
  } catch (error) {
    if (error instanceof Error) {
      if (error.name === "AbortError") {
        throw new Error(
          "Lightning address request timed out. Please try again.",
          { cause: error },
        );
      }
      throw error;
    }
    throw new Error(`Failed to resolve Lightning address: ${error}`, {
      cause: error,
    });
  }
}

/**
 * Decode LNURL (bech32-encoded URL) to plain HTTPS URL
 */
export function decodeLnurl(_lnurl: string): string {
  // For simplicity, we'll require Lightning addresses (lud16) instead of lud06
  // Most modern wallets use lud16 anyway
  throw new Error(
    "LNURL (lud06) not supported. Please use a Lightning address (lud16) instead.",
  );
}

/**
 * Fetch invoice from LNURL callback with zap request
 * @param callbackUrl - The callback URL from LNURL-pay response
 * @param amountMillisats - Amount in millisatoshis
 * @param zapRequestEvent - Signed kind 9734 zap request event (URL-encoded
 *   JSON). OMIT it for a payment that must leave no Nostr trace: the `nostr`
 *   parameter's presence is exactly what makes a provider mint and publish a
 *   public kind-9735 receipt, so a private zap (CORD.md §2) cannot send one.
 * @param comment - Optional comment (if allowed by LNURL service)
 */
export async function fetchInvoiceFromCallback(
  callbackUrl: string,
  amountMillisats: number,
  zapRequestEvent?: string,
  comment?: string,
): Promise<LnUrlCallbackResponse> {
  // Build query parameters
  const url = new URL(callbackUrl);
  url.searchParams.set("amount", amountMillisats.toString());
  if (zapRequestEvent) url.searchParams.set("nostr", zapRequestEvent);
  if (comment) {
    url.searchParams.set("comment", comment);
  }

  try {
    // Add timeout to prevent hanging
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout

    const response = await fetch(url.toString(), { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Failed to fetch invoice (${response.status}): ${errorText || response.statusText}`,
      );
    }

    const data = (await response.json()) as LnUrlCallbackResponse;

    if (!data.pr) {
      throw new Error("LNURL callback response missing invoice (pr field)");
    }

    return data;
  } catch (error) {
    if (error instanceof Error) {
      if (error.name === "AbortError") {
        throw new Error("Invoice request timed out. Please try again.", {
          cause: error,
        });
      }
      throw error;
    }
    throw new Error(`Failed to fetch invoice from callback: ${error}`, {
      cause: error,
    });
  }
}

/**
 * Validate that a LNURL service supports Nostr zaps (NIP-57)
 */
export function validateZapSupport(lnurlData: LnUrlPayResponse): void {
  if (!lnurlData.allowsNostr) {
    throw new Error(
      "This Lightning address does not support Nostr zaps (allowsNostr is false)",
    );
  }

  if (!lnurlData.nostrPubkey) {
    throw new Error("LNURL service missing nostrPubkey (required for zaps)");
  }

  // Validate pubkey format (64 hex chars)
  if (!/^[0-9a-f]{64}$/i.test(lnurlData.nostrPubkey)) {
    throw new Error("Invalid nostrPubkey format in LNURL response");
  }
}

/** What a LUD-06 metadata string says in text. */
export interface LnurlMetadata {
  /** The `text/plain` entry — the short description. */
  description?: string;
  /** The `text/identifier` (LUD-16) entry, else `text/email`. */
  identifier?: string;
}

/**
 * LUD-06 allows a base64 image of up to 136,536 characters alongside the text
 * entries; anything much larger than that is not metadata worth parsing.
 */
const MAX_LNURL_METADATA_LENGTH = 200_000;
/** A display cap: these strings come from a wallet or a remote service. */
const MAX_LNURL_METADATA_TEXT_LENGTH = 640;

/**
 * Read the text entries out of a LUD-06 metadata string — the JSON array of
 * `[mime, content]` pairs an LNURL-pay service commits its invoice to, e.g.
 * `[["text/plain","Coffee"],["text/identifier","alice@example.com"]]`.
 *
 * The input is untrusted (it arrives as a wallet transaction description), so
 * this returns `null` for anything that is not such an array or that carries
 * neither a description nor an identifier, and never throws. Only strings are
 * read; images and unknown mime types are ignored.
 */
export function parseLnurlMetadata(raw: unknown): LnurlMetadata | null {
  if (typeof raw !== "string") return null;
  if (raw.length > MAX_LNURL_METADATA_LENGTH) return null;
  // Cheap reject before JSON.parse: most descriptions are plain prose.
  if (!raw.trimStart().startsWith("[")) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const texts = new Map<string, string>();
  for (const entry of parsed) {
    if (!Array.isArray(entry)) continue;
    const [mime, content] = entry as unknown[];
    if (typeof mime !== "string" || typeof content !== "string") continue;
    const text = content.trim().slice(0, MAX_LNURL_METADATA_TEXT_LENGTH);
    // First entry of a type wins; LUD-06 allows only one of each anyway.
    if (text && !texts.has(mime)) texts.set(mime, text);
  }

  const description = texts.get("text/plain");
  // Both are `name@domain`; anything else is not shown as an address.
  const identifier = [
    texts.get("text/identifier"),
    texts.get("text/email"),
  ].find((value) => value !== undefined && /^[^\s@]+@[^\s@]+$/.test(value));
  if (!description && !identifier) return null;

  return { description, identifier };
}
