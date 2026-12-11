/**
 * What the room plays under CORD-07 §7 reader-side moderation: silenced
 * members at 0 (mic and screen audio), a screen's audio gone with its VIDEO,
 * others ducked while a priority speaker talks, nothing at all when we are
 * deafened, and our own mic/camera refused while we may not use them.
 */

import { getDefaultStore } from "jotai";
import { Track, type Room } from "livekit-client";
import { afterEach, describe, expect, it, vi } from "vitest";

// The noise-suppression worklet needs a browser audio graph; nothing here
// publishes audio.
vi.mock("@/services/concord-rnnoise", () => ({
  syncRnnoise: async () => undefined,
}));

import { PRIORITY_DUCK } from "@/lib/concord/call-moderation";
import { callStateAtom, IDLE } from "@/services/call-state";
import {
  applyVolumes,
  setActiveRoom,
  setMediaPolicy,
  setMicEnabled,
  setCameraEnabled,
} from "@/services/call-room";

const PRIO = "1".repeat(64);
const PLAIN = "2".repeat(64);
const MUTED = "3".repeat(64);

function participant(identity: string) {
  const volumes = new Map<string, number>();
  return {
    identity,
    volumes,
    setVolume(v: number, source: string = Track.Source.Microphone) {
      volumes.set(source, v);
    },
  };
}

function fakeRoom() {
  const parts = [
    participant("PA-prio"),
    participant("PA-plain"),
    participant("PA-muted"),
  ];
  const local = {
    identity: "PA-me",
    isMicrophoneEnabled: false,
    isCameraEnabled: false,
    isScreenShareEnabled: false,
    calls: [] as string[],
    async setMicrophoneEnabled(on: boolean) {
      this.calls.push(`mic:${on}`);
      this.isMicrophoneEnabled = on;
    },
    async setCameraEnabled(on: boolean) {
      this.calls.push(`camera:${on}`);
      this.isCameraEnabled = on;
    },
    getTrackPublication: () => undefined,
  };
  const room = {
    remoteParticipants: new Map(parts.map((p) => [p.identity, p])),
    activeSpeakers: [] as unknown[],
    localParticipant: local,
  };
  getDefaultStore().set(callStateAtom, {
    ...IDLE,
    fold: {
      present: [],
      claims: new Map([
        ["PA-prio", [PRIO]],
        ["PA-plain", [PLAIN]],
        ["PA-muted", [MUTED]],
      ]),
    },
  });
  setActiveRoom(room as unknown as Room, async () => {});
  return { room, parts, local };
}

const policy = {
  [PRIO]: { silenced: false, noVideo: false, priority: true },
  [PLAIN]: { silenced: false, noVideo: true, priority: false },
  [MUTED]: { silenced: true, noVideo: false, priority: false },
} as const;

afterEach(() => {
  setActiveRoom(undefined);
  getDefaultStore().set(callStateAtom, IDLE);
});

describe("applyVolumes under §7", () => {
  it("silences a muted member's mic and screen audio, and a no-VIDEO member's screen audio", () => {
    const { parts } = fakeRoom();
    setMediaPolicy({
      policyOf: (a) => policy[a as keyof typeof policy],
      selfDeafened: false,
      selfMuted: false,
      selfNoVideo: false,
    });
    const [prio, plain, muted] = parts;
    expect(muted.volumes.get(Track.Source.Microphone)).toBe(0);
    expect(muted.volumes.get(Track.Source.ScreenShareAudio)).toBe(0);
    expect(plain.volumes.get(Track.Source.Microphone)).toBe(1);
    expect(plain.volumes.get(Track.Source.ScreenShareAudio)).toBe(0);
    expect(prio.volumes.get(Track.Source.Microphone)).toBe(1);
  });

  it("ducks the others while a priority speaker talks", () => {
    const { room, parts } = fakeRoom();
    setMediaPolicy({
      policyOf: (a) => policy[a as keyof typeof policy],
      selfDeafened: false,
      selfMuted: false,
      selfNoVideo: false,
    });
    room.activeSpeakers = [parts[0]];
    applyVolumes();
    expect(parts[0].volumes.get(Track.Source.Microphone)).toBe(1);
    expect(parts[1].volumes.get(Track.Source.Microphone)).toBe(PRIORITY_DUCK);
    room.activeSpeakers = [];
    applyVolumes();
    expect(parts[1].volumes.get(Track.Source.Microphone)).toBe(1);
  });

  it("plays nothing when we are deafened", () => {
    const { parts } = fakeRoom();
    setMediaPolicy({
      policyOf: (a) => policy[a as keyof typeof policy],
      selfDeafened: true,
      selfMuted: true,
      selfNoVideo: false,
    });
    for (const p of parts) {
      expect(p.volumes.get(Track.Source.Microphone)).toBe(0);
    }
  });

  it("plays as chosen with no policy installed (a NIP-29 space)", () => {
    const { parts } = fakeRoom();
    setMediaPolicy(undefined);
    for (const p of parts) {
      expect(p.volumes.get(Track.Source.Microphone)).toBe(1);
    }
  });
});

describe("our own publishing under §7", () => {
  it("refuses to turn the mic on while we may not speak, and allows turning it off", async () => {
    const { local } = fakeRoom();
    setMediaPolicy({
      policyOf: () => undefined,
      selfDeafened: false,
      selfMuted: true,
      selfNoVideo: true,
    });
    await setMicEnabled(true);
    expect(getDefaultStore().get(callStateAtom).error).toMatch(/can't speak/);
    await setCameraEnabled(true);
    expect(getDefaultStore().get(callStateAtom).error).toMatch(/video/);
    expect(local.calls).toEqual([]);
    await setMicEnabled(false);
    expect(local.calls).toEqual(["mic:false"]);
  });
});
