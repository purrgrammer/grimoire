/**
 * Accepting an invite — the one place grimoire writes a membership.
 *
 * Everything else about Concord here is a read. This is not, and the order of
 * the two publishes is the whole design (see `lib/concord/join.ts`): the
 * Community List first, because it is the member's only copy of their own
 * keys; the Guestbook Join second and best-effort, because it is off-consensus
 * and nothing depends on it.
 *
 * Only the §8 fragmented List (33302) is written. The retired single-event
 * List (13302) is still read and unioned, never written (owner decision); a
 * member holding only one migrates it into fragment "0" on their next join.
 * See `planWrites`.
 */

import type { RelayPool } from "applesauce-relay";

import { bytesToHex, hex32 } from "@/lib/concord/derive";
import { guestbookGroupKey } from "@/lib/concord/derive";
import { mergeCommunityLists } from "@/lib/concord/community-list";
import type {
  CommunityList,
  CommunityListEntry,
} from "@/lib/concord/community-list";
import { entitledBundle } from "@/lib/concord/bundle-grants";
import {
  foldControlState,
  openControlEditions,
  prepareControlFold,
  type FoldedControl,
} from "@/lib/concord/control";
import { controlPlaneViewFor } from "@/lib/concord/control-address";
import {
  bundleMatchesHeld,
  inviteExpired,
  type InviteBundle,
} from "@/lib/concord/invite";
import {
  entryFromBundle,
  hasGenesisAnchor,
  joinTags,
  JOIN_RUMOR,
  LIST_MAX_BYTES,
  reviseEntry,
  serializeCommunityList,
} from "@/lib/concord/join";
import {
  KIND_COMMUNITY_LIST,
  KIND_COMMUNITY_LIST_LEGACY,
  KIND_SEAL_ENCRYPTED,
  KIND_WRAP,
} from "@/lib/concord/kinds";
import { openPlaneWraps, pageScope } from "@/lib/concord/plane-sync";
import { buildRumor, sealRumor, wrapSeal } from "@/lib/concord/stream";
import type { StreamSigner } from "@/lib/concord/stream";
import { capRelays, type PrivateChannelKey } from "@/lib/concord/types";
import {
  loadStoredCommunities,
  confirmNoListFragments,
  mirroredMembershipCount,
  readListSlotsForWrite,
  syncCommunities,
} from "@/services/concord-communities";
import { dissolvedAt } from "@/services/concord-dissolution";
import { readStoredRoster } from "@/services/concord-members";
import { foldStoredControl } from "@/services/concord-state";
import { publishWrap } from "@/services/concord-publish";
import { publishEvent } from "@/services/hub";
import type { NostrEvent } from "@/types/nostr";

/** The signer surface a join needs: sign, and NIP-44 both ways. */
export interface JoinSigner extends StreamSigner {
  nip44?: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
    decrypt(pubkey: string, ciphertext: string): Promise<string>;
  };
}

export interface JoinOutcome {
  communityId: string;
  /** Which generations of the List the membership was written into. */
  listKinds: number[];
  /**
   * The Guestbook is off-consensus: a failure here costs visibility only.
   * `standing`: already a member, so no Join was written (CORD-02 §5: "never
   * publishes a Join while one of its own stands").
   */
  guestbook: "published" | "failed" | "standing";
  guestbookError?: string;
  /**
   * Private Channel grants dropped because this reader's fold does not
   * entitle it, or the sender, to them (CORD-03 §5). The join stands.
   */
  refusedChannels?: number;
}

export class JoinError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JoinError";
  }
}

/** One slot as {@link readListSlotsForWrite} hands it over. */
type WriteSlot = Awaited<
  ReturnType<typeof readListSlotsForWrite>
>["slots"][number];

/** A List event this join will publish, already merged and addressed. */
interface ListWrite {
  kind: number;
  d: string;
  list: CommunityList;
  /** The copy being replaced, whose `created_at` the write must outrank. */
  replaces?: WriteSlot;
  /** A leave dropping this document's entry: exempt from the ceiling (§8). */
  shrinks?: boolean;
  /**
   * What to write instead when {@link list} does not fit in one event.
   *
   * Only the migration half of a write is ever optional: carrying the retired
   * List's memberships into the first fragment is worth an event, never a
   * refused join. They stay readable in the retired List either way.
   */
  ifTooLarge?: CommunityList;
  /**
   * Opens the fragment generation (fragment "0", `frags: 1`) because no
   * fragment was read. Published only once a complete read proves none exists
   * ({@link confirmNoListFragments}).
   */
  opensGeneration?: true;
}

/**
 * Which fragment this join rewrites, and what it says afterwards.
 *
 * Grimoire writes only the §8 fragmented List (kind 33302). The retired
 * single-event List (13302) is still READ and unioned like any other copy, but
 * never written: the owner retired the write, and a membership that lives only
 * there reaches the fragments by riding in the joined entry's snapshot (§8: a
 * writer MUST build its snapshot from what it read).
 *
 * - **Fragments held:** the page that already holds the membership, else the
 *   freshest page, takes the joined entry. Its OWN page plus the join and
 *   nothing else: §8 scopes a one-membership write to one fragment.
 * - **No fragment held:** fragment `"0"` with `frags: 1`, which a reader needs
 *   (CORD-02 §8; the reference decoder refuses a fragment without it). When the
 *   member held a retired List, it migrates whole into that first fragment,
 *   since a fresh fragment generation has nothing else to lose; if the union
 *   does not fit one event, the fragment carries the join alone and the
 *   retired List keeps the rest, still read.
 *
 * The joined membership itself is ONE entry built from every copy read plus
 * the bundle, with `rev` stamped against the newest copy ({@link reviseEntry}).
 * The join ranks below every copy read, so at an equal epoch the read snapshot
 * is the base and the bundle only adds to it; a bundle at a fresher epoch still
 * wins outright.
 */
/** What one List write does to one membership. */
export type ListChange =
  | { kind: "join"; entry: CommunityListEntry }
  /** CORD-02 §8: tombstone the membership and drop the entry it retires. */
  | { kind: "leave"; removedAt: number };

function planWrites(
  slots: WriteSlot[],
  change: ListChange,
  communityId: string,
): ListWrite[] {
  if (change.kind === "leave") return planLeave(slots, change, communityId);
  const entry = change.entry;
  const justJoined: CommunityList = { entries: [entry], tombstones: [] };
  if (slots.length === 0) {
    return [
      {
        kind: KIND_COMMUNITY_LIST,
        d: "0",
        list: { ...justJoined, frags: 1 },
        opensGeneration: true,
      },
    ];
  }

  // Fragments outrank the retired generation at equal epoch and revision, as
  // the reader ranks them (`syncCommunities`); the join ranks below both.
  const ranked = slots.map((slot) => ({
    list: slot.list,
    rank: slot.kind === KIND_COMMUNITY_LIST_LEGACY ? 1 : 0,
  }));
  const findEntry = (list: CommunityList) =>
    list.entries.find((e) => e.community_id?.toLowerCase() === communityId);
  const read = findEntry(mergeCommunityLists(ranked));
  const joined = reviseEntry(
    read,
    findEntry(mergeCommunityLists([...ranked, { list: justJoined, rank: 2 }]))!,
  );
  /** `list` with the joined membership in place of whatever it held for it. */
  const withJoined = (list: CommunityList): CommunityList => ({
    ...list,
    entries: [
      ...list.entries.filter(
        (e) => e.community_id?.toLowerCase() !== communityId,
      ),
      joined,
    ],
  });

  const fragments = slots.filter((slot) => slot.kind === KIND_COMMUNITY_LIST);
  if (fragments.length === 0) {
    // Only the retired List was read: open the fragment generation with it.
    return [
      {
        kind: KIND_COMMUNITY_LIST,
        d: "0",
        list: { ...withJoined(mergeCommunityLists(ranked)), frags: 1 },
        ifTooLarge: { entries: [joined], tombstones: [], frags: 1 },
        opensGeneration: true,
      },
    ];
  }

  // Re-joining rewrites the page that already holds the membership; otherwise
  // the freshest page, which is the one whoever maintains this generation last
  // touched. Equal ages break to the lowest index, so two devices deciding
  // independently pick the same page.
  const holding = fragments.find((slot) =>
    slot.list.entries.some(
      (e) => e.community_id?.toLowerCase() === communityId,
    ),
  );
  const newest = fragments.reduce<WriteSlot | undefined>(
    (best, slot) =>
      !best ||
      slot.createdAt > best.createdAt ||
      (slot.createdAt === best.createdAt && slot.d < best.d)
        ? slot
        : best,
    undefined,
  );
  const fragment = (holding ?? newest)!;
  return [
    {
      kind: KIND_COMMUNITY_LIST,
      d: fragment.d,
      list: withJoined(fragment.list),
      replaces: fragment,
    },
  ];
}

/**
 * The writes a leave makes (CORD-02 §8): every document holding the
 * membership, and the newest fragment when none does, gets the tombstone, and
 * loses the entry it retires ("a client MUST omit an entry whose `added_at`
 * does not exceed its Community's `removed_at`"). One tombstone per Community:
 * an earlier one is replaced at the later `removed_at`, its unknown fields
 * kept. Read-modify-write, like a join: each list is the copy read.
 */
function planLeave(
  slots: WriteSlot[],
  change: Extract<ListChange, { kind: "leave" }>,
  communityId: string,
): ListWrite[] {
  const same = (id: unknown) =>
    typeof id === "string" && id.toLowerCase() === communityId;
  const withLeft = (list: CommunityList): CommunityList => {
    const prior = list.tombstones.find((t) => same(t?.community_id));
    return {
      ...list,
      entries: list.entries.filter((e) => !same(e.community_id)),
      tombstones: [
        ...list.tombstones.filter((t) => !same(t?.community_id)),
        {
          ...prior,
          community_id: communityId,
          removed_at: Math.max(change.removedAt, prior?.removed_at ?? 0),
        },
      ],
    };
  };
  // Only a document that holds the membership is rewritten; one that holds
  // its entry SHRINKS, which is what the ceiling exemption covers.
  const hasEntry = (slot: WriteSlot) =>
    slot.list.entries.some((e) => same(e.community_id));
  const holds = (slot: WriteSlot) =>
    hasEntry(slot) || slot.list.tombstones.some((t) => same(t?.community_id));
  const leave = (slot: WriteSlot): ListWrite => ({
    kind: slot.kind,
    d: slot.d,
    list: withLeft(slot.list),
    replaces: slot,
    ...(hasEntry(slot) ? { shrinks: true } : {}),
  });
  // Only fragments are written: the retired List (13302) is read, never
  // written (owner decision). A membership it still holds reads as left once a
  // fragment carries the tombstone, since every reader unions both
  // generations and a tombstone outranks an entry it does not predate (§8).
  const fragments = slots.filter((slot) => slot.kind === KIND_COMMUNITY_LIST);
  const holding = fragments.filter(holds);
  if (holding.length > 0) return holding.map(leave);
  // Held in no fragment the read reached: the tombstone goes to the newest
  // fragment, or opens fragment "0" when the member has none.
  const newest = fragments.reduce<WriteSlot | undefined>(
    (best, slot) =>
      !best ||
      slot.createdAt > best.createdAt ||
      (slot.createdAt === best.createdAt && slot.d < best.d)
        ? slot
        : best,
    undefined,
  );
  if (newest) return [leave(newest)];
  if (slots.length === 0) return [];
  // Only the retired List was read: open the fragment generation with it, as
  // a join does, the left membership tombstoned; the tombstone alone if the
  // union does not fit.
  return [
    {
      kind: KIND_COMMUNITY_LIST,
      d: "0",
      list: {
        ...withLeft(
          mergeCommunityLists(slots.map((slot) => ({ list: slot.list }))),
        ),
        frags: 1,
      },
      ifTooLarge: { ...withLeft(EMPTY_LIST), frags: 1 },
      opensGeneration: true,
    },
  ];
}

const EMPTY_LIST: CommunityList = { entries: [], tombstones: [] };

/**
 * Sign the planned write, size it, then publish.
 *
 * An overflowing write narrows if it can (`ifTooLarge`) and is dropped if it
 * still cannot fit — joining outranks migrating the retired List. The join
 * FAILS when nothing fits, which is the member needing a repack (a new
 * fragment changes `frags`, and §8 forbids that without the complete List).
 *
 * @returns the kinds actually published, in the order they went out.
 */
export async function writeMembership(
  slots: WriteSlot[],
  change: ListChange,
  communityId: string,
  { pubkey, signer }: { pubkey: string; signer: JoinSigner },
): Promise<number[]> {
  const nip44 = signer.nip44;
  if (!nip44) throw new JoinError("This signer cannot join: NIP-44 is needed.");

  const sign = async (write: ListWrite, list: CommunityList) => {
    // §8 fixes unpadded base64url for the fragmented kind, the only one
    // grimoire writes.
    const json = serializeCommunityList(list, "base64url");
    return signer.signEvent({
      kind: write.kind,
      content: await nip44.encrypt(pubkey, json),
      // Addressable, keyed by its fragment index.
      tags: [["d", write.d]],
      // Relays resolve a replacement on `created_at` alone and break ties on the
      // LOWEST id, so a write sharing a second with the copy it replaces can be
      // silently discarded (CORD-02 §8).
      created_at: Math.max(
        Math.floor(Date.now() / 1000),
        (write.replaces?.createdAt ?? 0) + 1,
      ),
    });
  };
  // Measured on the FULLY ENCODED event, after encryption and signing: the
  // NIP-44 plaintext understates it by roughly a third, so a List that passes a
  // plaintext check can still be refused by every relay — freezing the member's
  // memberships at their last accepted state with no error raised anywhere.
  // And measured in BYTES, which is what a relay counts: `.length` is UTF-16
  // units, which undercounts every non-ASCII character in a name or a relay URL.
  const utf8 = new TextEncoder();
  const fits = (event: NostrEvent) =>
    utf8.encode(JSON.stringify(event)).length <= LIST_MAX_BYTES;

  const plan = planWrites(slots, change, communityId);
  if (
    plan.some((write) => write.opensGeneration) &&
    !(await confirmNoListFragments(pubkey))
  ) {
    throw new JoinError(
      "Your Community List could not be confirmed on your relays (one did not answer), so nothing was written. Try again.",
    );
  }
  const signed: NostrEvent[] = [];
  for (const write of plan) {
    let event = await sign(write, write.list);
    if (!fits(event) && write.ifTooLarge) {
      event = await sign(write, write.ifTooLarge);
    }
    // §8: "A write that strictly shrinks a fragment is exempt from the
    // ceiling": a member over it must still be able to leave.
    if (fits(event) || write.shrinks) signed.push(event);
  }
  if (signed.length === 0) {
    throw new JoinError(
      "Your Community List is too large for one event, and splitting it across fragments is not something this client does. Join in Armada, which can repack it.",
    );
  }

  const written: number[] = [];
  for (const event of signed) {
    try {
      await publishEvent(event);
      written.push(event.kind);
    } catch (error) {
      // The FIRST failure is the join failing: nothing landed. A later one is
      // not (there is one write today; the rule holds for more): the
      // membership is already in a document every reader unions from.
      if (written.length === 0) {
        throw new JoinError(
          `Your membership could not be saved: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      console.warn(
        `[concord] the membership landed, but kind ${event.kind} was not updated:`,
        error,
      );
    }
  }
  return written;
}

// ── Authenticating the root (CORD-05 §1) ────────────────────────────────────

/** What reading the Control Plane under an invite's keys established. */
export type RootVerdict =
  /** The genesis anchor opened under the delivered keys: they are the Community's. */
  | { outcome: "anchored"; folded: FoldedControl }
  /** Anchored, and the Banlist it folds to names the joiner (CORD-05 §6). */
  | { outcome: "banned" }
  /** No relay gave a complete answer, so absence proves nothing yet. */
  | { outcome: "unreachable" }
  /** At least one relay was read whole and the anchor was not there. */
  | { outcome: "unanchored" };

/**
 * Read the Control Plane the bundle's keys address and look for the anchor.
 *
 * The verdict is drawn from presence where it can be, and from absence only
 * on a complete read: "an empty or unreachable plane defers the join, never
 * waves it through." Nothing read here is persisted — the Community does not
 * exist locally yet, and if the verdict is a refusal it never will.
 */
export async function authenticateRoot(
  bundle: InviteBundle,
  pubkey: string,
  pool?: RelayPool,
): Promise<RootVerdict> {
  const material = {
    id: hex32(bundle.community_id),
    root: hex32(bundle.community_root),
    rootEpoch: BigInt(bundle.root_epoch),
    ...(bundle.control_pk ? { controlPk: bundle.control_pk } : {}),
    // The bundle's own grants open their Channels' sealed metadata (CORD-03
    // §2), so the fold knows a private Channel's `creator`. A forged key opens
    // nothing and leaves the lower bound.
    privateChannels: bundleChannelKeys(bundle),
  };
  const view = controlPlaneViewFor(material);
  const relays = capRelays(Array.isArray(bundle.relays) ? bundle.relays : []);
  if (relays.length === 0) return { outcome: "unreachable" };

  const wraps: NostrEvent[] = [];
  const seen = new Set<string>();
  let readWhole = false;
  await Promise.all(
    relays.map(async (url) => {
      const outcome = await pageScope(
        url,
        { kinds: [KIND_WRAP], authors: [view.group.pk] },
        async (page) => {
          for (const wrap of page) {
            if (seen.has(wrap.id)) continue;
            seen.add(wrap.id);
            wraps.push(wrap);
          }
        },
        pool,
      ).catch(() => undefined);
      // Only a relay that answered AND was paged to the end can testify to an
      // absence. A refusal, a timeout or a truncated walk is not evidence.
      if (outcome?.answered && !outcome.refused && !outcome.truncated) {
        readWhole = true;
      }
    }),
  );

  const opened = await openPlaneWraps(wraps, [view.group]);
  const editions = openControlEditions(opened);
  const owner = bundle.owner.toLowerCase();
  if (!hasGenesisAnchor(editions, material.id, owner, material.rootEpoch)) {
    return { outcome: readWhole ? "unanchored" : "unreachable" };
  }
  // CORD-05 §6: "A recipient refuses a Direct Invite to a Community that has
  // banned it." The plane is in hand, so the Banlist is one fold away — and a
  // link is no different from a Direct Invite here: the keys would seat a
  // member every honest client drops.
  await prepareControlFold(editions, material.id);
  const folded = foldControlState(
    editions,
    material.id,
    owner,
    undefined,
    undefined,
    false,
    material,
  );
  if (folded.banned.has(pubkey.toLowerCase())) return { outcome: "banned" };
  return { outcome: "anchored", folded };
}

/** A bundle's grants as fold keys; a malformed one is skipped. */
function bundleChannelKeys(bundle: InviteBundle): PrivateChannelKey[] {
  const keys: PrivateChannelKey[] = [];
  for (const ch of Array.isArray(bundle.channels) ? bundle.channels : []) {
    try {
      if (ch.key.toLowerCase() === bundle.community_root.toLowerCase()) {
        continue;
      }
      keys.push({
        id: hex32(ch.id),
        key: hex32(ch.key),
        epoch: BigInt(ch.epoch),
        name: "",
      });
    } catch {
      // not a key; judged and dropped below
    }
  }
  return keys;
}

export interface JoinOptions {
  /** Relay pool for the Control Plane read; a test hands in its own. */
  pool?: RelayPool;
  /** A Direct Invite's proven sender: the deliverer of its Channel keys. */
  sender?: string;
}

/**
 * Accept an invite: authenticate its keys, write the membership, announce it.
 *
 * Refuses an expired bundle — the preview still renders past `expires_at`, but
 * joining is exactly what that field bounds. Refuses a Community this client
 * holds as dissolved, and a bundle whose base does not match a membership
 * already held (CORD-05 §1: "may only fill gaps, never steer"). For a new
 * Community, reads its Control Plane under the delivered keys first and
 * accepts only when the genesis anchor opens (CORD-05 §1) and the Banlist does
 * not name the joiner (CORD-05 §6). Nothing is written before that verdict.
 */
export async function joinFromInvite(
  bundle: InviteBundle,
  pubkey: string,
  signer: JoinSigner,
  opts: JoinOptions = {},
): Promise<JoinOutcome> {
  if (!signer.nip44) {
    throw new JoinError(
      "This signer cannot join: the Community List is encrypted to yourself, which needs NIP-44.",
    );
  }
  if (inviteExpired(bundle)) {
    throw new JoinError("This invite has expired.");
  }

  const communityId = bundle.community_id.toLowerCase();

  // Terminal and one-way (CORD-02 §9): a grave this client has seen is never
  // re-derived, so an invite into it cannot open anything.
  if ((await dissolvedAt(communityId)) !== undefined) {
    throw new JoinError(
      "This community was dissolved by its owner. Its invites no longer open anything.",
    );
  }

  const held = (await loadStoredCommunities(pubkey).catch(() => [])).find(
    (c) => c.idHex === communityId,
  );
  let refused = 0;
  /** A held member whose own Join stands in the stored Guestbook. */
  let joinStands = false;
  if (held) {
    // Already a member: the only thing a bundle may add is Channel keys. The
    // base moves by a rekey whose `prevcommit` proves it extends the key held,
    // never by arriving bytes — a bundle that could move it could seat this
    // member on an attacker's planes while they keep attesting the real owner.
    if (!bundleMatchesHeld(bundle, held, bytesToHex)) {
      throw new JoinError(
        "This invite's keys do not match the community you already hold, so it was refused. A membership's base moves only by a rekey, never by a bundle.",
      );
    }
    // The held root was authenticated when it was first accepted, or arrived by
    // a verified rotation; nothing here is new material to anchor. What the
    // bundle adds is Channel keys, judged by the fold this client holds.
    const folded = await foldStoredControl(held);
    // No genesis metadata: this device hasn't read the plane yet, and an
    // empty fold judges nothing (it would read as a legacy Roster).
    if (!folded?.metadata) {
      throw new JoinError(
        "This community's records are not loaded yet, so the invite's channel keys could not be checked. Open the community, then try again.",
      );
    }
    if (folded.banned.has(pubkey.toLowerCase())) {
      throw new JoinError(
        "You are banned from this community, so its invite cannot seat you.",
      );
    }
    // CORD-02 §5: "never publishes a Join while one of its own stands". The
    // member's own coalesced state decides, not the vault: a kicked member,
    // or one whose Join never landed, still needs one.
    joinStands =
      (
        await readStoredRoster(held, folded).catch(() => undefined)
      )?.coalesced.get(pubkey.toLowerCase())?.state === "join";
    ({ bundle, refused } = entitledBundle(
      bundle,
      folded,
      pubkey,
      opts.sender,
      new Map(
        held.privateChannels.map((c) => [bytesToHex(c.id), Number(c.epoch)]),
      ),
    ));
  } else {
    const verdict = await authenticateRoot(bundle, pubkey, opts.pool);
    switch (verdict.outcome) {
      case "anchored":
        ({ bundle, refused } = entitledBundle(
          bundle,
          verdict.folded,
          pubkey,
          opts.sender,
        ));
        break;
      case "banned":
        throw new JoinError(
          "You are banned from this community, so its invite cannot seat you.",
        );
      case "unreachable":
        throw new JoinError(
          "The community's relays could not be read, so this invite's keys could not be verified. Nothing was saved. Try again in a moment.",
        );
      case "unanchored":
        throw new JoinError(
          "This invite's keys do not open the community's own records, so it was not accepted. If the community was created moments ago its relays may not hold its genesis yet; otherwise the invite is forged or stale.",
        );
    }
  }

  const entry = entryFromBundle(bundle);

  // §8's read-modify-write: fetched fresh, never built from the local mirror,
  // or a join silently drops whatever another device published since the last
  // sync — including that device's own channel keys.
  const { slots, unreadable } = await readListSlotsForWrite(pubkey, signer);
  if (unreadable > 0) {
    // A slot this client cannot open is a slot it must not rewrite: the write
    // REPLACES the coordinate, so publishing over an unreadable fragment
    // destroys every membership in it — and what a membership holds is the
    // member's only copy of their channel keys.
    throw new JoinError(
      "Part of your Community List would not decrypt just now, so nothing was written. Check the signer holding your key and try again.",
    );
  }
  if (slots.length === 0 && (await mirroredMembershipCount(pubkey)) > 0) {
    // The vault says memberships exist but no relay served the document that
    // holds them. Writing a fresh List here would replace it with this one
    // membership alone, wiping the rest.
    throw new JoinError(
      "Your Community List could not be read from any relay just now, so nothing was written — joining would have replaced the memberships it holds.",
    );
  }
  const written = await writeMembership(
    slots,
    { kind: "join", entry },
    communityId,
    {
      pubkey,
      signer,
    },
  );

  // The vault is what the rest of the client reads, and it is also what proves
  // the write round-trips: re-reading now means the community appears with the
  // keys as they came back off the wire, not as we hoped they went out.
  await syncCommunities(pubkey, signer).catch(() => undefined);

  const outcome: JoinOutcome = {
    communityId,
    listKinds: written,
    guestbook: "published",
    ...(refused > 0 ? { refusedChannels: refused } : {}),
  };
  if (joinStands) {
    // A catch-up adds keys to a membership whose Join already stands.
    outcome.guestbook = "standing";
    return outcome;
  }
  try {
    await publishGuestbookJoin(bundle, pubkey, signer);
  } catch (error) {
    outcome.guestbook = "failed";
    outcome.guestbookError =
      error instanceof Error ? error.message : String(error);
  }
  return outcome;
}

/**
 * Publish the member's own word that they are here (CORD-02 §5).
 *
 * Self-signed inside the seal, wrapped at the Guestbook's address under the
 * community root every member holds — necessarily member-writable, unlike the
 * Control Plane, because a Join is nobody else's statement to make.
 */
async function publishGuestbookJoin(
  bundle: InviteBundle,
  pubkey: string,
  signer: JoinSigner,
): Promise<void> {
  const group = guestbookGroupKey(
    hex32(bundle.community_root),
    hex32(bundle.community_id),
    BigInt(bundle.root_epoch),
  );
  const rumor = buildRumor({
    kind: JOIN_RUMOR.kind,
    content: JOIN_RUMOR.content,
    tags: joinTags(bundle),
    pubkey,
    ms: Date.now(),
  });
  const seal = await sealRumor(rumor, KIND_SEAL_ENCRYPTED, group, signer);
  const wrap = wrapSeal(seal, group);
  const relays = capRelays(Array.isArray(bundle.relays) ? bundle.relays : []);
  await publishWrap(relays, wrap);
}
