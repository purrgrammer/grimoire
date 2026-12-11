/**
 * Reader-side call moderation, CORD-07 §7 — pure decisions, no I/O.
 *
 * Grimoire is a reader here and never a moderator: it sends no directive and
 * offers no moderation UI. What §7 asks of EVERY receiver it does:
 *
 * - **Permissions in a call.** It plays no audio from a member lacking SPEAK,
 *   shows no video or screen from one lacking VIDEO, and ducks other speakers
 *   while one holding PRIORITY_SPEAKER talks. A member under a running Timeout
 *   (CORD-04 §8) can't speak or show video. All judged by the Channel's
 *   resolved permissions (CORD-04 §8) as the Roster stands now.
 * - **Directives.** A kind-23314 ephemeral rumor on the Channel's plane:
 *   `p` (target), `do` (verb), `to` (a move's destination), `vac`. Judged on
 *   arrival by the Roster as it stands — never waiting on the `vac` — and
 *   honored while the target stays in the call. When WE are the target, this
 *   client mutes, deafens or leaves itself; for anyone else it decides what
 *   we play.
 */

import { KIND_VOICE_DIRECTIVE } from "@/lib/concord/kinds";
import { Permissions } from "@/lib/concord/roles";
import type { OpenedEvent } from "@/lib/concord/stream";
import { presenceInWindow } from "@/lib/concord/voice";

export type DirectiveVerb =
  "mute" | "unmute" | "deafen" | "undeafen" | "move" | "disconnect";

const VERBS = new Set<DirectiveVerb>([
  "mute",
  "unmute",
  "deafen",
  "undeafen",
  "move",
  "disconnect",
]);

/** "each pair takes one bit" (§7). */
export const DIRECTIVE_BIT: Record<DirectiveVerb, bigint> = {
  mute: Permissions.MUTE_MEMBERS,
  unmute: Permissions.MUTE_MEMBERS,
  deafen: Permissions.DEAFEN_MEMBERS,
  undeafen: Permissions.DEAFEN_MEMBERS,
  move: Permissions.MOVE_MEMBERS,
  disconnect: Permissions.MOVE_MEMBERS,
};

/** One directive, as parsed and stamped on arrival. */
export interface VoiceDirective {
  /** The signer — the rumor's author. */
  author: string;
  /** `p`: the target member, lowercase hex. */
  target: string;
  verb: DirectiveVerb;
  /** `to`: a move's destination Channel id, lowercase hex. */
  to?: string;
  /** Millisecond basis (CORD-02 §4). */
  ms: number;
  /** When it reached us, on our clock. */
  arrived: number;
  rumorId: string;
}

const HEX64 = /^[0-9a-f]{64}$/i;

/**
 * Parse an opened kind-23314 rumor, or null when §7 drops it: "A directive
 * carrying `p`, `do` or `to` twice, or a move without `to`, is dropped."
 * The channel/epoch binding is the caller's job, as for every Chat rumor.
 */
export function parseDirective(
  opened: OpenedEvent,
  arrived: number = Date.now(),
): VoiceDirective | null {
  if (opened.kind !== KIND_VOICE_DIRECTIVE) return null;
  const all = (name: string) => opened.tags.filter((t) => t[0] === name);
  const p = all("p");
  const verbs = all("do");
  const to = all("to");
  if (p.length !== 1 || verbs.length !== 1 || to.length > 1) return null;
  const target = p[0][1];
  const verb = verbs[0][1] as DirectiveVerb;
  if (typeof target !== "string" || !HEX64.test(target)) return null;
  if (!VERBS.has(verb)) return null;
  let dest: string | undefined;
  if (to.length === 1) {
    if (typeof to[0][1] !== "string" || !HEX64.test(to[0][1])) return null;
    dest = to[0][1].toLowerCase();
  }
  if (verb === "move" && !dest) return null;
  return {
    author: opened.author,
    target: target.toLowerCase(),
    verb,
    ...(verb === "move" && dest ? { to: dest } : {}),
    ms: opened.ms,
    arrived,
    rumorId: opened.rumorId,
  };
}

/**
 * Whether a directive is admitted on arrival (§7): inside the presence clock
 * window (≤60s ahead, ≤5 min behind our clock) and signed by someone the
 * Roster, as it stands, lets act on the target with the verb's bit.
 * `mayAct(signer, target, bit)` is "holds that bit server-wide and strictly
 * outranks the target".
 */
export function admitDirective(
  d: VoiceDirective,
  mayAct: (signer: string, target: string, bit: bigint) => boolean,
): boolean {
  if (!presenceInWindow(d.ms, d.arrived)) return false;
  return mayAct(d.author, d.target, DIRECTIVE_BIT[d.verb]);
}

/** How far a directive may predate the target's current stay (§7). */
export const DIRECTIVE_STAY_SLACK_MS = 10_000;

/** What the standing directives say about one target in their current stay. */
export interface DirectiveState {
  muted: boolean;
  deafened: boolean;
  /** The newest move/disconnect of this stay, if any. */
  leave?: { verb: "move" | "disconnect"; to?: string; ms: number };
}

const NONE: DirectiveState = { muted: false, deafened: false };

/**
 * Per target, the standing directives (§7):
 *
 * - only those dated no more than 10s before the start of the target's
 *   CURRENT stay count (`stays`: target → stay start, the earlier of its
 *   `joined`'s date and when we first heard it), so a re-wrapped old mute
 *   can't follow its target into a later stay; a target not in the call has
 *   no stay and nothing stands;
 * - per pair, the newest by ms decides, "a tie keeping them muted or
 *   deafened";
 * - deafened implies muted ("A deafened one … is muted too").
 */
export function foldDirectives(
  directives: readonly VoiceDirective[],
  stays: ReadonlyMap<string, number>,
): Map<string, DirectiveState> {
  type Pick = { on: boolean; ms: number };
  const mute = new Map<string, Pick>();
  const deaf = new Map<string, Pick>();
  const leave = new Map<string, NonNullable<DirectiveState["leave"]>>();
  const pick = (
    map: Map<string, Pick>,
    target: string,
    on: boolean,
    ms: number,
  ) => {
    const prev = map.get(target);
    if (!prev || ms > prev.ms || (ms === prev.ms && on)) {
      map.set(target, { on, ms });
    }
  };
  for (const d of directives) {
    const since = stays.get(d.target);
    if (since === undefined) continue;
    if (d.ms < since - DIRECTIVE_STAY_SLACK_MS) continue;
    switch (d.verb) {
      case "mute":
      case "unmute":
        pick(mute, d.target, d.verb === "mute", d.ms);
        break;
      case "deafen":
      case "undeafen":
        pick(deaf, d.target, d.verb === "deafen", d.ms);
        break;
      case "move":
      case "disconnect": {
        const prev = leave.get(d.target);
        // A disconnect wins a tie with a move: it asks less of the target.
        if (
          !prev ||
          d.ms > prev.ms ||
          (d.ms === prev.ms && d.verb === "disconnect")
        ) {
          leave.set(d.target, {
            verb: d.verb,
            ...(d.to ? { to: d.to } : {}),
            ms: d.ms,
          });
        }
        break;
      }
    }
  }
  const out = new Map<string, DirectiveState>();
  for (const target of new Set([
    ...mute.keys(),
    ...deaf.keys(),
    ...leave.keys(),
  ])) {
    const deafened = deaf.get(target)?.on ?? false;
    const muted = deafened || (mute.get(target)?.on ?? false);
    const l = leave.get(target);
    out.set(target, { muted, deafened, ...(l ? { leave: l } : {}) });
  }
  return out;
}

export function directiveStateOf(
  folded: ReadonlyMap<string, DirectiveState>,
  target: string,
): DirectiveState {
  return folded.get(target) ?? NONE;
}

/** What this client does with one member's media (§7). */
export interface MemberMediaPolicy {
  /** Play none of their audio (mic and screen audio). */
  silenced: boolean;
  /** Show none of their video (camera and screen). */
  noVideo: boolean;
  /** Holds PRIORITY_SPEAKER in this Channel: ducks others while talking. */
  priority: boolean;
}

/**
 * One member's media policy: from their resolved Channel permissions
 * (`perms`, undefined when the fold can't say — never a deny), whether a
 * Timeout of theirs runs now, and the directives standing on them.
 */
export function memberMediaPolicy(
  perms: bigint | undefined,
  timedOut: boolean,
  directives: DirectiveState,
): MemberMediaPolicy {
  const lacks = (bit: bigint) => perms !== undefined && (perms & bit) === 0n;
  return {
    silenced: timedOut || directives.muted || lacks(Permissions.SPEAK),
    noVideo: timedOut || lacks(Permissions.VIDEO),
    priority:
      perms !== undefined && (perms & Permissions.PRIORITY_SPEAKER) !== 0n,
  };
}

/** How far others are turned down while a priority speaker talks. */
export const PRIORITY_DUCK = 0.25;

/**
 * The volume to play one member at (§7): 0 when silenced or when WE are
 * deafened; their chosen volume otherwise, ducked while someone else holding
 * PRIORITY_SPEAKER is speaking.
 */
export function playbackVolume(opts: {
  chosen: number;
  policy: MemberMediaPolicy | undefined;
  selfDeafened: boolean;
  /** Whether a priority speaker other than this member is talking now. */
  priorityTalking: boolean;
}): number {
  if (opts.selfDeafened || opts.policy?.silenced) return 0;
  if (opts.priorityTalking && !opts.policy?.priority) {
    return opts.chosen * PRIORITY_DUCK;
  }
  return opts.chosen;
}
