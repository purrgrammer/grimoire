/**
 * A dissolved Community halts (CORD-02 §9): "On sight, a client seals the
 * Community: read-only, subscriptions halted, held keys still open history but
 * nothing new is honored."
 *
 * Each case below is one place that used to keep talking to relays, or keep
 * honoring writes, after the grave was recorded.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RelayPool } from "applesauce-relay";

import { buildWireInputs } from "@/hooks/useConcordWire";
import {
  bytesToHex,
  channelGroupKey,
  dissolvedGroupKey,
  random32,
} from "@/lib/concord/derive";
import type { FoldedControl } from "@/lib/concord/control";
import type { Channel, Community } from "@/lib/concord/types";
import { controlScope, onWireScopes } from "@/lib/concord/wire-bus";
import { syncChannel } from "@/services/concord-channel-sync";
import {
  _resetStreamAuthRegistry,
  streamPubkeysForRelay,
} from "@/lib/concord/stream-auth";
import {
  _resetDissolutionForTests,
  resetDissolutionMemory,
  syncDissolved,
} from "@/services/concord-dissolution";
import { syncRoster } from "@/services/concord-members";
import { syncCommunityState } from "@/services/concord-state";
import db from "@/services/db";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import { buildRumor, sealRumor, wrapSeal } from "@/lib/concord/stream";
import {
  KIND_CONTROL,
  KIND_SEAL_PLAINTEXT,
  VSK_DISSOLVED,
} from "@/lib/concord/kinds";

let relay: MockRelay | undefined;
let pool: RelayPool | undefined;

const ownerSk = generateSecretKey();
const owner = getPublicKey(ownerSk);

function communityOf(relays: string[]): Community {
  const id = random32();
  return {
    id,
    idHex: bytesToHex(id),
    owner,
    ownerSalt: random32(),
    root: random32(),
    rootEpoch: 0n,
    heldRoots: [{ epoch: 0n, key: random32() }],
    privateChannels: [],
    relays,
    name: "Test",
  };
}

function channelOf(): Channel {
  const id = random32();
  const group = channelGroupKey(random32(), id, 0);
  return {
    id,
    idHex: bytesToHex(id),
    name: "general",
    isPrivate: false,
    repositories: [],
    streams: [{ epoch: 0n, group }],
    current: { epoch: 0n, group },
  } as unknown as Channel;
}

const GRAVE_MS = 1_700_000_000_123;

/** Record the grave the way a probe does, without one. */
async function bury(community: Community, ms = GRAVE_MS): Promise<void> {
  await db.concordKv.put({
    key: `concord-dissolved:${community.idHex}`,
    value: ms,
  });
  resetDissolutionMemory();
}

beforeEach(async () => {
  await _resetDissolutionForTests();
});

afterEach(async () => {
  pool?.close?.();
  pool = undefined;
  await relay?.close();
  relay = undefined;
  await _resetDissolutionForTests();
});

describe("a dissolved Community subscribes to nothing (CORD-02 §9)", () => {
  it("leaves the wire: no control plane, no channels", async () => {
    const alive = communityOf(["wss://relay.example"]);
    const dead = communityOf(["wss://relay.example"]);
    await bury(dead);

    const inputs = await buildWireInputs([alive, dead]);
    expect(inputs.control.map((c) => c.idHex)).toEqual([alive.idHex]);
    expect(inputs.channels.some((c) => c.communityIdHex === dead.idHex)).toBe(
      false,
    );
  });

  it("rings its control scope when the grave is first seen, so the wire rebuilds without it", async () => {
    const community = communityOf([]);
    const group = dissolvedGroupKey(community.id);
    const rumor = buildRumor({
      kind: KIND_CONTROL,
      content: "",
      tags: [
        ["vsk", VSK_DISSOLVED],
        ["eid", community.idHex],
      ],
      pubkey: owner,
      ms: 7_000,
    });
    const seal = await sealRumor(rumor, KIND_SEAL_PLAINTEXT, group, {
      signEvent: async (t) => finalizeEvent(t, ownerSk),
    });
    relay = await startMockRelay({
      kind: "normal",
      events: [wrapSeal(seal, group)],
    });
    pool = new RelayPool();
    community.relays = [relay.url];

    const rings: string[] = [];
    const off = onWireScopes((scopes) => rings.push(...scopes));
    try {
      expect(await syncDissolved(community, { pool })).toBeDefined();
      await new Promise((r) => setTimeout(r, 120));
      expect(rings).toContain(controlScope(community.idHex));
    } finally {
      off();
    }
  });

  it("sweeps no Control plane: the fold reads the store", async () => {
    relay = await startMockRelay({ kind: "normal" });
    const community = communityOf([relay.url]);
    await bury(community);

    await syncCommunityState(community).catch(() => undefined);
    expect(relay.reqCount()).toBe(0);
  });

  it("sweeps no Guestbook", async () => {
    relay = await startMockRelay({ kind: "normal" });
    const community = communityOf([relay.url]);
    await bury(community);

    expect(await syncRoster(community, {} as FoldedControl)).toBeUndefined();
    expect(relay.reqCount()).toBe(0);
  });

  it("still registers its stream keys, so a history page can answer a NIP-42 challenge after a relaunch", async () => {
    _resetStreamAuthRegistry();
    const dead = communityOf(["wss://relay.example"]);
    await bury(dead);

    await buildWireInputs([dead]);
    expect(streamPubkeysForRelay("wss://relay.example").length).toBeGreaterThan(
      0,
    );
  });

  it("pages history without a ceiling at the grave, so a self-delete wrapped after it still arrives", async () => {
    relay = await startMockRelay({ kind: "normal" });
    pool = new RelayPool();
    const community = communityOf([relay.url]);
    await bury(community);

    await syncChannel(community, channelOf(), { pool });
    const filters = relay.reqFilters();
    expect(filters.length).toBeGreaterThan(0);
    for (const f of filters) expect(f.until).toBeUndefined();
  });
});
