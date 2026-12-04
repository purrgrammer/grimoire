/**
 * CORD-03 §2 sealed private-channel metadata on a Community on Roles v2,
 * folded by `@applesauce/concord` with the channel keys grimoire holds.
 *
 * Seals are minted by hand from the spec: the plaintext object (with `prev`,
 * the hex of the edition's `ep`, and `creator`) is NIP-44 encrypted under the
 * conversation key of the channel's own message plane at the sealed epoch,
 * `group_key("concord/channel", channel_key, channel_id, channel_epoch)`.
 */

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { nip44 } from "nostr-tools";

import {
  _resetControlMemosForTests,
  foldControlState,
  openControlEditions,
  prepareControlFold,
} from "./control";
import { channelsView } from "./channels";
import { chatModerationOf } from "./chat";
import { bytesToHex, channelGroupKey, random32 } from "./derive";
import { Permissions } from "./roles";
import { _resetRolesV2ForTests, channelPermissionsOf } from "./roles-v2";
import type { OpenedEvent } from "./stream";
import type { Community, PrivateChannelKey } from "./types";
import {
  actor,
  EVERYONE_DEFAULTS,
  v2Community,
  type Actor,
  type V2Community,
} from "@/test/concord-roles-v2";

beforeAll(async () => {
  const c = v2Community();
  await prepareControlFold(openControlEditions(switched(c)), c.cid);
});

beforeEach(() => {
  _resetControlMemosForTests();
  _resetRolesV2ForTests();
});

/** The owner switches the Community to Roles v2 with the default bits. */
function switched(c: V2Community): OpenedEvent[] {
  return [
    c.edition({
      vsk: "13",
      eid: c.everyone,
      content: { permissions: EVERYONE_DEFAULTS.toString() },
      by: c.owner,
    }).event,
  ];
}

/** CORD-03 §2: `{private: true, epoch: "n", sealed}` under the channel key. */
function seal(
  channel: Uint8Array,
  key: Uint8Array,
  epoch: bigint,
  fields: Record<string, unknown>,
  prev: Uint8Array | undefined,
): { private: true; epoch: string; sealed: string } {
  const plaintext = JSON.stringify({
    ...fields,
    prev: prev ? bytesToHex(prev) : null,
  });
  const { convKey } = channelGroupKey(key, channel, epoch);
  return {
    private: true,
    epoch: epoch.toString(),
    sealed: nip44.v2.encrypt(plaintext, convKey),
  };
}

function communityOf(
  c: V2Community,
  privateChannels: PrivateChannelKey[],
): Community {
  return {
    id: c.cid,
    idHex: c.cidHex,
    owner: c.owner.pk,
    ownerSalt: random32(),
    root: c.root,
    rootEpoch: 0n,
    heldRoots: [{ epoch: 0n, key: c.root }],
    privateChannels,
    relays: ["wss://a.example"],
    name: "Test",
  };
}

function fold(community: Community, events: OpenedEvent[]) {
  return foldControlState(
    openControlEditions(events),
    community.id,
    community.owner,
    undefined,
    undefined,
    true,
    community,
  );
}

/** A Private Channel created sealed at channel epoch 1 by `by`. */
function sealedChannel(c: V2Community, by: Actor = c.owner) {
  const channel = random32();
  const key = random32();
  const first = c.edition({
    vsk: "2",
    eid: channel,
    content: seal(
      channel,
      key,
      1n,
      { name: "mods", creator: by.pk },
      undefined,
    ),
    by: c.owner,
  });
  const held: PrivateChannelKey = {
    id: channel,
    key,
    epoch: 1n,
    name: "invite-name",
  };
  return { channel, key, first, held, idHex: bytesToHex(channel) };
}

describe("sealed private-channel metadata (CORD-03 §2)", () => {
  it("opens a sealed definition with the held channel key", () => {
    const c = v2Community();
    const s = sealedChannel(c);
    const community = communityOf(c, [s.held]);
    const folded = fold(community, [...switched(c), s.first.event]);
    const def = folded.channels.get(s.idHex);
    expect(def?.isPrivate).toBe(true);
    expect(def?.name).toBe("mods");
    expect(channelsView(community, folded).map((ch) => ch.name)).toEqual([
      "mods",
    ]);
  });

  it("applies a sealed rename, and refuses one replayed under another predecessor", () => {
    const c = v2Community();
    const s = sealedChannel(c);
    const community = communityOf(c, [s.held]);
    const renamed = c.edition({
      vsk: "2",
      eid: s.channel,
      version: 2n,
      prev: s.first.hash,
      content: seal(s.channel, s.key, 1n, { name: "staff" }, s.first.hash),
      by: c.owner,
    });
    expect(
      fold(community, [
        ...switched(c),
        s.first.event,
        renamed.event,
      ]).channels.get(s.idHex)?.name,
    ).toBe("staff");

    _resetControlMemosForTests();
    _resetRolesV2ForTests();
    // The first edition's ciphertext (inner `prev: null`) re-published as
    // version 2: the inner `prev` no longer matches the signed `ep`.
    const replay = c.edition({
      vsk: "2",
      eid: s.channel,
      version: 2n,
      prev: s.first.hash,
      content: s.first.event.content,
      by: c.owner,
    });
    const folded = fold(community, [
      ...switched(c),
      s.first.event,
      replay.event,
    ]);
    expect(folded.channels.get(s.idHex)?.name).toBe("");
    // Still private, and still listed under the name this client was given.
    expect(channelsView(community, folded).map((ch) => ch.name)).toEqual([
      "invite-name",
    ]);
  });

  it("re-folds when a held key is replaced at the same epoch", () => {
    const c = v2Community();
    const s = sealedChannel(c);
    const events = [...switched(c), s.first.event];
    // A wrong key first (say a bad invite), then the right one at epoch 1.
    const wrong = communityOf(c, [{ ...s.held, key: random32() }]);
    expect(fold(wrong, events).channels.get(s.idHex)?.name).toBe("");
    const right = communityOf(c, [s.held]);
    expect(fold(right, events).channels.get(s.idHex)?.name).toBe("mods");
  });

  it("lists a seal at an epoch it doesn't hold under the held name", () => {
    const c = v2Community();
    const s = sealedChannel(c);
    const newer = random32();
    const resealed = c.edition({
      vsk: "2",
      eid: s.channel,
      version: 2n,
      prev: s.first.hash,
      content: seal(s.channel, newer, 2n, { name: "staff" }, s.first.hash),
      by: c.owner,
    });
    const community = communityOf(c, [s.held]);
    const folded = fold(community, [
      ...switched(c),
      s.first.event,
      resealed.event,
    ]);
    expect(channelsView(community, folded).map((ch) => ch.name)).toEqual([
      "invite-name",
    ]);
  });

  it("stops rendering a deleted sealed channel, even with its key held", () => {
    const c = v2Community();
    const s = sealedChannel(c);
    const community = communityOf(c, [s.held]);
    const tombstone = c.edition({
      vsk: "2",
      eid: s.channel,
      version: 2n,
      prev: s.first.hash,
      content: { ...JSON.parse(s.first.event.content), deleted: true },
      by: c.owner,
    });
    const folded = fold(community, [
      ...switched(c),
      s.first.event,
      tombstone.event,
    ]);
    expect(folded.channels.get(s.idHex)?.deleted).toBe(true);
    expect(channelsView(community, folded)).toEqual([]);
  });

  it("takes a public channel that turned sealed as private and keyless", () => {
    const c = v2Community();
    const channel = random32();
    const idHex = bytesToHex(channel);
    const first = c.edition({
      vsk: "2",
      eid: channel,
      content: { name: "general", private: false },
      by: c.owner,
    });
    const community = communityOf(c, []);
    const before = fold(community, [...switched(c), first.event]);
    expect(channelsView(community, before).map((ch) => ch.idHex)).toEqual([
      idHex,
    ]);

    _resetControlMemosForTests();
    const key = random32();
    const converted = c.edition({
      vsk: "2",
      eid: channel,
      version: 2n,
      prev: first.hash,
      content: seal(
        channel,
        key,
        1n,
        { name: "general", public_until: 1_700_000_000_000 },
        first.hash,
      ),
      by: c.owner,
    });
    const events = [...switched(c), first.event, converted.event];
    // Keyless: no longer listed, so nothing is posted to the root plane.
    const after = fold(community, events);
    expect(after.channels.get(idHex)?.isPrivate).toBe(true);
    expect(channelsView(community, after)).toEqual([]);

    // Once the key arrives the channel reads and writes its own plane.
    _resetControlMemosForTests();
    const keyed = communityOf(c, [{ id: channel, key, epoch: 1n, name: "" }]);
    const view = channelsView(keyed, fold(keyed, events));
    expect(view.map((ch) => [ch.name, ch.isPrivate])).toEqual([
      ["general", true],
    ]);
    expect(view[0].current.group.pk).toBe(channelGroupKey(key, channel, 1n).pk);
  });
});

describe("permissions in an opened Private Channel (CORD-04 §8)", () => {
  /** A sealed channel created by an admin holding MANAGE_CHANNELS. */
  function withAdminCreator(c: V2Community) {
    const admin = actor();
    const adminRole = random32();
    const role = c.edition({
      vsk: "13",
      eid: adminRole,
      content: {
        role_id: bytesToHex(adminRole),
        name: "Admins",
        rank: "A",
        permissions: Permissions.MANAGE_CHANNELS.toString(),
        color: 0,
      },
      by: c.owner,
    }).event;
    const grant = c.edition({
      vsk: "3",
      eid: c.grantEid(admin.pk),
      content: { member: admin.pk, role_ids: [bytesToHex(adminRole)] },
      by: c.owner,
    }).event;
    const s = sealedChannel(c, admin);
    return { admin, s, events: [...switched(c), role, grant, s.first.event] };
  }

  it("lets the sealed creator view and post, and collapses a keyholder who can't", () => {
    const c = v2Community();
    const { admin, s, events } = withAdminCreator(c);
    const folded = fold(communityOf(c, [s.held]), events);
    const view = (m: string) =>
      channelPermissionsOf(folded, s.idHex, m)! & Permissions.VIEW_CHANNEL;
    expect(view(admin.pk)).toBe(Permissions.VIEW_CHANNEL);
    // A member holding the key but not entitled (say, before a rekey cuts
    // them) resolves to no channel bits here.
    const stray = actor().pk;
    const channelBits =
      Permissions.VIEW_CHANNEL |
      Permissions.SEND_MESSAGES |
      Permissions.ADD_REACTIONS;
    expect(channelPermissionsOf(folded, s.idHex, stray)! & channelBits).toBe(
      0n,
    );
    const m = chatModerationOf(folded, c.cid, s.idHex);
    expect(m.canPost?.(admin.pk)).toBe(true);
    expect(m.canPost?.(stray)).toBe(false);
    expect(m.canReact?.(stray)).toBe(false);
  });

  it("judges nothing when the seal can't be opened", () => {
    const c = v2Community();
    const { s, events } = withAdminCreator(c);
    const folded = fold(communityOf(c, []), events);
    expect(channelPermissionsOf(folded, s.idHex, actor().pk)).toBeUndefined();
    const m = chatModerationOf(folded, c.cid, s.idHex);
    expect(m.canPost).toBeUndefined();
    expect(m.canReact?.(actor().pk) ?? true).toBe(true);
  });
});
