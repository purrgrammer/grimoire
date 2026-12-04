/**
 * A traffic log for the host↔napplet wire, for debugging napplets.
 *
 * Both halves are recorded in the host realm, so neither can be suppressed or
 * fabricated by the napplet:
 *
 *  - **Inbound** (napplet → host) comes from `ShellAdapter.onNappletMessage`,
 *    which the shell calls for every envelope read off the napplet's bound
 *    NIP-5D port before dispatch — including ones the runtime then refuses. The
 *    single window-level `napplet.hello` is recorded by the host's own listener.
 *  - **Outbound** (host → napplet) comes from wrapping
 *    `originRegistry.postToNapplet`, the one function every shell→napplet post
 *    goes through since identity moved onto the port (`@kehto/shell` 0.27). An
 *    earlier design echoed outbound traffic from a tap inside the napplet's own
 *    document; that tap listened for window-level messages the shell no longer
 *    sends, and its echo was itself a window-level message, which NIP-5D now
 *    treats as a bootstrap fault that revokes the frame.
 *
 * Still a developer tool, not an audit trail: nothing security-relevant may be
 * decided from this log.
 *
 * Nothing here is persisted. Signing envelopes carry plaintext the user has not
 * agreed to store, and a debug log outliving the session is how that leaks.
 */

export type NappletMessageDirection = "in" | "out" | "acl";

export interface NappletMessageEntry {
  seq: number;
  at: number;
  windowId: string;
  direction: NappletMessageDirection;
  /** `domain.action`, a NIP-01 verb, or `?` when the envelope has no label. */
  label: string;
  /** Set for `acl` entries: whether the runtime allowed the operation. */
  allowed?: boolean;
  /** Pretty-printed envelope, clamped. */
  payload: string;
}

/** Enough to see a handshake and the burst after it, bounded so it cannot grow. */
const CAPACITY = 500;

/** A relay event payload can be large and the drawer only ever shows a preview. */
const MAX_PAYLOAD = 4000;

const entries: NappletMessageEntry[] = [];
const listeners = new Set<() => void>();
let seq = 0;

/**
 * Windows currently being logged.
 *
 * Recording is off until a drawer asks for it. Serializing every envelope from a
 * napplet streaming a relay timeline is real work to do for nobody. The
 * consequence is that a drawer opens empty — which the drawer says out loud
 * rather than looking broken.
 */
const recording = new Set<string>();

export function setNappletMessageRecording(
  windowId: string,
  on: boolean,
): void {
  if (on) recording.add(windowId);
  else recording.delete(windowId);
}

export function isNappletMessageRecording(windowId: string): boolean {
  return recording.has(windowId);
}

export function subscribeNappletMessages(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * A short label for an envelope.
 *
 * Kehto speaks two shapes on the same channel: NIP-5D envelopes are objects with
 * a `type` in `domain.action` form, and relay traffic is bare NIP-01 arrays.
 */
export function labelOf(data: unknown): string {
  if (Array.isArray(data)) {
    const verb = typeof data[0] === "string" ? data[0] : "?";
    const sub = typeof data[1] === "string" ? `:${data[1]}` : "";
    return `${verb}${sub}`;
  }
  if (data && typeof data === "object") {
    const type = (data as { type?: unknown }).type;
    if (typeof type === "string") return type;
  }
  return "?";
}

function serialize(data: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(data, null, 1) ?? String(data);
  } catch {
    // Cyclic or non-serializable — the label is still worth keeping.
    text = "[unserializable]";
  }
  return text.length > MAX_PAYLOAD
    ? `${text.slice(0, MAX_PAYLOAD)}\n… truncated`
    : text;
}

export function recordNappletMessage(input: {
  windowId: string;
  direction: NappletMessageDirection;
  data: unknown;
  label?: string;
  allowed?: boolean;
}): void {
  if (!recording.has(input.windowId)) return;
  entries.push({
    seq: ++seq,
    at: Date.now(),
    windowId: input.windowId,
    direction: input.direction,
    label: input.label ?? labelOf(input.data),
    allowed: input.allowed,
    payload: serialize(input.data),
  });
  if (entries.length > CAPACITY) entries.splice(0, entries.length - CAPACITY);
  listeners.forEach((listener) => listener());
}

/** Everything logged for one window, oldest first. */
export function getNappletMessages(windowId: string): NappletMessageEntry[] {
  return entries.filter((entry) => entry.windowId === windowId);
}

export function clearNappletMessages(windowId: string): void {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].windowId === windowId) entries.splice(i, 1);
  }
  listeners.forEach((listener) => listener());
}
