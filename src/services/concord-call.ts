/**
 * The call — one per app, and not owned by any window (CORD-07).
 *
 * A window is the wrong owner here. `ConcordViewer` and the call window both
 * unmount on a workspace switch while their windows still exist in the layout
 * tree, so a `Room` held in React state would drop the call every time the user
 * flips desktops. The room, the heartbeat and the key sync therefore live at
 * module level, and the window is a VIEW of them: it hangs up when its window
 * leaves `state.windows`, never when the component unmounts.
 *
 * What this owes the protocol:
 *
 * - **§2** the token comes from a blind broker, authorized by a grant signed
 *   with the channel-derived `voice_key.sk`. It is never re-minted while
 *   connected: the broker-assigned identity keys our frames and rides our
 *   presence, so a remint would silently change who we are mid-call.
 * - **§3** media is end-to-end encrypted under per-sender keys nobody exchanges.
 *   Every participant's key is derived from the identity the SFU presents; an
 *   identity presence cannot vouch for gets random bytes instead, so its tracks
 *   never decode (§7's client-side discipline, and the only one a blind SFU
 *   allows).
 * - **§4** we announce ourselves every 30 seconds and say `left` on the way out.
 * - **§5** we join the broker the room is already on, and migrate if a split
 *   puts us on the losing side of the tie-break.
 * - **§7** a rekey moves the call, and a ban, a removal or a deleted channel
 *   ends it.
 */

import { dissolvedAt } from "@/services/concord-dissolution";
import { getDefaultStore } from "jotai";
import {
  BaseKeyProvider,
  isE2EESupported,
  Room,
  RoomEvent,
  VideoPresets,
  type RoomOptions,
} from "livekit-client";

import { grimoireStateAtom } from "@/core/state";
import {
  callReactionsAtom,
  callStateAtom,
  IDLE,
  type CallState,
} from "@/services/call-state";
import {
  activeRoom,
  applyVolumes,
  hangUpAny,
  readPublishing,
  setActiveRoom,
  setCameraEnabled,
  setMediaPolicy,
  setMicEnabled,
  setScreenShareEnabled,
} from "@/services/call-room";
import {
  admitDirective,
  directiveStateOf,
  foldDirectives,
  memberMediaPolicy,
  type MemberMediaPolicy,
  type VoiceDirective,
} from "@/lib/concord/call-moderation";
import type { FoldedControl } from "@/lib/concord/control";
import {
  callDirectiveAuthority,
  channelPermissionsOf,
  timeoutRunsAt,
  timeoutsOf,
  type MemberTimeout,
} from "@/lib/concord/roles-v2";
import { queryLiveGuestbook } from "@/services/concord-rumor-store";
import {
  announcesPresenceAt,
  decideCallSync,
  liveCallChannel,
  LOCKED_CALL_ERROR,
  nextCallView,
} from "@/lib/concord/call-sync";
import { resolveChannel } from "@/services/concord-channel-resolve";
import { random32, voiceSenderKey } from "@/lib/concord/derive";
import type { StreamSigner } from "@/lib/concord/stream";
import type { Channel, Community } from "@/lib/concord/types";
import {
  fetchAvTokenFromAny,
  heartbeatDelayMs,
  migrationTarget,
  newcomerAnswerDelayMs,
  presenceNewcomers,
  probeAvBroker,
  reactionEmojiTag,
  rendezvousCandidates,
  staysOf,
  verifiedAuthorOf,
  type AvToken,
  type VoicePresenceFold,
  type VoiceReactionEntry,
} from "@/lib/concord/voice";
import { releaseWire, retainWire } from "@/hooks/useConcordWire";
import {
  publishPresence,
  voicePresenceOf,
  watchChannelVoice,
} from "@/services/concord-presence";
import { preferredBrokers } from "@/services/concord-brokers";
import { preferredCameraId, preferredMicId } from "@/services/concord-devices";

/** How long a reaction floats before it is aged out. */
const REACTION_TTL_MS = 4_000;

let reactionSweep: ReturnType<typeof setInterval> | undefined;

function floatReaction(reaction: VoiceReactionEntry): void {
  store().set(callReactionsAtom, [...store().get(callReactionsAtom), reaction]);
  reactionSweep ??= setInterval(() => {
    const cutoff = Date.now() - REACTION_TTL_MS;
    const live = store()
      .get(callReactionsAtom)
      .filter((r) => r.ms > cutoff);
    store().set(callReactionsAtom, live);
    if (live.length === 0) {
      clearInterval(reactionSweep);
      reactionSweep = undefined;
    }
  }, REACTION_TTL_MS / 4);
}

/**
 * How long a joiner listens before deciding a room is empty.
 *
 * §5 says a full heartbeat interval (30s), because presence is ephemeral and a
 * client that has not been listening knows nothing. A 30-second stare before a
 * click does anything is not a call anyone would make, so this waits for a
 * heartbeat already in flight and otherwise joins — and the split that risks is
 * exactly what the migration below heals.
 *
 * Kept as a documented trade-off: §5's 30s is a SHOULD ("joining sooner is
 * safe, it just risks the split below"), not a MUST, and members answering a
 * newcomer's `joined` within a couple of seconds (§4, `answerNewcomers`)
 * narrows the split further.
 */
const EMPTY_ROOM_LISTEN_MS = 1_500;

/** Bound on the goodbye. §4: a missed `left` heals by staleness anyway. */
const LEAVE_ANNOUNCE_MS = 4_000;

interface ActiveCall {
  community: Community;
  channel: Channel;
  pubkey: string;
  signer: StreamSigner;
  token: AvToken;
  room: Room;
  keyProvider: SenderKeyProvider;
  worker: Worker;
  releasePresence: () => void;
  releaseWindows: () => void;
  heartbeat?: ReturnType<typeof setTimeout>;
  /** The fold we last held, to spot a newcomer worth answering (§4). */
  heldFold: VoicePresenceFold;
  /**
   * Whether the SFU connect finished and our first heartbeat went out. Until
   * then nothing of ours may be announced: a `joined` from a call that then
   * fails to connect would leave a phantom member, and its broker hint would
   * steer everyone else's §5 rendezvous for 90 seconds.
   */
  connected: boolean;
  /** Directives admitted by the Roster on arrival (§7), newest last. */
  directives: VoiceDirective[];
  /** Directives that arrived before a Roster was in hand, awaiting judgment. */
  unjudged: VoiceDirective[];
  /** The Roster, Timeouts and authority the call is moderated by (§7). */
  moderation?: ModerationContext;
  moderationTimer?: ReturnType<typeof setInterval>;
  /** The Roster read in flight, so a burst of directives shares one. */
  refreshing?: Promise<void>;
  refreshAgain?: boolean;
  /** The move/disconnect already acted on, so it is honored once. */
  leftFor?: number;
  /** A pending answer to a newcomer's `joined` (§4); one at a time. */
  answer?: ReturnType<typeof setTimeout>;
  /** Identity → what we last installed for it, so key writes stay idempotent. */
  applied: Map<string, "sender" | "blocked">;
  /** Brokers this call has already tried and left; never migrate back (§5). */
  triedBrokers: Set<string>;
  /** Set while a rejoin or a migration is in flight, so nothing races it. */
  moving: boolean;
  /** Whether this call still holds the wire retain. Released exactly once. */
  wireHeld: boolean;
  /** Whether teardown has already run, so it never runs twice. */
  torn: boolean;
}

let active: ActiveCall | undefined;

function store() {
  return getDefaultStore();
}

function patch(over: Partial<CallState>): void {
  store().set(callStateAtom, { ...store().get(callStateAtom), ...over });
}

/**
 * The per-sender key provider (§3), configured to CORD-07's profile.
 *
 * These four options ARE the interop contract — armada uses exactly these, and a
 * single difference means two clients sit in one room and decode nothing from
 * each other, with no error anywhere:
 *
 * - `sharedKey: false` — keys are per participant identity;
 * - `keySize: 256` — AES-256-GCM (LiveKit defaults to 128);
 * - `ratchetWindowSize: 0` and `failureTolerance: -1` — the keys are EXTERNALLY
 *   derived, so LiveKit's auto-ratchet-on-decode-failure must never fire; if it
 *   did, every receiver would silently diverge from the deterministic
 *   derivation and stay diverged.
 */
class SenderKeyProvider extends BaseKeyProvider {
  constructor() {
    super({
      sharedKey: false,
      ratchetWindowSize: 0,
      failureTolerance: -1,
      keySize: 256,
    });
  }

  /** Install `material` as `identity`'s frame-key material (the HKDF input). */
  async setSenderMaterial(
    material: Uint8Array,
    identity: string,
  ): Promise<void> {
    const key = await crypto.subtle.importKey(
      "raw",
      material.slice().buffer as ArrayBuffer,
      "HKDF",
      false,
      ["deriveBits", "deriveKey"],
    );
    this.onSetEncryptionKey(key, identity);
  }
}

/** Whether this browser can encrypt media at all. Without it we do not join. */
export function callsSupported(): boolean {
  return isE2EESupported();
}

/**
 * Join the call in a channel.
 *
 * Leaves any call already running first — one at a time, because the media
 * devices and the roster both assume it.
 */
/** Why a call in a dissolved Community doesn't start. */
export const DISSOLVED_CALL_ERROR =
  "This community was dissolved by its owner; calls no longer start here.";

export async function joinCall(opts: {
  community: Community;
  channel: Channel;
  pubkey: string;
  signer: StreamSigner;
  windowId?: string;
}): Promise<void> {
  if (!callsSupported()) {
    // CORD-07 §3 makes E2EE a MUST and defines no plaintext fallback, so a
    // browser without insertable streams does not get a degraded call.
    patch({
      status: "failed",
      error:
        "This browser cannot encrypt call media, and Concord calls are never sent unencrypted.",
    });
    return;
  }
  if ((await dissolvedAt(opts.community.idHex)) !== undefined) {
    // Read-only: a dissolved Community announces nothing (CORD-02 §9).
    patch({ status: "failed", error: DISSOLVED_CALL_ERROR });
    return;
  }
  if (!announcesPresenceAt(opts.channel)) {
    // Presence is how a call is found and how keys are handed out (CORD-07
    // §3–§5); in a Locked window it moves to the writer address, which
    // grimoire doesn't write yet (CORD-03 §1, the #482 guard).
    patch({ status: "failed", error: LOCKED_CALL_ERROR });
    return;
  }
  await hangUpAny();

  const { community, channel } = opts;
  patch({
    status: "joining",
    protocol: "concord",
    communityIdHex: community.idHex,
    channelIdHex: channel.idHex,
    // See the mirror of this in `nip29-call.ts`.
    relayUrl: undefined,
    groupId: undefined,
    channelName: channel.name,
    error: undefined,
    micEnabled: false,
    cameraEnabled: false,
    screenEnabled: false,
    handRaised: false,
    ...(opts.windowId !== undefined ? { windowId: opts.windowId } : {}),
  });

  try {
    await connect(opts, new Set());
  } catch (error) {
    // Same rule as `leaveCall`, and the same race one step earlier: a mint
    // can take seconds, and nothing cancels an attempt in flight — the slot
    // is only taken once a room exists, so a reader who gives up and joins
    // somewhere else meets no resistance. This attempt's failure is then
    // stale news, and writing it would report a live call as failed. Our OWN
    // failure still lands: a throw after the room existed goes through
    // teardown, which clears the slot first.
    if (activeRoom()) return;
    patch({
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

interface ConnectOptions {
  community: Community;
  channel: Channel;
  pubkey: string;
  signer: StreamSigner;
  /**
   * Directives already admitted for this room (§7), carried across a §5
   * migration: the room and every member's stay are the same, so what stood
   * before the move still stands.
   */
  directives?: VoiceDirective[];
}

/**
 * Resolve a broker, mint, connect, and start announcing ourselves.
 *
 * Everything acquired here is released here on failure. The two resources that
 * outlive a single statement — the wire retain and the presence subscription —
 * are taken before anything can throw, and ownership of them passes to the
 * `ActiveCall` the moment one exists; after that, teardown is what releases
 * them, exactly once. An earlier version retained the wire only at the very end,
 * so a failed join released a retain it never took and dropped the CHAT wire's
 * sockets for the whole app.
 */
async function connect(
  opts: ConnectOptions,
  tried: Set<string>,
): Promise<void> {
  const { community, channel } = opts;
  const room = channel.voice.room;

  // The heartbeat publishes through the wire's own sockets, so the call holds
  // the wire open for as long as it runs — a Concord window closing must not
  // silently stop us announcing ourselves.
  retainWire();
  // Listen BEFORE choosing a broker. Presence is the §5 rendezvous input and it
  // is ephemeral, so a client that has not been listening knows nothing and
  // heads for its own default — splitting away from a call already running
  // elsewhere. Opening the channel in Concord already holds this; opening the
  // call window straight after a reload does not.
  let call: ActiveCall | undefined;
  // Directives that arrive before the call object exists (while we listen and
  // mint) are held, and judged once a Roster is in hand.
  const early: VoiceDirective[] = [];
  const releasePresence = watchChannelVoice(community.relays, channel, {
    onFold: (fold) => {
      if (!call || active !== call) return;
      patch({ fold });
      syncKeys(call);
      applyModeration(call);
      answerNewcomers(call, fold);
      void maybeMigrate(call, fold);
    },
    onDirective: (directive) => {
      if (!call) {
        // Evict the oldest, never refuse the newest: a flood of junk before
        // the Roster reads must not crowd out a moderator's directive.
        early.push(directive);
        if (early.length > MAX_DIRECTIVES) early.shift();
        return;
      }
      if (active !== call) return;
      receiveDirective(call, directive);
    },
    // Our own reactions echo back through the same subscription and animate
    // identically, so there is no optimistic path to keep in step.
    onReaction: (reaction) => {
      if (!call || active !== call) return;
      floatReaction(reaction);
    },
  });
  let owned = true;

  try {
    if (currentFold(channel).present.length === 0) {
      await new Promise((r) => setTimeout(r, EMPTY_ROOM_LISTEN_MS));
    }
    const candidates = rendezvousCandidates(
      room.pk,
      currentFold(channel),
      preferredBrokers(),
    ).filter((origin) => !tried.has(origin));
    if (candidates.length === 0) {
      throw new Error("No voice broker left to try for this channel.");
    }

    // Probe first (§5), but never let a probe be the last word: a broker can
    // answer its capability endpoint and still refuse to mint, so the mint
    // itself falls through the remaining candidates.
    const reachable: string[] = [];
    for (const origin of candidates) {
      if (await probeAvBroker(origin)) reachable.push(origin);
    }
    const token = await fetchAvTokenFromAny(
      reachable.length > 0 ? reachable : candidates,
      room,
    );

    const keyProvider = new SenderKeyProvider();
    // A static URL, so the bundler can see the worker. A template literal here
    // builds in dev and silently fails to bundle for production.
    const worker = new Worker(
      new URL("livekit-client/e2ee-worker", import.meta.url),
      { type: "module" },
    );
    const options: RoomOptions = {
      adaptiveStream: true,
      dynacast: true,
      e2ee: { keyProvider, worker },
      audioCaptureDefaults: {
        ...(preferredMicId() ? { deviceId: preferredMicId() } : {}),
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      videoCaptureDefaults: {
        ...(preferredCameraId() ? { deviceId: preferredCameraId() } : {}),
        resolution: VideoPresets.h720.resolution,
      },
      publishDefaults: {
        videoSimulcastLayers: [
          VideoPresets.h180,
          VideoPresets.h360,
          VideoPresets.h720,
        ],
        screenShareEncoding: VideoPresets.h1080.encoding,
      },
    };
    const lkRoom = new Room(options);

    call = {
      community,
      channel,
      pubkey: opts.pubkey,
      signer: opts.signer,
      token,
      room: lkRoom,
      keyProvider,
      worker,
      releasePresence,
      releaseWindows: () => {},
      applied: new Map(),
      heldFold: currentFold(channel),
      connected: false,
      directives: [...(opts.directives ?? [])],
      unjudged: early.splice(0),
      triedBrokers: new Set([...tried, token.origin]),
      moving: false,
      wireHeld: true,
      torn: false,
    };
    active = call;
    setActiveRoom(lkRoom, () => leaveCall());
    owned = false;

    // Our own key first: E2EE is only enabled once we can encrypt, or the first
    // frames we publish go out under no key at all.
    await keyProvider.setSenderMaterial(
      voiceSenderKey(channel.voice.mediaKey, token.identity),
      token.identity,
    );
    call.applied.set(token.identity, "sender");

    const owner = call;
    // §7 ducking follows who is talking right now.
    lkRoom.on(RoomEvent.ActiveSpeakersChanged, () => applyVolumes());
    lkRoom.on(RoomEvent.ParticipantConnected, () => {
      syncKeys(owner);
      applyVolumes();
    });
    // Our own publish state can change without us asking: the browser's own
    // "Stop sharing" bar ends a screenshare, and a device can be unplugged
    // mid-call. Reading it back off LiveKit is what keeps the buttons honest —
    // otherwise the Monitor toggle stays lit over a share that ended, and
    // pressing it once only corrects the state.
    const followPublishing = () => {
      if (active === owner) patch(readPublishing());
    };
    lkRoom.on(RoomEvent.LocalTrackPublished, followPublishing);
    lkRoom.on(RoomEvent.LocalTrackUnpublished, followPublishing);
    lkRoom.on(RoomEvent.TrackMuted, followPublishing);
    lkRoom.on(RoomEvent.TrackUnmuted, followPublishing);
    lkRoom.on(RoomEvent.Disconnected, () => {
      // A disconnect we did not ask for. Nothing here retries: the SFU token is
      // single-use and re-minting would change our identity mid-call, which is
      // exactly what §4's verification rule reads as an impostor. A disconnect
      // DURING the connect handshake is left to the throw below, which cleans
      // up in one place.
      if (active === owner && !owner.moving && !owner.torn) {
        void leaveCall("The call disconnected.");
      }
    });

    // Moderation (§7) applies from the first frame we play: the Roster is read
    // BEFORE the SFU connect, re-read on every heartbeat and every directive,
    // and re-applied on a tick. The tick is owned by the call from here on, so
    // a teardown at any later await clears it.
    call.moderationTimer = setInterval(
      () => applyModeration(owner),
      MODERATION_TICK_MS,
    );
    await refreshModerationContext(call);
    await lkRoom.connect(token.url, token.token);
    await lkRoom.setE2EEEnabled(true);
    // Joined muted. A call that starts hot publishes a room before its member
    // has decided to speak in it.
    await lkRoom.localParticipant.setMicrophoneEnabled(false);

    call.releaseWindows = watchOwningWindow(call);

    patch({
      status: "connected",
      broker: token.origin,
      identity: token.identity,
      error: undefined,
      micEnabled: false,
      cameraEnabled: false,
      screenEnabled: false,
      fold: currentFold(channel),
      roomEpoch: store().get(callStateAtom).roomEpoch + 1,
    });
    syncKeys(call);
    call.connected = true;
    beat(call);
  } catch (error) {
    if (owned) {
      // Nothing took ownership: release exactly what this attempt acquired.
      releasePresence();
      releaseWire();
    } else if (call) {
      // A call object exists, so teardown owns both — and it is idempotent, so
      // a `Disconnected` handler that already ran costs nothing here.
      await teardown(call, { announceLeave: false });
    }
    throw error;
  }
}

/**
 * The presence already known for a channel, read from the shared memory rather
 * than from the call's own state.
 *
 * This is the §5 rendezvous input, and reading it off `callStateAtom` would make
 * it useless: that fold is only populated once a call is CONNECTED, so at join
 * time it is always empty and every join would head for our own default broker,
 * splitting away from a call armada started elsewhere. The presence service has
 * been watching this channel since the sidebar rendered it, and is what knows.
 */
function currentFold(channel: Channel): VoicePresenceFold {
  return voicePresenceOf(channel.current.group.pk);
}

/**
 * Give every participant their key (§3), and every UNVERIFIED one garbage.
 *
 * A member can copy another's SFU identity into their own `joined`; §4 says a
 * contested claim proves nothing about either author. Handing such an identity
 * random bytes means its tracks simply fail to decode — the §7 discipline, and
 * the only enforcement available when the SFU cannot be told anything.
 */
function syncKeys(call: ActiveCall): void {
  if (active !== call) return;
  const fold = currentFold(call.channel);
  const identities = new Set<string>([call.token.identity]);
  for (const p of call.room.remoteParticipants.values()) {
    identities.add(p.identity);
  }
  // Pre-warm from presence, so audio decodes from the first frame after a
  // track subscribes rather than after the next fold.
  for (const p of fold.present) identities.add(p.identity);

  for (const identity of identities) {
    const verified =
      identity === call.token.identity ||
      Boolean(verifiedAuthorOf(fold, identity));
    const want = verified ? "sender" : "blocked";
    if (call.applied.get(identity) === want) continue;
    call.applied.set(identity, want);
    const material = verified
      ? voiceSenderKey(call.channel.voice.mediaKey, identity)
      : random32();
    void call.keyProvider
      .setSenderMaterial(material, identity)
      .catch(() => undefined);
  }
}

/**
 * Move the call onto the channel as the store now folds it, and say whether
 * it may still announce there. The viewer's `syncCall` does this too, but only
 * while the community's window is open; a lock must reach a call either way.
 */
async function refreshView(call: ActiveCall): Promise<boolean> {
  let resolved: Channel | undefined;
  try {
    resolved = (await resolveChannel(call.community.idHex, call.channel.idHex))
      .channel;
  } catch {
    // Still catching up, or the list moved: keep the view held.
  }
  const next = nextCallView(call.channel, resolved);
  if (active === call) call.channel = next.channel;
  return next.announces;
}

/** Announce ourselves now, and schedule the next beat (§4). */
function beat(call: ActiveCall): void {
  if (active !== call) return;
  void refreshView(call).then((announces) => {
    if (active !== call) return;
    if (!announces) {
      if (!call.moving) void leaveCall(LOCKED_CALL_ERROR);
      return;
    }
    announce(call);
    void refreshModerationContext(call);
  });
  clearTimeout(call.heartbeat);
  call.heartbeat = setTimeout(() => beat(call), heartbeatDelayMs());
}

// ── Reader-side moderation (CORD-07 §7) ─────────────────────────────────────

/** How often standing moderation is re-applied: Timeouts end, stays change. */
const MODERATION_TICK_MS = 5_000;
/** Bound on directives held per call. Ephemeral, unstored member input. */
const MAX_DIRECTIVES = 256;

interface ModerationContext {
  folded: FoldedControl;
  timeouts: Map<string, MemberTimeout>;
  mayAct: (signer: string, target: string, bit: bigint) => boolean;
}

/**
 * Read the Roster as it stands now (and the Timeouts on the live Guestbook),
 * then judge anything that arrived before we had one. Never throws: a call is
 * never failed for want of a Roster — it just isn't moderated until one reads.
 */
async function refreshModerationContext(call: ActiveCall): Promise<void> {
  if (call.refreshing) {
    call.refreshAgain = true;
    return call.refreshing;
  }
  call.refreshing = readModerationContext(call).finally(() => {
    call.refreshing = undefined;
    if (call.refreshAgain && active === call) {
      call.refreshAgain = false;
      void refreshModerationContext(call);
    }
  });
  return call.refreshing;
}

async function readModerationContext(call: ActiveCall): Promise<void> {
  try {
    const { folded } = await resolveChannel(
      call.community.idHex,
      call.channel.idHex,
    );
    const timeouts = folded.rolesV2
      ? timeoutsOf(folded, await queryLiveGuestbook(call.community))
      : new Map<string, MemberTimeout>();
    if (active !== call) return;
    call.moderation = {
      folded,
      timeouts,
      mayAct: callDirectiveAuthority(folded),
    };
  } catch {
    if (active !== call) return;
  }
  if (call.moderation && call.unjudged.length > 0) {
    for (const d of call.unjudged.splice(0)) admit(call, d);
  }
  applyModeration(call);
}

/**
 * §7: judged on arrival by the Roster as it stands, never waiting on `vac`.
 * The Roster is re-read for it (the resolve is cached until a Control write
 * lands), so a moderator stripped a moment ago directs nobody; a burst shares
 * one read.
 */
function receiveDirective(call: ActiveCall, directive: VoiceDirective): void {
  call.unjudged.push(directive);
  if (call.unjudged.length > MAX_DIRECTIVES) call.unjudged.shift();
  if (call.refreshing) {
    call.refreshAgain = true;
    return;
  }
  void refreshModerationContext(call);
}

function admit(call: ActiveCall, directive: VoiceDirective): void {
  if (!call.moderation) return;
  if (!admitDirective(directive, call.moderation.mayAct)) return;
  call.directives.push(directive);
  if (call.directives.length > MAX_DIRECTIVES) {
    call.directives.splice(0, call.directives.length - MAX_DIRECTIVES);
  }
}

function sameMembers(a: ReadonlySet<string> | undefined, b: Set<string>) {
  return !!a && a.size === b.size && [...b].every((x) => a.has(x));
}

/**
 * Apply what §7 says right now: what we play and show of each member, and
 * what we do to ourselves when we are the target.
 */
function applyModeration(call: ActiveCall): void {
  if (active !== call) return;
  const ctx = call.moderation;
  const fold = currentFold(call.channel);
  const directives = foldDirectives(call.directives, staysOf(fold));
  const nowSecs = Math.floor(Date.now() / 1000);
  const memo = new Map<string, MemberMediaPolicy>();
  const policyOf = (author: string): MemberMediaPolicy => {
    let p = memo.get(author);
    if (!p) {
      p = memberMediaPolicy(
        ctx
          ? channelPermissionsOf(ctx.folded, call.channel.idHex, author)
          : undefined,
        ctx ? timeoutRunsAt(ctx.timeouts.get(author), nowSecs) : false,
        directiveStateOf(directives, author),
      );
      memo.set(author, p);
    }
    return p;
  };
  const self = policyOf(call.pubkey);
  const selfDirectives = directiveStateOf(directives, call.pubkey);
  const selfMuted = self.silenced;
  const selfDeafened = selfDirectives.deafened;
  const selfNoVideo = self.noVideo;
  setMediaPolicy({ policyOf, selfMuted, selfDeafened, selfNoVideo });

  const silenced = new Set<string>();
  const noVideo = new Set<string>();
  for (const p of fold.present) {
    if (policyOf(p.author).silenced) silenced.add(p.author);
    if (policyOf(p.author).noVideo) noVideo.add(p.author);
  }
  const prev = store().get(callStateAtom).moderation;
  if (
    !prev ||
    prev.selfMuted !== selfMuted ||
    prev.selfDeafened !== selfDeafened ||
    prev.selfNoVideo !== selfNoVideo ||
    !sameMembers(prev.silenced, silenced) ||
    !sameMembers(prev.noVideo, noVideo)
  ) {
    patch({
      moderation: { silenced, noVideo, selfMuted, selfDeafened, selfNoVideo },
    });
  }

  // When WE are the target, an honest client does it to itself (§7).
  const state = store().get(callStateAtom);
  if (selfMuted && state.micEnabled) void setMicEnabled(false);
  if (selfNoVideo && state.cameraEnabled) void setCameraEnabled(false);
  if (selfNoVideo && state.screenEnabled) void setScreenShareEnabled(false);
  const leave = selfDirectives.leave;
  if (leave && call.leftFor !== leave.ms && !call.moving) {
    call.leftFor = leave.ms;
    const to = leave.to ? ctx?.folded.channels.get(leave.to)?.name : undefined;
    void leaveCall(
      leave.verb === "move"
        ? `A moderator moved you${to ? ` to #${to}` : " to another channel"}. Join that channel's call to continue.`
        : "A moderator disconnected you from this call.",
      { keepTarget: true },
    );
  }
}

/**
 * §4: "A member in the call SHOULD answer a `joined` from an author it didn't
 * hold as present, or from one now on a new identity or endpoint, with its
 * own `joined` within a couple of seconds, jittered" — so a newcomer learns
 * the room without waiting out a heartbeat. The answer is an ordinary
 * heartbeat of ours, nothing more; a burst of newcomers shares one answer.
 */
function answerNewcomers(call: ActiveCall, fold: VoicePresenceFold): void {
  const prev = call.heldFold;
  call.heldFold = fold;
  if (call.answer !== undefined || call.moving || !call.connected) return;
  if (presenceNewcomers(prev, fold, call.pubkey).length === 0) return;
  call.answer = setTimeout(() => {
    call.answer = undefined;
    if (active !== call || call.moving || !call.connected) return;
    announce(call);
  }, newcomerAnswerDelayMs());
}

/** One heartbeat's publish. */
function announce(call: ActiveCall): void {
  void publishPresence({
    relays: call.community.relays,
    channel: call.channel,
    pubkey: call.pubkey,
    signer: call.signer,
    status: "joined",
    identity: call.token.identity,
    broker: call.token.origin,
    hand: store().get(callStateAtom).handRaised,
  }).catch(() => undefined);
}

/** §5 split healing: move to the origin the tie-break says the call is on. */
async function maybeMigrate(
  call: ActiveCall,
  fold: VoicePresenceFold,
): Promise<void> {
  if (active !== call || call.moving) return;
  const target = migrationTarget(
    call.channel.voice.room.pk,
    fold,
    call.token.origin,
    call.triedBrokers,
  );
  if (!target) return;
  call.moving = true;
  // Rejoin on the channel as it stands now, never the view captured at join:
  // a lock since then means there is no call to move to.
  if (!(await refreshView(call))) {
    call.moving = false;
    if (active === call) await leaveCall(LOCKED_CALL_ERROR);
    return;
  }
  if (active !== call) return;
  const tried = new Set(call.triedBrokers);
  const opts: ConnectOptions = {
    community: call.community,
    channel: call.channel,
    pubkey: call.pubkey,
    signer: call.signer,
    directives: call.directives,
  };
  await teardown(call, { announceLeave: true });
  // Say so: a migration rebuilds the room, and anything bound to the old one
  // has to know it is gone rather than reading a status that never changed.
  patch({ status: "joining" });
  try {
    await connect(opts, tried);
  } catch {
    // The winner would not have us. We are already out of the old room, so say
    // so rather than pretending to still be in it.
    patch({
      status: "failed",
      error: "Could not move to the broker this call is on.",
    });
  }
}

/**
 * Hang up when the owning WINDOW is gone — removed from state, not unmounted.
 *
 * `state.windows` is a flat record across every workspace, so this is one
 * membership test and is workspace-independent. Keying off unmount instead
 * would end the call on a workspace switch, which is the one thing a
 * module-level call exists to survive.
 */
function watchOwningWindow(call: ActiveCall): () => void {
  const windowId = store().get(callStateAtom).windowId;
  if (!windowId) return () => {};
  return store().sub(grimoireStateAtom, () => {
    if (active !== call) return;
    const state = store().get(grimoireStateAtom);
    if (!(windowId in state.windows)) void leaveCall();
  });
}

/** Raise or lower a hand — sticky state, carried on every heartbeat. */
export function setHandRaised(raised: boolean): void {
  if (!active) return;
  patch({ handRaised: raised });
  // Off-cycle, so others see it now rather than up to 30 seconds from now.
  beat(active);
}

/**
 * Float an emoji at everyone in the call.
 *
 * An Armada client extension rather than CORD-07, and a deliberately cheap one:
 * it rides an additive `react` tag on an off-cycle presence rumor, which doubles
 * as that member's heartbeat. So it spends no frozen kind, inherits presence's
 * blindness — no relay and no broker sees it — and a client that does not know
 * the tag round-trips it untouched.
 *
 * Fire-and-forget by design: the nonce makes each one fire exactly once at every
 * receiver, and nothing folds it into state. It is never retried, because an
 * emoji that arrives late is worse than one that never arrives.
 */
export function sendReaction(
  emoji: string,
  custom?: { shortcode: string; url: string },
): void {
  const call = active;
  if (!call) return;
  const nonce = crypto.randomUUID();
  // A custom emoji travels as the `:shortcode:` text plus its NIP-30 tag, which
  // is how every other Concord rumor spells one — so it renders as the image it
  // is, rather than as the colons somebody typed.
  const content = custom ? `:${custom.shortcode}:` : emoji;
  void publishPresence({
    relays: call.community.relays,
    channel: call.channel,
    pubkey: call.pubkey,
    signer: call.signer,
    status: "joined",
    identity: call.token.identity,
    broker: call.token.origin,
    hand: store().get(callStateAtom).handRaised,
    reaction: { emoji: content, nonce },
    ...(custom
      ? { emojiTags: [reactionEmojiTag(custom.shortcode, custom.url)] }
      : {}),
  }).catch(() => undefined);
  // It WAS a heartbeat, so the next one is due a full interval from now rather
  // than on the old schedule — otherwise a run of reactions publishes a beat
  // each, on top of the reactions themselves.
  clearTimeout(call.heartbeat);
  call.heartbeat = setTimeout(() => beat(call), heartbeatDelayMs());
}

/** Leave the call, best-effort announcing it (§4: a missed `left` heals). */
export async function leaveCall(
  error?: string,
  opts: { keepTarget?: boolean } = {},
): Promise<void> {
  const call = active;
  if (!call) {
    if (error) patch({ status: "failed", error });
    return;
  }
  await teardown(call, { announceLeave: true });
  // Teardown clears `active` before it announces the goodbye, and that announce
  // can take seconds — long enough for a new call to be joined and connected
  // underneath us. Writing IDLE then would report the live call as idle and,
  // worse, leave the room slot pointing at it with no state saying so.
  //
  // The test is the room SLOT, not this module's `active`: the newer call may
  // be a NIP-29 space, whose `active` lives in another module entirely. The
  // slot is the one thing both protocols write.
  if (activeRoom()) return;
  store().set(callStateAtom, {
    ...IDLE,
    roomEpoch: store().get(callStateAtom).roomEpoch + 1,
    ...(error !== undefined ? { status: "failed", error } : {}),
    // A moderator's move or disconnect (§7) says so in the call's own window,
    // which only shows an error for the call it names.
    ...(opts.keepTarget
      ? {
          protocol: "concord",
          communityIdHex: call.community.idHex,
          channelIdHex: call.channel.idHex,
          channelName: call.channel.name,
        }
      : {}),
  });
}

/**
 * Release everything one call holds, exactly once.
 *
 * The room is disconnected FIRST and the goodbye published after. Announcing
 * first means the microphone stays live while a signer decides whether to sign
 * — and on a bunker awaiting manual approval that is an open mic for as long as
 * the person takes. §4 is explicit that a missed `left` heals by staleness, so
 * the ordering costs nothing and the alternative costs privacy.
 */
async function teardown(
  call: ActiveCall,
  opts: { announceLeave: boolean },
): Promise<void> {
  if (call.torn) return;
  call.torn = true;
  if (active === call) active = undefined;
  clearTimeout(call.heartbeat);
  clearTimeout(call.answer);
  clearInterval(call.moderationTimer);
  call.releaseWindows();

  try {
    await call.room.disconnect();
  } catch {
    // Already gone.
  }
  call.room.removeAllListeners();
  call.worker.terminate();
  if (activeRoom() === call.room) setActiveRoom(undefined);

  if (opts.announceLeave) {
    await Promise.race([
      publishPresence({
        relays: call.community.relays,
        channel: call.channel,
        pubkey: call.pubkey,
        signer: call.signer,
        status: "left",
      }).catch(() => undefined),
      new Promise((r) => setTimeout(r, LEAVE_ANNOUNCE_MS)),
    ]);
  }

  call.releasePresence();
  if (call.wireHeld) {
    call.wireHeld = false;
    releaseWire();
  }
}

/**
 * §7, live: compare the call's join-time coordinates against the vault and the
 * Control fold, and stay, rejoin the rotated room, or hang up.
 *
 * Called by the viewer, which is what actually holds live community state.
 */
export async function syncCall(input: {
  listLoaded: boolean;
  community: Community | undefined;
  folded: Parameters<typeof decideCallSync>[0]["folded"];
  channels: readonly Channel[];
  selfBanned: boolean;
}): Promise<void> {
  const call = active;
  if (!call || call.moving) return;
  const decision = decideCallSync({
    snapshot: {
      channelIdHex: call.channel.idHex,
      epoch: call.channel.current.epoch,
      roomPk: call.channel.voice.room.pk,
    },
    ...input,
  });
  if (decision.action === "stay") {
    // Keep the call on the live view of its channel: the heartbeat, the
    // presence judge and a broker migration all read `call.channel`, and the
    // view captured at join goes stale when the Writers ledger moves.
    const live = liveCallChannel(call.channel, input.channels);
    if (!live) return;
    call.channel = live;
    if (!announcesPresenceAt(live)) await leaveCall(LOCKED_CALL_ERROR);
    return;
  }

  if (decision.action === "leave") {
    const why =
      decision.reason === "banned"
        ? "You were banned from this community."
        : decision.reason === "removed"
          ? "You are no longer a member of this community."
          : "This channel is gone.";
    await leaveCall(why);
    return;
  }

  // A rekey rolled the room out from under us. The rotation that severs a
  // removed member from chat has to move the call too, or everyone stays in the
  // room that member can still derive.
  call.moving = true;
  const opts: ConnectOptions = {
    community: decision.community,
    channel: decision.channel,
    pubkey: call.pubkey,
    signer: call.signer,
  };
  await teardown(call, { announceLeave: true });
  patch({
    status: "joining",
    protocol: "concord",
    channelIdHex: decision.channel.idHex,
  });
  try {
    await connect(opts, new Set());
  } catch (error) {
    // A rekey rejoin that fails late is stale for the same reason a join is.
    if (activeRoom()) return;
    patch({
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

// Re-exported so nothing has to know the split exists; the point of the state
// module is only to keep `livekit-client` out of chunks that merely display a
// call.
export {
  callReactionsAtom,
  callStateAtom,
  type CallState,
  type CallStatus,
} from "@/services/call-state";
