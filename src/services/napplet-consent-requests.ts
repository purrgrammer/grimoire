/**
 * The consent dialogs' queues: launch requests, signing and action
 * confirmations, and the words for each capability.
 *
 * Its own module — importing only `napplet-capabilities`, which imports
 * nothing — because `GlobalNappletConsent` and `NappletLaunchConsent` are
 * mounted in `AppShell` on every page at startup, and they used to subscribe
 * through `napplet-consent`, which wires the ACL checks and so imports the
 * whole `napplet-host` runtime and, through it, `@kehto/shell`,
 * `@kehto/services` and `@kehto/runtime`. That one import put ~170 kB of
 * Kehto into the entry chunk for every visitor, napplet or not.
 * `napplet-consent` still creates every request; it imports the queues from
 * here and re-exports the subscriptions so its surface is unchanged.
 */

import {
  REMOTE_MEDIA_CAPABILITY,
  BUILTIN_OPEN_CAPABILITY,
} from "./napplet-capabilities";

/* -------------------------------------------------------------------------- */
/*  Signing and action confirmations                                           */
/* -------------------------------------------------------------------------- */

/** A per-operation confirmation, resolved by the user answering the prompt. */
export interface NappletSigningRequest {
  key: string;
  /**
   * `sign` puts the user's signature on something; `action` is any other
   * operation that needs a decision. The toast must say which — labelling a
   * window-opening request "Sign" would train the user to ignore the word.
   */
  kind: "sign" | "action";
  summary: string;
  detail: string;
  /** Best-effort attribution — see `noteRelayWriteAllowed`. */
  title?: string;
  pubkey?: string;
  /**
   * Offer "don't ask again", and what answering that way means.
   *
   * Only ever remembers an allow. A remembered refusal would turn every later
   * click into a silent throw the napplet catches — which is the failure this
   * consent layer keeps producing, and the one thing the user cannot debug.
   */
  remember?: { label: string; onAllow: () => void };
  resolve: (allowed: boolean) => void;
}

/** What a capability actually lets a napplet do, in the user's terms. */
const CAPABILITY_DESCRIPTIONS: Record<string, string> = {
  "identity:read": "see who you are signed in as",
  "state:read": "read the data it saved",
  "state:write": "save data on this device",
  "theme:read": "follow your colour theme",
  "config:read": "read your locale settings",
  "relay:read": "read events from your relays",
  "relay:write": "publish events signed as you, to relays it names",
  "outbox:read": "read events from the right relays for each author",
  "outbox:write": "publish events signed as you, to your own relays",
  "keys:forward": "send keystrokes to grimoire",
  "keys:bind": "register keyboard shortcuts",
  "media:control": "control media playback",
  "notify:send": "send you notifications",
  "notify:channel": "request notification permission",
  "upload:write": "upload files as you",
  "resource:fetch": "fetch content from the network",
  "intent:read": "see which napplets you have",
  "intent:write": "open other napplets",
  "dm:read": "read your private messages",
  "dm:write": "send private messages as you",
  "cvm:call": "call external tool servers over Nostr",
  [REMOTE_MEDIA_CAPABILITY]: "load images, video and fonts from any website",
  [BUILTIN_OPEN_CAPABILITY]: "open notes, profiles and relays in grimoire",
};

export function describeCapability(capability: string): string {
  return CAPABILITY_DESCRIPTIONS[capability] ?? `use ${capability}`;
}

/* -------------------------------------------------------------------------- */
/*  Launch consent                                                             */
/* -------------------------------------------------------------------------- */

export interface NappletLaunchRequest {
  key: string;
  dTag: string;
  aggregateHash: string;
  title: string;
  pubkey: string;
  /** Capabilities to decide. */
  capabilities: string[];
  /** Declared domains Kehto defines no capability for. */
  unenforceable: string[];
  /**
   * True when these capabilities were never declared in the manifest, i.e. the
   * napplet was refused once and this is the catch-up ask. A well-formed
   * napplet never reaches this path.
   */
  undeclared: boolean;
  /** Set for the undeclared path: the window to re-run once granted. */
  windowId?: string;
  resolve: (allowed: string[] | null) => void;
}

export const launchRequests = new Map<string, NappletLaunchRequest>();
const launchListeners = new Set<(r: NappletLaunchRequest[]) => void>();
let launchCounter = 0;

export function nextLaunchKey(prefix: string): string {
  return `${prefix}-${++launchCounter}`;
}

export function emitLaunch(): void {
  const snapshot = [...launchRequests.values()];
  launchListeners.forEach((listener) => listener(snapshot));
}

export function subscribeNappletLaunch(
  listener: (requests: NappletLaunchRequest[]) => void,
): () => void {
  launchListeners.add(listener);
  listener([...launchRequests.values()]);
  return () => launchListeners.delete(listener);
}

export const signingRequests = new Map<string, NappletSigningRequest>();
const signingListeners = new Set<(r: NappletSigningRequest[]) => void>();
let signingCounter = 0;

export function nextSigningKey(prefix: string): string {
  return `${prefix}-${++signingCounter}`;
}

export function emitSigning(): void {
  const snapshot = [...signingRequests.values()];
  signingListeners.forEach((listener) => listener(snapshot));
}

export function subscribeNappletSigning(
  listener: (requests: NappletSigningRequest[]) => void,
): () => void {
  signingListeners.add(listener);
  listener([...signingRequests.values()]);
  return () => signingListeners.delete(listener);
}
