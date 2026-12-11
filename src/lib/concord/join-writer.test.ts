import { describe, expect, it } from "vitest";

import {
  canonicalSnapshotBytes,
  mergeCommunityLists,
  parseCommunityList,
  rehydrateCommunity,
  type CommunityList,
  type CommunityListEntry,
  type JoinMaterial,
} from "./community-list";
import { bytesToHex, communityIdOf, hex32, random32 } from "./derive";
import type { InviteBundle } from "./invite";
import {
  entryFromBundle,
  INVITE_LABEL_MAX_BYTES,
  inviteLabel,
  joinTags,
  reviseEntry,
  serializeCommunityList,
} from "./join";

/** A channels entry as the wire allows it: the named fields plus anything. */
type Channel = JoinMaterial["channels"][number] & Record<string, unknown>;

const OWNER = bytesToHex(random32());
const SALT = random32();

function bundleOf(over: Partial<InviteBundle> = {}): InviteBundle {
  return {
    community_id: bytesToHex(communityIdOf(hex32(OWNER), SALT)),
    owner: OWNER,
    owner_salt: bytesToHex(SALT),
    community_root: bytesToHex(random32()),
    root_epoch: 0,
    channels: [],
    relays: ["wss://community.example"],
    name: "Test",
    ...over,
  };
}

const chan = (id: string, epoch = 0, name = "c") => ({
  id,
  key: bytesToHex(random32()),
  epoch,
  name,
});

/** 32 bytes of hex as the unpadded base64url a fragment is written in. */
function b64(hex: string): string {
  return btoa(String.fromCharCode(...hex32(hex)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const fragment = (list: CommunityList) =>
  JSON.parse(serializeCommunityList(list, "base64url")) as {
    entries: Array<Record<string, unknown>>;
    tombstones: Array<Record<string, unknown>>;
  };
const legacy = (list: CommunityList) =>
  JSON.parse(serializeCommunityList(list, "hex")) as {
    entries: Array<Record<string, unknown>>;
  };

describe("the invite label cap (CORD-05 §1)", () => {
  const atCap = "x".repeat(INVITE_LABEL_MAX_BYTES);
  // 22 three-byte characters: 22 code units, 66 bytes — the cap is in BYTES.
  const overInBytes = "€".repeat(22);

  it("keeps a label at the cap and reads a longer one as absent", () => {
    expect(inviteLabel(bundleOf({ label: atCap }))).toBe(atCap);
    expect(inviteLabel(bundleOf({ label: atCap + "x" }))).toBeUndefined();
    expect(inviteLabel(bundleOf({ label: overInBytes }))).toBeUndefined();
    expect(inviteLabel(bundleOf({ label: "" }))).toBeUndefined();
    expect(inviteLabel(bundleOf())).toBeUndefined();
  });

  it("records no invite_ref for a label over the cap", () => {
    expect(entryFromBundle(bundleOf({ label: atCap })).invite_ref).toBe(atCap);
    expect(
      entryFromBundle(bundleOf({ label: overInBytes })).invite_ref,
    ).toBeUndefined();
  });

  it("echoes a label over the cap as absent in the Join, keeping three elements", () => {
    const creator = "ab".repeat(32);
    expect(
      joinTags(bundleOf({ creator_npub: creator, label: overInBytes })),
    ).toEqual([["invite", creator, ""]]);
    expect(joinTags(bundleOf({ creator_npub: creator, label: atCap }))).toEqual(
      [["invite", creator, atCap]],
    );
  });
});

describe("serializeCommunityList — the §8 writer MUSTs for a fragment", () => {
  it("omits the embedded snapshots' community_id and a seed equal to current", () => {
    const entry = entryFromBundle(bundleOf());
    const written = fragment({ entries: [entry], tombstones: [] });
    expect(written.entries[0].community_id).toBe(b64(entry.community_id));
    expect(written.entries[0].seed).toBeUndefined();
    expect(
      (written.entries[0].current as Record<string, unknown>).community_id,
    ).toBeUndefined();
  });

  it("keeps the retired generation's shape", () => {
    // Armada reads it as it is: snapshot ids in place, seed present.
    const entry = entryFromBundle(bundleOf());
    const written = legacy({ entries: [entry], tombstones: [] });
    expect(written.entries[0].seed).toBeDefined();
    expect(
      (written.entries[0].current as Record<string, unknown>).community_id,
    ).toBe(entry.community_id);
  });

  it("overwrites the seed's cosmetic fields from current before comparing", () => {
    // A rename landed: the seed still says "Old". Without the rewrite, that
    // stale label re-materializes a whole duplicate of the key material.
    const id = bytesToHex(random32());
    const current: JoinMaterial = {
      ...entryFromBundle(bundleOf()).current,
      name: "New",
      relays: ["wss://new.example"],
      channels: [{ ...chan(id), name: "renamed" }],
    };
    const seed: JoinMaterial = {
      ...current,
      name: "Old",
      relays: ["wss://old.example"],
      channels: [{ ...current.channels[0], name: "old" }],
    };
    const entry: CommunityListEntry = {
      community_id: current.community_id!,
      seed,
      current,
      added_at: 1,
    };
    expect(fragment({ entries: [entry], tombstones: [] }).entries[0].seed).toBe(
      undefined,
    );
    // The retired generation is untouched by the rule.
    expect(
      (
        legacy({ entries: [entry], tombstones: [] }).entries[0]
          .seed as JoinMaterial
      ).name,
    ).toBe("Old");
  });

  it("keeps a seed that genuinely differs, with the cosmetics rewritten", () => {
    const current = entryFromBundle(bundleOf({ root_epoch: 4 })).current;
    const seed: JoinMaterial = {
      ...current,
      root_epoch: 0,
      community_root: bytesToHex(random32()),
      name: "Old",
      relays: ["wss://old.example"],
    };
    const entry: CommunityListEntry = {
      community_id: current.community_id!,
      seed,
      current,
      added_at: 1,
    };
    const written = fragment({ entries: [entry], tombstones: [] }).entries[0];
    const writtenSeed = written.seed as Record<string, unknown>;
    expect(writtenSeed.root_epoch).toBe(0);
    expect(writtenSeed.name).toBe("Test");
    expect(writtenSeed.relays).toEqual(["wss://community.example"]);
    expect(writtenSeed.community_id).toBeUndefined();
    expect(writtenSeed.community_root).toBe(b64(seed.community_root));
  });

  it("writes channels ordered by id bytes, never by spelling", () => {
    // Byte 0x00 opens as "A" in base64url and 0xd0 as "0"; "0" < "A" as
    // strings, 0x00 < 0xd0 as bytes.
    const low = "00".repeat(32);
    const high = "d0" + "00".repeat(31);
    const entry = entryFromBundle(
      bundleOf({ channels: [chan(high), chan(low)] }),
    );
    const written = fragment({ entries: [entry], tombstones: [] }).entries[0];
    const ids = (
      written.current as { channels: Array<{ id: string }> }
    ).channels.map((c) => c.id);
    expect(ids).toEqual([b64(low), b64(high)]);
    expect(b64(high) < b64(low)).toBe(true);
  });

  it("omits an entry its tombstone has retired, and keeps the tombstone", () => {
    const dead = entryFromBundle(bundleOf(), 1000);
    const otherSalt = random32();
    const alive = entryFromBundle(
      bundleOf({
        community_id: bytesToHex(communityIdOf(hex32(OWNER), otherSalt)),
        owner_salt: bytesToHex(otherSalt),
      }),
      5000,
    );
    const list: CommunityList = {
      entries: [dead, alive],
      tombstones: [
        { community_id: dead.community_id, removed_at: 1000 }, // not exceeded
        { community_id: alive.community_id, removed_at: 4000 }, // re-joined
      ],
    };
    const written = fragment(list);
    expect(written.entries.map((e) => e.community_id)).toEqual([
      b64(alive.community_id),
    ]);
    expect(written.tombstones).toHaveLength(2);
    // The retired generation keeps them: its shape is its readers'.
    expect(legacy(list).entries).toHaveLength(2);
  });

  it("round-trips a fragment through the reader to the same community", () => {
    const entry = entryFromBundle(
      bundleOf({ channels: [chan(bytesToHex(random32()))] }),
    );
    entry.current = {
      ...entry.current,
      future: { keep: 1 },
      // An unknown field on a channels entry, too: §8 protects those by name.
      channels: [{ ...entry.current.channels[0], scope: "rw" } as Channel],
    };
    entry.seed = entry.current;
    const list: CommunityList = { entries: [entry], tombstones: [] };
    const back = parseCommunityList(serializeCommunityList(list, "base64url"));

    const before = rehydrateCommunity(entry)!;
    const after = rehydrateCommunity(back.entries[0])!;
    expect(after.idHex).toBe(before.idHex);
    expect(after.privateChannels).toEqual(before.privateChannels);
    expect(back.entries[0].current.future).toEqual({ keep: 1 });
    expect((back.entries[0].current.channels[0] as Channel).scope).toBe("rw");

    // An absent seed reads as equal to current — and merging what came back
    // with what went out is a no-op, so the write is idempotent.
    const merged = mergeCommunityLists([list, back]).entries[0];
    expect(canonicalSnapshotBytes(merged.seed!, merged.community_id)).toBe(
      canonicalSnapshotBytes(entry.current, entry.community_id),
    );
    expect(serializeCommunityList(back, "base64url")).toBe(
      serializeCommunityList(list, "base64url"),
    );
  });

  it("writes identical bytes for identical state however it was held", () => {
    // Two devices: one holds the snapshot id in place and the seed spelled
    // out, the other read a fragment that had neither. Same state, same bytes.
    const entry = entryFromBundle(
      bundleOf({ channels: [chan("aa".repeat(32))] }),
    );
    const { community_id: _id, ...bare } = entry.current;
    const other: CommunityListEntry = {
      community_id: entry.community_id,
      current: { ...bare, channels: [...bare.channels] },
      added_at: entry.added_at,
    };
    expect(
      serializeCommunityList({ entries: [other], tombstones: [] }, "base64url"),
    ).toBe(
      serializeCommunityList({ entries: [entry], tombstones: [] }, "base64url"),
    );
  });
});

describe("reviseEntry (CORD-02 §8 revisions)", () => {
  const read = entryFromBundle(bundleOf({ channels: [chan("aa".repeat(32))] }));

  it("writes no rev for a fresh membership", () => {
    expect(reviseEntry(undefined, read).current.rev).toBeUndefined();
  });

  it("keeps the rev it read when nothing changed", () => {
    const held = { ...read, current: { ...read.current, rev: 5 } };
    expect(reviseEntry(held, { ...held }).current.rev).toBe(5);
    expect(reviseEntry(read, { ...read }).current.rev).toBeUndefined();
  });

  it("sets rev one past the one read when the content changed at that epoch", () => {
    const grown = {
      ...read,
      current: {
        ...read.current,
        channels: [...read.current.channels, chan("bb".repeat(32))],
      },
    };
    expect(reviseEntry(read, grown).current.rev).toBe(1);
    const held = { ...read, current: { ...read.current, rev: 5 } };
    expect(
      reviseEntry(held, { ...grown, current: { ...grown.current, rev: 5 } })
        .current.rev,
    ).toBe(6);
  });

  it("takes one past the replaced copy at a new epoch", () => {
    const held = { ...read, current: { ...read.current, rev: 2 } };
    const rotated = {
      ...read,
      current: {
        ...read.current,
        root_epoch: 1,
        community_root: bytesToHex(random32()),
      },
    };
    expect(reviseEntry(held, rotated).current.rev).toBe(3);
  });

  it("collapses a seed at current's epoch onto current", () => {
    // Otherwise a same-epoch key grant leaves a seed differing from current
    // only by the keys granted since — a duplicate of key material forever.
    const grown = {
      ...read,
      seed: read.current,
      current: {
        ...read.current,
        channels: [...read.current.channels, chan("bb".repeat(32))],
      },
    };
    const out = reviseEntry(read, grown);
    expect(out.seed).toBe(out.current);
    expect(
      fragment({ entries: [out], tombstones: [] }).entries[0].seed,
    ).toBeUndefined();
  });

  it("revises a seed at a lower epoch on its own", () => {
    const seed = {
      ...read.current,
      root_epoch: 0,
      community_root: bytesToHex(random32()),
      rev: 1,
    };
    const current = { ...read.current, root_epoch: 3 };
    const held = { ...read, seed, current };
    expect(reviseEntry(held, { ...held }).seed?.rev).toBe(1);
    const olderSeed = { ...seed, community_root: bytesToHex(random32()) };
    expect(reviseEntry(held, { ...held, seed: olderSeed }).seed?.rev).toBe(2);
  });
});

describe("the writer keeps armada extensions verbatim (CORD-02 §8)", () => {
  it("writes held_roots, priors, refounder and channel_cuts as it read them", () => {
    const hexKey = "1".repeat(64);
    const list = {
      entries: [
        {
          community_id: "ab".repeat(32),
          added_at: 1,
          channel_cuts: [{ id: "cd".repeat(32), epoch: 2 }],
          current: {
            owner: "ef".repeat(32),
            owner_salt: "01".repeat(32),
            community_root: "02".repeat(32),
            root_epoch: 1,
            refounder: "03".repeat(32),
            held_roots: [{ epoch: 0, key: hexKey }],
            channels: [
              {
                id: "04".repeat(32),
                key: "05".repeat(32),
                epoch: 2,
                name: "c",
                priors: [{ key: hexKey, epoch: 1 }],
              },
            ],
            relays: [],
            name: "x",
          },
        },
      ],
      tombstones: [],
    } as unknown as CommunityList;
    const out = JSON.parse(serializeCommunityList(list, "base64url"));
    const e = out.entries[0];
    expect(e.current.held_roots[0].key).toBe(hexKey);
    expect(e.current.channels[0].priors[0].key).toBe(hexKey);
    expect(e.current.refounder).toBe("03".repeat(32));
    expect(e.channel_cuts[0].id).toBe("cd".repeat(32));
    // A §8-named field is still written in §8's spelling.
    expect(e.current.community_root).not.toBe("02".repeat(32));
  });
});
