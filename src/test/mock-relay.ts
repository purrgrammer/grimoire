import { WebSocketServer } from "ws";
import {
  finalizeEvent,
  generateSecretKey,
  verifyEvent,
} from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools";

/**
 * Minimal in-process relay for tests.
 *
 * Exists because the relay behaviours that break clients are the awkward ones —
 * a relay that connects and then says nothing, or refuses a REQ with
 * `auth-required`, or closes a subscription right after EOSE. Those are hard to
 * find in the wild and impossible to rely on in CI, but each has caused a real
 * hang or request flood in this codebase.
 */
export type MockRelayBehaviour =
  /** Serve `events`, then EOSE. The well-behaved case. */
  | { kind: "normal"; events?: NostrEvent[] }
  /** Refuse every REQ with `auth-required` and never send an AUTH frame. */
  | { kind: "auth-required" }
  /** Accept the REQ and then say nothing at all. */
  | { kind: "silent" }
  /** EOSE, then an unprefixed CLOSED — what triggers resubscribe. */
  | { kind: "close-after-eose"; events?: NostrEvent[] }
  /**
   * NIP-42 gating, ditto-relay style: challenges on connect, keeps a
   * per-connection SET of authenticated pubkeys, and serves a REQ only when
   * every `authors` entry is in it. The challenge stays valid for the socket's
   * lifetime, so a key can authenticate after the REQ was already refused.
   *
   * This is the shape Concord needs — its plane REQs are authored by derived
   * stream pubkeys, never the user's, so one authenticated identity is never
   * enough.
   *
   * Verified against a live ditto-relay (relay.dreamith.to), which refuses with
   * `auth-required: all authors or all #p tags must be authenticated`, accepts
   * an AUTH for an arbitrary derived pubkey, and serves the re-issued REQ on the
   * same socket.
   */
  | { kind: "nip42-gated"; events?: NostrEvent[] }
  /**
   * NIP-42 gating that never says so: challenges on connect and answers a REQ
   * from an unauthenticated socket with a bare EOSE — no events, no CLOSED,
   * no `auth-required:` anywhere. After any pubkey authenticates on the
   * socket, a REQ is served `events` and EOSE.
   *
   * This is how inbox-style relays commonly gate (kind 1059 served only to
   * its recipient): to a client that ignores the challenge, the read looks
   * exactly like an empty one.
   */
  | { kind: "challenge-then-empty"; events?: NostrEvent[] }
  /**
   * Serves `events` through REAL filter semantics — `ids`, `authors`, `kinds`,
   * `since`, `until` (inclusive), newest-first, capped at `limit` and at the
   * relay's own `pageLimit`.
   *
   * The paged behaviours are what a history walker actually has to survive, and
   * the other modes here all answer every REQ identically, which cannot
   * exercise a cursor at all. `pageLimit` models a relay whose page cap is
   * LOWER than what the client asked for — the case that makes "did that drain
   * the second?" unanswerable.
   */
  | {
      kind: "paged";
      events: NostrEvent[];
      /** The relay's own cap, applied after `limit`. Default: no extra cap. */
      pageLimit?: number;
      /**
       * Answer CLOSED to a filter naming more `ids` than this, as a relay
       * that caps ids per filter does.
       */
      maxIds?: number;
      /**
       * Hold each answer for this long before sending it. A slow relay is the
       * only way to make "something happened WHILE a read was in flight"
       * deterministic — without it the round trip can finish before a
       * `setTimeout(0)` fires, and a race test silently stops testing the race.
       */
      delayMs?: number;
      /**
       * Send the page one event at a time, this far apart, instead of in one
       * burst — what a group relay looks like from a slow link, where the first
       * event lands in under a second and EOSE several seconds later (#277).
       */
      trickleMs?: number;
      /** Hold EOSE this long after the last event. */
      eoseDelayMs?: number;
      /** Deliver the page oldest-first. Relays are not obliged to sort. */
      oldestFirst?: boolean;
    }
  /**
   * A NIP-29 group relay that checks timeline references the way relay29 and
   * pyramid do: only the FIRST `previous` tag is read, and every value in it
   * must be a prefix of one of the last 50 event ids the relay holds for that
   * `h` — any kind, arrival order. One unknown reference refuses the event.
   *
   * Neither of those relays requires the tag; the NIP only recommends that
   * relays enforce "at least 3". `minPrevious` models a relay that does, capped
   * at how many events by OTHER authors the window holds, since a group nobody
   * else has written in could otherwise never receive its second author.
   *
   * REQs get real filter semantics (`ids`, `kinds`, `authors`, `#x`, `since`,
   * `until`, `limit`) and an accepted event is delivered live to every open
   * subscription it matches, so a chat pane driven against this behaves like
   * one driven against a group relay.
   */
  | {
      kind: "nip29";
      events?: NostrEvent[];
      minPrevious?: number;
      /**
       * What the relay does about an event it accepted — the `kind:39000`,
       * `39002` or `9001` a group relay issues in response to a moderation
       * event. Returned events are stored and delivered live; an addressable
       * one replaces the copy the relay held. Left to the test because it
       * needs the relay's key, and `refuse` because who may moderate is relay
       * policy the NIP does not define.
       */
      react?: (
        event: NostrEvent,
        held: readonly NostrEvent[],
      ) => { refuse?: string; emit?: NostrEvent[] } | undefined;
    };

export interface MockRelay {
  url: string;
  /**
   * Push an event to every subscription currently open, as a LIVE arrival
   * (post-EOSE).
   *
   * Without this the mock can only answer a one-shot: every behaviour above
   * serves its stored events and EOSEs. A standing subscription's entire
   * purpose is what happens after that, so nothing about the wire's live path —
   * ingest latency, the quiet-rotation watchdog, the bus ring — is testable
   * without a relay that can speak first.
   */
  push: (event: NostrEvent) => void;
  /** Events this relay accepted, in arrival order. */
  accepted: () => NostrEvent[];
  /** REQ frames received, for asserting a client isn't flooding. */
  reqCount: () => number;
  /**
   * Every filter this relay has been asked for, in arrival order. A resume
   * cursor is only observable here — the events a relay serves say nothing
   * about the `since` that was asked for.
   */
  reqFilters: () => Array<Record<string, unknown>>;
  /**
   * Pubkeys that have authenticated, unioned across connections
   * (`nip42-gated` and `challenge-then-empty`). Gating itself is per-connection; this is a union
   * because tests use one socket and asserting on it is simpler.
   */
  authedPubkeys: () => string[];
  /**
   * Make every socket open right now half-open: the relay stops reading from
   * and writing to it but sends no close frame, so the client still sees an
   * OPEN WebSocket. This is what a machine waking from sleep is left holding —
   * the peer is gone and nothing will ever say so. Connections made afterwards
   * work normally.
   */
  blackhole: () => void;
  /** Kill every open socket without a close frame (code 1006 at the client). */
  drop: () => void;
  /** Close every open socket WITH a close frame — a relay restarting politely. */
  closeCleanly: (code?: number) => void;
  /** Refuse (or accept again) new connections, as a relay that is down does. */
  setRefusing: (refusing: boolean) => void;
  /** Sockets accepted so far, for asserting a client isn't redialling in a loop. */
  connectionCount: () => number;
  close: () => Promise<void>;
}

/** Start a mock relay on an ephemeral port. Always `await relay.close()`. */
export async function startMockRelay(
  behaviour: MockRelayBehaviour,
  /**
   * `port`: listen on a specific port instead of a free one. Only for tests
   * about a relay coming back at a URL a pool has already seen.
   */
  options: { port?: number } = {},
): Promise<MockRelay> {
  let refusing = false;
  let connections = 0;
  const server = new WebSocketServer({
    port: options.port ?? 0,
    verifyClient: () => !refusing,
  });
  /** Sockets `blackhole()` has cut off: still open, never served again. */
  const dead = new WeakSet<object>();
  let reqs = 0;
  const stored: NostrEvent[] = [];
  const seenFilters: Array<Record<string, unknown>> = [];
  const allAuthed = new Set<string>();

  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  /** Every open subscription, so `push` can reach them. */
  const live = new Set<{
    socket: import("ws").WebSocket;
    subId: string;
    filters?: MockFilter[];
  }>();

  /** `nip29` only: everything the relay holds, in arrival order. */
  const groupEvents: NostrEvent[] =
    behaviour.kind === "nip29"
      ? [...(behaviour.events ?? [])].sort(
          (a, b) => a.created_at - b.created_at,
        )
      : [];

  server.on("connection", (socket) => {
    connections++;
    // Per-connection auth state. The challenge is minted once and stays valid
    // for the socket's lifetime, so a key registered after the first REQ can
    // still authenticate without a reconnect.
    const challenge = `challenge-${Math.random().toString(36).slice(2)}`;
    const authed = new Set<string>();
    if (
      behaviour.kind === "nip42-gated" ||
      behaviour.kind === "challenge-then-empty"
    ) {
      socket.send(JSON.stringify(["AUTH", challenge]));
    }

    socket.on("close", () => {
      for (const entry of live) if (entry.socket === socket) live.delete(entry);
    });

    socket.on("message", (raw) => {
      if (dead.has(socket)) return;
      let message: unknown;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!Array.isArray(message)) return;

      if (
        message[0] === "AUTH" &&
        (behaviour.kind === "nip42-gated" ||
          behaviour.kind === "challenge-then-empty")
      ) {
        const event = message[1] as NostrEvent | undefined;
        const ok =
          !!event &&
          event.kind === 22242 &&
          event.tags.some((t) => t[0] === "challenge" && t[1] === challenge) &&
          verifyEvent(event);
        if (ok) {
          authed.add(event.pubkey);
          allAuthed.add(event.pubkey);
        }
        socket.send(
          JSON.stringify([
            "OK",
            event?.id ?? "",
            ok,
            ok ? "" : "invalid: bad auth event",
          ]),
        );
        return;
      }

      if (message[0] === "EVENT") {
        // A relay that ignores EVENT frames is not a behaviour worth modelling —
        // it just hangs every publish on its timeout. `nip42-gated` mirrors what
        // a ditto relay with kind 1059 in AUTH_KINDS does to a WRITE: the
        // author must be authenticated on this connection, which for a Concord
        // wrap means the stream key that signed it.
        const event = message[1] as NostrEvent | undefined;
        if (!event || typeof event.id !== "string") return;
        if (behaviour.kind === "auth-required") {
          socket.send(
            JSON.stringify(["OK", event.id, false, "auth-required: need auth"]),
          );
          return;
        }
        if (behaviour.kind === "nip42-gated" && !authed.has(event.pubkey)) {
          socket.send(
            JSON.stringify([
              "OK",
              event.id,
              false,
              `auth-required: not authenticated as ${event.pubkey}`,
            ]),
          );
          return;
        }
        if (behaviour.kind === "silent") return;
        if (behaviour.kind === "nip29") {
          const refusal = checkPrevious(
            event,
            groupEvents,
            behaviour.minPrevious ?? 0,
          );
          if (refusal) {
            socket.send(JSON.stringify(["OK", event.id, false, refusal]));
            return;
          }
          const reaction = behaviour.react?.(event, groupEvents);
          if (reaction?.refuse) {
            socket.send(
              JSON.stringify(["OK", event.id, false, reaction.refuse]),
            );
            return;
          }
          for (const issued of [event, ...(reaction?.emit ?? [])]) {
            const d = issued.tags.find((t) => t[0] === "d")?.[1];
            if (issued.kind >= 30000 && issued.kind < 40000) {
              const at = groupEvents.findIndex(
                (e) =>
                  e.kind === issued.kind &&
                  e.tags.find((t) => t[0] === "d")?.[1] === d,
              );
              if (at >= 0) groupEvents.splice(at, 1);
            }
            groupEvents.push(issued);
            for (const entry of live) {
              if (entry.filters?.some((f) => matchesFilter(issued, f))) {
                entry.socket.send(
                  JSON.stringify(["EVENT", entry.subId, issued]),
                );
              }
            }
          }
        }
        stored.push(event);
        socket.send(JSON.stringify(["OK", event.id, true, ""]));
        return;
      }

      if (message[0] === "CLOSE") {
        for (const entry of live) {
          if (entry.socket === socket && entry.subId === message[1]) {
            live.delete(entry);
          }
        }
        return;
      }

      if (message[0] !== "REQ") return;

      reqs++;
      for (const filter of message.slice(2)) {
        seenFilters.push(filter as Record<string, unknown>);
      }
      const subId = message[1] as string;
      // A REQ that is not refused leaves a standing subscription behind, which
      // is what `push` delivers to. Refusing branches below return early.
      if (behaviour.kind === "nip29") {
        const filters = message.slice(2) as MockFilter[];
        live.add({ socket, subId, filters });
        const matched = new Map<string, NostrEvent>();
        for (const filter of filters) {
          const hits = groupEvents
            .filter((e) => matchesFilter(e, filter))
            .sort((a, b) => b.created_at - a.created_at);
          for (const event of hits.slice(0, filter.limit ?? hits.length)) {
            matched.set(event.id, event);
          }
        }
        for (const event of matched.values()) {
          socket.send(JSON.stringify(["EVENT", subId, event]));
        }
        socket.send(JSON.stringify(["EOSE", subId]));
        return;
      }
      live.add({ socket, subId });

      if (behaviour.kind === "nip42-gated") {
        // Every `authors` entry must be authenticated on THIS connection —
        // one authenticated identity does not cover a filter authored by
        // another pubkey.
        const wanted = (
          message.slice(2) as Array<{ authors?: string[] }>
        ).flatMap((f) => f.authors ?? []);
        const missing = wanted.filter((pk) => !authed.has(pk));
        if (missing.length > 0) {
          for (const entry of live) {
            if (entry.socket === socket && entry.subId === subId) {
              live.delete(entry);
            }
          }
          socket.send(
            JSON.stringify([
              "CLOSED",
              subId,
              `auth-required: not authenticated as ${missing[0]}`,
            ]),
          );
          return;
        }
        for (const event of behaviour.events ?? []) {
          socket.send(JSON.stringify(["EVENT", subId, event]));
        }
        socket.send(JSON.stringify(["EOSE", subId]));
        return;
      }

      if (behaviour.kind === "challenge-then-empty") {
        for (const event of authed.size > 0 ? (behaviour.events ?? []) : []) {
          socket.send(JSON.stringify(["EVENT", subId, event]));
        }
        socket.send(JSON.stringify(["EOSE", subId]));
        return;
      }

      if (behaviour.kind === "paged") {
        const filters = message.slice(2) as MockFilter[];
        if (
          behaviour.maxIds !== undefined &&
          filters.some((f) => (f.ids?.length ?? 0) > behaviour.maxIds!)
        ) {
          socket.send(JSON.stringify(["CLOSED", subId, "error: too many ids"]));
          return;
        }
        const matched = new Map<string, NostrEvent>();
        for (const filter of filters) {
          for (const event of servePage(behaviour, filter)) {
            matched.set(event.id, event);
          }
        }
        const page = [...matched.values()];
        if (behaviour.oldestFirst) page.reverse();
        const open = () => socket.readyState === socket.OPEN;
        const eose = () => {
          if (open()) socket.send(JSON.stringify(["EOSE", subId]));
        };
        const answer = () => {
          const gap = behaviour.trickleMs ?? 0;
          page.forEach((event, i) => {
            const send = () => {
              if (open()) socket.send(JSON.stringify(["EVENT", subId, event]));
            };
            if (gap) setTimeout(send, gap * i);
            else send();
          });
          const after = gap * page.length + (behaviour.eoseDelayMs ?? 0);
          if (after) setTimeout(eose, after);
          else eose();
        };
        if (behaviour.delayMs) setTimeout(answer, behaviour.delayMs);
        else answer();
        return;
      }

      switch (behaviour.kind) {
        case "normal":
        case "close-after-eose":
          for (const event of behaviour.events ?? []) {
            socket.send(JSON.stringify(["EVENT", subId, event]));
          }
          socket.send(JSON.stringify(["EOSE", subId]));
          if (behaviour.kind === "close-after-eose") {
            socket.send(JSON.stringify(["CLOSED", subId, ""]));
          }
          break;

        case "auth-required":
          for (const entry of live) {
            if (entry.socket === socket && entry.subId === subId) {
              live.delete(entry);
            }
          }
          socket.send(
            JSON.stringify(["CLOSED", subId, "auth-required: need auth"]),
          );
          break;

        case "silent":
          break;
      }
    });
  });

  return {
    url: `ws://localhost:${port}`,
    push: (event: NostrEvent) => {
      for (const { socket, subId } of live) {
        socket.send(JSON.stringify(["EVENT", subId, event]));
      }
    },
    accepted: () => [...stored],
    reqCount: () => reqs,
    reqFilters: () => [...seenFilters],
    authedPubkeys: () => [...allAuthed],
    blackhole: () => {
      for (const client of server.clients) {
        dead.add(client);
        // Stop answering protocol pings too, or `ws` would keep the peer
        // looking alive at a layer the browser API cannot see anyway.
        client.pause();
      }
      for (const entry of live) if (dead.has(entry.socket)) live.delete(entry);
    },
    drop: () => {
      for (const client of server.clients) client.terminate();
    },
    closeCleanly: (code = 1001) => {
      for (const client of server.clients) client.close(code);
    },
    setRefusing: (value: boolean) => {
      refusing = value;
    },
    connectionCount: () => connections,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => resolve());
      }),
  };
}

interface MockFilter {
  ids?: string[];
  authors?: string[];
  kinds?: number[];
  since?: number;
  until?: number;
  limit?: number;
  [tag: `#${string}`]: string[] | undefined;
}

/** NIP-01 filter matching, minus `limit` — that is the caller's to apply. */
function matchesFilter(event: NostrEvent, filter: MockFilter): boolean {
  if (filter.ids && !filter.ids.includes(event.id)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.since !== undefined && event.created_at < filter.since)
    return false;
  if (filter.until !== undefined && event.created_at > filter.until)
    return false;
  for (const [key, values] of Object.entries(filter)) {
    if (!key.startsWith("#") || !Array.isArray(values)) continue;
    const name = key.slice(1);
    if (!event.tags.some((t) => t[0] === name && values.includes(t[1])))
      return false;
  }
  return true;
}

/** How many events a group relay keeps for `previous` checking. */
const PREVIOUS_WINDOW = 50;

/**
 * The refusal a relay29-style relay answers an EVENT with, or undefined when
 * its timeline references hold up.
 */
function checkPrevious(
  event: NostrEvent,
  held: NostrEvent[],
  minPrevious: number,
): string | undefined {
  const groupId = event.tags.find((t) => t[0] === "h")?.[1];
  if (!groupId) return undefined;
  const window = held
    .filter((e) => e.tags.some((t) => t[0] === "h" && t[1] === groupId))
    .slice(-PREVIOUS_WINDOW);
  const refs = event.tags.find((t) => t[0] === "previous")?.slice(1) ?? [];
  for (const ref of refs) {
    if (ref.length > 64) return `invalid value '${ref}' in previous tag`;
    if (!window.some((e) => e.id.startsWith(ref)))
      return `previous id '${ref}' wasn't found in this relay`;
  }
  const available = window.filter((e) => e.pubkey !== event.pubkey).length;
  const required = Math.min(minPrevious, available);
  if (refs.length < required)
    return `blocked: at least ${required} previous references are required`;
  return undefined;
}

/**
 * One page for one filter: matching events newest-first, `until` INCLUSIVE
 * (as NIP-01 has it — the inclusivity is what makes a same-second wall
 * possible), truncated by the filter's `limit` and then by the relay's own cap.
 */
function servePage(
  behaviour: { events: NostrEvent[]; pageLimit?: number },
  filter: MockFilter,
): NostrEvent[] {
  const matched = behaviour.events
    .filter((e) => {
      if (filter.ids && !filter.ids.includes(e.id)) return false;
      if (filter.authors && !filter.authors.includes(e.pubkey)) return false;
      if (filter.kinds && !filter.kinds.includes(e.kind)) return false;
      if (filter.since !== undefined && e.created_at < filter.since)
        return false;
      if (filter.until !== undefined && e.created_at > filter.until)
        return false;
      return true;
    })
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
  const asked = filter.limit ?? matched.length;
  return matched.slice(0, Math.min(asked, behaviour.pageLimit ?? asked));
}

/** An unsigned-but-shaped event, good enough for relay plumbing tests. */
export function fakeEvent(overrides: Partial<NostrEvent> = {}): NostrEvent {
  const id = (overrides.id ?? "").padEnd(64, "a").slice(0, 64);
  return {
    id: id || "a".repeat(64),
    kind: 1,
    pubkey: "b".repeat(64),
    created_at: 1_700_000_000,
    content: "test",
    tags: [],
    sig: "c".repeat(128),
    ...overrides,
  } as NostrEvent;
}

/**
 * A genuinely signed event, as a relay would deliver it. Use this — not
 * `fakeEvent` — for anything that must come OUT of a read: every read path
 * verifies ids and signatures, so an unsigned fixture is dropped, correctly.
 */
export function signedEvent(
  template: Partial<
    Pick<NostrEvent, "kind" | "content" | "tags" | "created_at">
  > = {},
  key: Uint8Array = generateSecretKey(),
): NostrEvent {
  const event = finalizeEvent(
    {
      kind: 1,
      created_at: 1_700_000_000,
      content: "test",
      tags: [],
      ...template,
    },
    key,
  );
  // Through JSON: drops the "already verified" memo finalizeEvent leaves on
  // the object, so the code under test has to do the verifying.
  return JSON.parse(JSON.stringify(event));
}
