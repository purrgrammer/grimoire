import { describe, expect, it } from "vitest";

import {
  bytesToHex,
  channelGroupKey,
  communityIdOf,
  hex32,
  random32,
} from "./derive";
import {
  armadaCategory,
  armadaPosition,
  channelCategoryId,
  channelsView,
  channelTopic,
  channelView,
  groupChannelsByCategory,
  rankKeyOf,
  partitionPinned,
  resolveOpenChannel,
} from "./channels";
import type { FoldedChannel, FoldedControl } from "./control";
import { emptyRoles } from "./roles";
import type { ChannelMetadata, Community } from "./types";

const owner = bytesToHex(random32());
const salt = random32();
const id = communityIdOf(hex32(owner), salt);
const root = random32();

function community(over: Partial<Community> = {}): Community {
  return {
    id,
    idHex: bytesToHex(id),
    owner,
    ownerSalt: salt,
    root,
    rootEpoch: 0n,
    heldRoots: [{ epoch: 0n, key: root }],
    privateChannels: [],
    relays: ["wss://a.example"],
    name: "Test",
    ...over,
  };
}

function folded(channels: FoldedChannel[]): FoldedControl {
  return {
    roster: emptyRoles(),
    ownerHex: owner,
    channels: new Map(channels.map((c) => [c.channelIdHex, c])),
    banned: new Set(),
    bannedAt: new Map(),
    pins: new Map(),
    inviteLinks: new Map(),
    heads: new Map(),
    incomplete: [],
  };
}

function channelDef(
  name: string,
  over: Partial<FoldedChannel> & { metadata?: ChannelMetadata } = {},
): FoldedChannel {
  const idHex = over.channelIdHex ?? bytesToHex(random32());
  return {
    channelIdHex: idHex,
    name,
    isPrivate: false,
    deleted: false,
    metadata: { name, private: false },
    ...over,
  };
}

describe("armada.order (fallback)", () => {
  it("reads a position off custom", () => {
    expect(
      armadaPosition({
        name: "a",
        private: false,
        custom: { "armada.order": { position: 3 } },
      }),
    ).toBe(3);
  });

  it("ignores a malformed or negative position rather than the channel", () => {
    // Advisory display data: a bad value loses the arrangement, never a channel.
    for (const position of [-1, 1.5, "3", null, undefined]) {
      expect(
        armadaPosition({
          name: "a",
          private: false,
          custom: { "armada.order": { position } },
        }),
      ).toBeUndefined();
    }
    expect(armadaPosition({ name: "a", private: false })).toBeUndefined();
  });

  it("sorts positioned channels first, then the rest by name", () => {
    const at = (name: string, position?: number) =>
      channelDef(name, {
        metadata: {
          name,
          private: false,
          ...(position !== undefined
            ? { custom: { "armada.order": { position } } }
            : {}),
        },
      });
    const view = channelsView(
      community(),
      folded([at("zulu", 0), at("alpha"), at("bravo"), at("yankee", 1)]),
    );
    expect(view.map((c) => c.name)).toEqual([
      "zulu",
      "yankee",
      "alpha",
      "bravo",
    ]);
  });
});

describe("armada.category (fallback)", () => {
  it("reads a trimmed name off custom", () => {
    expect(
      armadaCategory({
        name: "a",
        private: false,
        custom: { "armada.category": { name: "  Voice  " } },
      }),
    ).toBe("Voice");
  });

  it("reads blank or oversize as uncategorized, not as invalid", () => {
    for (const name of ["", "   ", "x".repeat(65)]) {
      expect(
        armadaCategory({
          name: "a",
          private: false,
          custom: { "armada.category": { name } },
        }),
      ).toBeUndefined();
    }
  });

  it("folds two spellings into ONE group, deterministically", () => {
    const view = channelsView(
      community(),
      folded([
        channelDef("a", {
          metadata: {
            name: "a",
            private: false,
            custom: { "armada.category": { name: "Voice" } },
          },
        }),
        channelDef("b", {
          metadata: {
            name: "b",
            private: false,
            custom: { "armada.category": { name: "voice" } },
          },
        }),
      ]),
    );
    const { categories } = groupChannelsByCategory(view, (c) => c.category);
    expect(categories).toHaveLength(1);
    // The displayed spelling comes from the first channel of the group.
    expect(categories[0].name).toBe("Voice");
    expect(categories[0].channels).toHaveLength(2);
  });

  it("puts the uncategorized run first and orders categories by their leader", () => {
    const rows = [
      { name: "readme", category: undefined },
      { name: "b", category: { key: "second", name: "Second" } },
      { name: "a", category: { key: "first", name: "First" } },
      { name: "c", category: { key: "second", name: "Second" } },
    ];
    const { uncategorized, categories } = groupChannelsByCategory(
      rows,
      (r) => r.category,
    );
    expect(uncategorized.map((r) => r.name)).toEqual(["readme"]);
    expect(categories.map((c) => c.name)).toEqual(["Second", "First"]);
  });

  it("cannot produce an empty category", () => {
    // No heading whose channels are all hidden (CORD-03 §4).
    const { categories } = groupChannelsByCategory([], () => ({
      key: "ghost",
      name: "Ghost",
    }));
    expect(categories).toEqual([]);
  });
});

// ── CORD-03 §2 and §4: the protocol arrangement ─────────────────────────────

/** A Channel carrying the protocol fields, at a chosen id. */
function protocolDef(
  name: string,
  fields: Partial<ChannelMetadata> = {},
  idHex = bytesToHex(random32()),
): FoldedChannel {
  return channelDef(name, {
    channelIdHex: idHex,
    metadata: { name, private: false, ...fields },
  });
}

function withCategories(
  channels: FoldedChannel[],
  categories: FoldedControl["categories"],
): FoldedControl {
  return { ...folded(channels), categories };
}

const CAT_A = "a".repeat(64);
const CAT_B = "b".repeat(64);

describe("CORD-03 §2 fields", () => {
  it("reads `topic` up to 1024 bytes; empty, oversize or non-string reads as absent", () => {
    const meta = (topic: unknown) => ({ name: "x", private: false, topic });
    expect(channelTopic(meta("Read these first"))).toBe("Read these first");
    expect(channelTopic(meta("é".repeat(512)))).toBe("é".repeat(512));
    for (const bad of ["", "é".repeat(513), 7, null]) {
      expect(channelTopic(meta(bad))).toBeUndefined();
    }
  });

  it("reads `position` only as a rank key (1–32 of 0-9A-Za-z, not ending in 0)", () => {
    for (const ok of ["a", "Zz9", "1".repeat(32)])
      expect(rankKeyOf(ok)).toBe(ok);
    for (const bad of ["", "a0", "a-b", "1".repeat(33), 3, null]) {
      expect(rankKeyOf(bad)).toBeUndefined();
    }
  });

  it("reads `category` only as 32 bytes of hex, lowercased", () => {
    const meta = (category: unknown) => ({
      name: "x",
      private: false,
      category,
    });
    expect(channelCategoryId(meta(CAT_A.toUpperCase()))).toBe(CAT_A);
    for (const bad of ["abc", CAT_A + "0", 5, "Projects"]) {
      expect(channelCategoryId(meta(bad))).toBeUndefined();
    }
  });

  it("View: forum and voice as written, `voice: true` reads as voice, anything else renders as chat", () => {
    const meta = (extra: Record<string, unknown>) => ({
      name: "x",
      private: false,
      ...extra,
    });
    expect(channelView(meta({ view: "forum" }))).toBe("forum");
    expect(channelView(meta({ view: "voice" }))).toBe("voice");
    expect(channelView(meta({ voice: true }))).toBe("voice");
    // `view` present wins over the reserved boolean.
    expect(channelView(meta({ view: "chat", voice: true }))).toBe("chat");
    for (const unknown of ["kanban", 3, null]) {
      expect(channelView(meta({ view: unknown }))).toBe("chat");
    }
    expect(channelView(meta({}))).toBe("chat");
  });

  it("channelsView carries topic and view onto the Channel", () => {
    const [ch] = channelsView(
      community(),
      folded([protocolDef("ideas", { topic: "One per post", view: "forum" })]),
    );
    expect(ch.topic).toBe("One per post");
    expect(ch.view).toBe("forum");
  });
});

describe("CORD-03 §2 sort", () => {
  const names = (defs: FoldedChannel[], cats?: FoldedControl["categories"]) =>
    channelsView(community(), withCategories(defs, cats)).map((c) => c.name);

  it("compares `position` byte by byte (uppercase before lowercase), absent after present", () => {
    expect(
      names([
        protocolDef("none"),
        protocolDef("lower", { position: "a" }),
        protocolDef("upper", { position: "B" }),
        protocolDef("longer", { position: "aa" }),
      ]),
    ).toEqual(["upper", "lower", "longer", "none"]);
  });

  it("ties on `position` break by name as UTF-8 bytes, never by locale", () => {
    // localeCompare puts "Ärger" before "apple"; as bytes 0x61 < 0xC3.
    expect(
      names([
        protocolDef("Ärger", { position: "m" }),
        protocolDef("apple", { position: "m" }),
        protocolDef("Zebra", { position: "m" }),
      ]),
    ).toEqual(["Zebra", "apple", "Ärger"]);
  });

  it("ties on position and name break by channel id bytes", () => {
    const low = "0".repeat(63) + "1";
    const high = "f".repeat(64);
    const view = channelsView(
      community(),
      folded([
        protocolDef("same", { position: "m" }, high),
        protocolDef("same", { position: "m" }, low),
      ]),
    );
    expect(view.map((c) => c.idHex)).toEqual([low, high]);
  });

  it("carries the rank key onto the Channel", () => {
    const [ch] = channelsView(
      community(),
      folded([protocolDef("a", { position: "Q" })]),
    );
    expect(ch.position).toBe("Q");
  });

  it("a sealed Channel this reader can't open doesn't switch the arrangement", () => {
    // Otherwise key holders and everyone else would see two sidebars.
    expect(
      names([
        protocolDef("sealed", { position: "a", metadataReadable: false }),
        protocolDef("armada-first", {
          custom: { "armada.order": { position: 0 } },
        }),
      ]),
    ).toEqual(["armada-first", "sealed"]);
  });

  it("ignores armada.order once the Community carries protocol fields", () => {
    expect(
      names([
        protocolDef("armada-first", {
          custom: { "armada.order": { position: 0 } },
        }),
        protocolDef("protocol-first", { position: "a" }),
      ]),
    ).toEqual(["protocol-first", "armada-first"]);
  });
});

describe("CORD-03 §4 Categories", () => {
  const view = (defs: FoldedChannel[], cats: FoldedControl["categories"]) => {
    const channels = channelsView(community(), withCategories(defs, cats));
    return groupChannelsByCategory(channels, (c) => c.category);
  };

  it("files Channels under their Category, uncategorized first, Categories in their order", () => {
    const { uncategorized, categories } = view(
      [
        protocolDef("design", { category: CAT_B }),
        protocolDef("welcome"),
        protocolDef("rules", { category: CAT_A, position: "b" }),
        protocolDef("news", { category: CAT_A, position: "a" }),
      ],
      // Folded order is sidebar order: B ranks before A here.
      [
        { id: CAT_B, name: "Projects", position: "a" },
        { id: CAT_A, name: "Info", position: "b" },
      ],
    );
    expect(uncategorized.map((c) => c.name)).toEqual(["welcome"]);
    expect(categories.map((g) => [g.key, g.name])).toEqual([
      [CAT_B, "Projects"],
      [CAT_A, "Info"],
    ]);
    expect(categories[1].channels.map((c) => c.name)).toEqual([
      "news",
      "rules",
    ]);
  });

  it("a Channel whose category names no folded Category renders uncategorized", () => {
    // Deleting a Category unfiles its Channels: the fold drops the tombstone.
    const { uncategorized, categories } = view(
      [protocolDef("orphan", { category: CAT_B })],
      [{ id: CAT_A, name: "Info" }],
    );
    expect(uncategorized.map((c) => c.name)).toEqual(["orphan"]);
    expect(categories).toEqual([]);
  });

  it("shows a Category only while the viewer sees one of its Channels", () => {
    const { categories } = view(
      [protocolDef("a", { category: CAT_A })],
      [
        { id: CAT_A, name: "Info" },
        { id: CAT_B, name: "Empty" },
      ],
    );
    expect(categories.map((g) => g.name)).toEqual(["Info"]);
  });

  it("never files a sealed Channel this reader could not open", () => {
    const { uncategorized } = view(
      [
        protocolDef("sealed", {
          category: CAT_A,
          metadataReadable: false,
        }),
      ],
      [{ id: CAT_A, name: "Info" }],
    );
    expect(uncategorized.map((c) => c.name)).toEqual(["sealed"]);
  });

  it("does not file by armada.category once protocol fields are in use", () => {
    const { categories } = view(
      [
        protocolDef("x", {
          custom: { "armada.category": { name: "Old" } },
        }),
      ],
      [{ id: CAT_A, name: "Info" }],
    );
    expect(categories).toEqual([]);
  });
});

describe("channelsView", () => {
  it("derives a public channel's stream from the community root per held epoch", () => {
    const c = community({
      rootEpoch: 1n,
      heldRoots: [
        { epoch: 1n, key: root },
        { epoch: 0n, key: random32(), retiredAt: 1_700_000_000 },
      ],
    });
    const def = channelDef("general");
    const [channel] = channelsView(c, folded([def]));
    expect(channel.streams.map((s) => Number(s.epoch))).toEqual([1, 0]);
    expect(channel.current.group.pk).toBe(
      channelGroupKey(root, hex32(def.channelIdHex), 1n).pk,
    );
    // The retired epoch carries its cutoff, so the decode path can refuse
    // anything sealed under it with a later created_at.
    expect(channel.streams[1].retiredAt).toBe(1_700_000_000);
  });

  it("omits a PRIVATE channel whose key we do not hold", () => {
    // Its ciphertext is unreadable anyway — omit rather than tease.
    const def = channelDef("secret", { isPrivate: true });
    expect(channelsView(community(), folded([def]))).toEqual([]);
  });

  it("reads a held private channel from its own key and every retained prior", () => {
    const channelId = random32();
    const idHex = bytesToHex(channelId);
    const currentKey = random32();
    const priorKey = random32();
    const c = community({
      privateChannels: [
        {
          id: channelId,
          key: currentKey,
          epoch: 2n,
          name: "secret",
          priors: [{ key: priorKey, epoch: 1n, retiredAt: 1_700_000_000 }],
        },
      ],
    });
    const def = channelDef("secret", { channelIdHex: idHex, isPrivate: true });
    const [channel] = channelsView(c, folded([def]));
    expect(channel.streams.map((s) => Number(s.epoch))).toEqual([2, 1]);
    expect(channel.streams[1].group.pk).toBe(
      channelGroupKey(priorKey, channelId, 1n).pk,
    );
    // NOT the root-derived stream: those messages are world-readable to the
    // whole membership, and surfacing them here would present public content
    // as private.
    const rootPk = channelGroupKey(root, channelId, 0n).pk;
    expect(channel.streams.some((s) => s.group.pk === rootPk)).toBe(false);
  });

  it("drops a deleted channel from display", () => {
    const def = channelDef("gone", { deleted: true });
    expect(channelsView(community(), folded([def]))).toEqual([]);
  });

  it("a deleted PRIVATE channel is not resurrected by the held-key fallback", () => {
    // The fallback exists so a fresh join renders before the fold lands. It
    // must not undo a tombstone the fold already delivered.
    const channelId = random32();
    const idHex = bytesToHex(channelId);
    const c = community({
      privateChannels: [
        { id: channelId, key: random32(), epoch: 1n, name: "secret" },
      ],
    });
    const def = channelDef("secret", {
      channelIdHex: idHex,
      isPrivate: true,
      deleted: true,
    });
    expect(channelsView(c, folded([def]))).toEqual([]);
  });

  it("renders a held private channel the fold has not delivered yet", () => {
    const channelId = random32();
    const c = community({
      privateChannels: [
        { id: channelId, key: random32(), epoch: 1n, name: "secret" },
      ],
    });
    const [channel] = channelsView(c, folded([]));
    expect(channel.name).toBe("secret");
    expect(channel.isPrivate).toBe(true);
  });

  it("returns the sidebar already in display order", () => {
    const positioned = channelDef("zulu", {
      metadata: {
        name: "zulu",
        private: false,
        custom: { "armada.order": { position: 0 } },
      },
    });
    const view = channelsView(
      community(),
      folded([channelDef("alpha"), positioned]),
    );
    expect(view.map((c) => c.name)).toEqual(["zulu", "alpha"]);
    // `position` is the CORD-03 rank key; armada's number only orders.
    expect(view[0].position).toBeUndefined();
  });

  it("carries a channel's live git repository, newest attachment first", () => {
    const repo = (d: string) => `30617:${bytesToHex(random32())}:${d}`;
    const attached = [
      { address: repo("old"), relayHints: [], attachedAt: 1, detachedAt: 2 },
      {
        address: repo("live"),
        relayHints: ["wss://ngit.example"],
        attachedAt: 3,
      },
    ];
    const def = channelDef("code", {
      metadata: {
        name: "code",
        private: false,
        custom: { "armada.git": { repositories: attached } },
      },
    });
    const [channel] = channelsView(community(), folded([def]));
    expect(channel.repositories.map((r) => r.address.identifier)).toEqual([
      "live",
    ]);
    expect(channel.repositories[0].relayHints).toEqual(["wss://ngit.example"]);
  });

  it("carries a PRIVATE channel's repository too, and none for an unfolded one", () => {
    const channelId = random32();
    const idHex = bytesToHex(channelId);
    const c = community({
      privateChannels: [
        { id: channelId, key: random32(), epoch: 1n, name: "secret" },
      ],
    });
    const def = channelDef("secret", {
      channelIdHex: idHex,
      isPrivate: true,
      metadata: {
        name: "secret",
        private: true,
        custom: {
          "armada.git": {
            repositories: [
              {
                address: `30617:${bytesToHex(random32())}:hush`,
                relayHints: [],
                attachedAt: 4,
              },
            ],
          },
        },
      },
    });
    const [folded1] = channelsView(c, folded([def]));
    expect(folded1.repositories.map((r) => r.address.identifier)).toEqual([
      "hush",
    ]);
    // The held-but-unfolded fallback has no metadata to read one out of.
    const [unfolded] = channelsView(c, folded([]));
    expect(unfolded.repositories).toEqual([]);
  });

  it("renders nothing when there is no fold and no held key", () => {
    expect(channelsView(community(), undefined)).toEqual([]);
  });
});

describe("resolveOpenChannel", () => {
  const chans = [{ idHex: "aa" }, { idHex: "bb" }, { idHex: "cc" }];

  it("prefers what the reader just clicked", () => {
    expect(resolveOpenChannel(chans, "cc", "bb")?.idHex).toBe("cc");
  });

  it("falls back to what this device was last left on", () => {
    expect(resolveOpenChannel(chans, undefined, "bb")?.idHex).toBe("bb");
  });

  it("falls back to the first readable channel when neither resolves", () => {
    // A remembered channel can name one that was deleted, or one whose key the
    // member no longer holds — the sidebar must still fill.
    expect(resolveOpenChannel(chans, "zz", "yy")?.idHex).toBe("aa");
    expect(resolveOpenChannel(chans, undefined, undefined)?.idHex).toBe("aa");
  });

  it("matches regardless of how the id was cased on the way in", () => {
    expect(resolveOpenChannel(chans, "CC")?.idHex).toBe("cc");
  });

  it("has nothing to open before the fold lands", () => {
    expect(resolveOpenChannel([], "aa", "bb")).toBeUndefined();
  });
});

describe("partitionPinned", () => {
  const chans = [
    { idHex: "aa", name: "alpha" },
    { idHex: "bb", name: "beta" },
    { idHex: "cc", name: "gamma" },
  ];

  it("keeps display order inside both runs", () => {
    const { pinned, rest } = partitionPinned(chans, (ch) =>
      ["cc", "aa"].includes(ch.idHex),
    );
    // Pinning does not reorder: the community's own arrangement still decides
    // which pinned channel comes first.
    expect(pinned.map((c) => c.idHex)).toEqual(["aa", "cc"]);
    expect(rest.map((c) => c.idHex)).toEqual(["bb"]);
  });

  it("is the identity when nothing is pinned", () => {
    const { pinned, rest } = partitionPinned(chans, () => false);
    expect(pinned).toEqual([]);
    expect(rest).toEqual(chans);
  });

  it("leaves nothing behind when everything is pinned", () => {
    const { pinned, rest } = partitionPinned(chans, () => true);
    expect(pinned).toEqual(chans);
    expect(rest).toEqual([]);
  });
});
