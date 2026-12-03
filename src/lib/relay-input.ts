import { normalizeRelayURL } from "./relay-url";

export type RelayInputResult =
  { ok: true; url: string } | { ok: false; error: string };

/**
 * Validate what a user typed into a relay editor field. Adds `wss://` when no
 * scheme is given, then normalizes. Returns null for blank input so callers
 * can ignore it silently.
 */
export function parseRelayInput(input: string): RelayInputResult | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const relayUrl =
    trimmed.startsWith("ws://") || trimmed.startsWith("wss://")
      ? trimmed
      : `wss://${trimmed}`;

  try {
    const url = new URL(relayUrl);
    if (!url.protocol.startsWith("ws")) {
      return {
        ok: false,
        error: "Relay must be a WebSocket URL (ws:// or wss://)",
      };
    }
    return { ok: true, url: normalizeRelayURL(relayUrl) };
  } catch {
    return { ok: false, error: "Invalid relay URL" };
  }
}
