import type { GroupRole } from "@/lib/nip29/roles";
import type { GroupFlags } from "@/lib/nip29/flags";
import type { RelayLoadState } from "@/lib/relay-subscription";
import type { NostrEvent } from "./nostr";
import type { EventPointer, AddressPointer } from "nostr-tools/nip19";
import type { OnchainZapClaim } from "@/lib/onchain-zap";

/**
 * Event kinds that are considered chat messages across all protocols
 * Used for filtering and validating chat-related events
 */
export const CHAT_KINDS = [
  9, // NIP-29: Group chat messages
  9321, // NIP-61: Nutzaps (ecash zaps in groups/live chats)
  1311, // NIP-53: Live chat messages
  9735, // NIP-57: Zap receipts (part of chat context)
  1111, // NIP-22: Comments
] as const;

/**
 * Chat protocol identifier
 */
export type ChatProtocol =
  | "nip-17"
  | "nip-28"
  | "nip-29"
  | "nip-53"
  | "nip-10"
  | "nip-22"
  /** Concord (CORD-01…08) — E2E-encrypted community channels. */
  | "concord";

/**
 * Conversation type
 */
export type ConversationType =
  "dm" | "channel" | "group" | "live-chat" | "comment-thread";

/**
 * Participant role in a conversation
 */
export type ParticipantRole = "admin" | "moderator" | "member" | "host" | "op";

/**
 * Participant in a conversation
 */
export interface Participant {
  pubkey: string;
  role?: ParticipantRole;
  /**
   * The role names the protocol itself gave this person, unflattened — a
   * NIP-29 relay's `ceo` or `gardener`. `role` stays the coarse rank the UI
   * sorts and gates on; this is what it shows.
   */
  roles?: GroupRole[];
  permissions?: string[];
}

/**
 * Live activity metadata for NIP-53
 */
export interface LiveActivityMetadata {
  status: "planned" | "live" | "ended";
  streaming?: string;
  recording?: string;
  starts?: number;
  ends?: number;
  hostPubkey: string;
  currentParticipants?: number;
  totalParticipants?: number;
  hashtags: string[];
  relays: string[];
  goal?: string; // Event ID of a kind 9041 zap goal
}

/**
 * Protocol-specific conversation metadata
 */
export interface ConversationMetadata {
  /**
   * Concord Nicknames (CORD-04 §10): member pubkey → the name this community
   * shows for them. Untrusted relay content, already cut to the spec's 32
   * scalar values with control characters refused. Rendered only through
   * `NicknameProvider`, so it can never leak into another window.
   */
  nicknames?: Record<string, string>;
  // NIP-28 channel
  channelEvent?: NostrEvent; // kind 40 creation event

  // NIP-29 group
  groupId?: string; // host'group-id format
  relayUrl?: string; // Relay URL for single-relay protocols
  description?: string; // Group/thread description
  icon?: string; // Group icon/picture URL
  /**
   * The event whose content the title was cut from, when it was.
   *
   * A thread is named for its root note's first line, and that line is raw
   * content: `nostr:npub1…`, `nostr:nevent1…` and media URLs. The string
   * `title` stays for plain-text uses; the header renders this instead, so the
   * references resolve.
   */
  titleEvent?: NostrEvent;
  /**
   * Whether this room takes text messages at all.
   *
   * A NIP-29 group states its `supported_kinds`, and a group that lists none is
   * an AV-only space: the relay will reject a kind 9 and the reader should not
   * be offered a box to type one into. Absent means yes — every other protocol
   * here, and every group that has not said otherwise.
   */
  acceptsMessages?: boolean;
  /** Replaces the composer with this one-line notice: posting isn't offered. */
  composerNotice?: string;
  /**
   * No private zap is offered here even with a composer: a restricted Concord
   * channel judges the zap's sealed announcement only after the payment.
   */
  withholdPrivateZaps?: boolean;
  /** The roles a NIP-29 relay says it supports (`kind:39003`), if it says. */
  groupRoles?: GroupRole[];
  /**
   * A NIP-29 group's access flags, when its relay published a `kind:39000`.
   * Each restricts NON-members, so they matter together with
   * `viewerIsMember`.
   */
  groupFlags?: GroupFlags;
  /**
   * Whether the reader is a member of this NIP-29 group. Undefined for every
   * other protocol — "unknown" must not read as "no".
   */
  viewerIsMember?: boolean;
  /**
   * The invite code this group was opened with (`naddr1…?invite=`), sent in
   * the `code` tag of a join request. What lets a `closed` group be joined.
   */
  inviteCode?: string;

  // NIP-53 live chat
  activityAddress?: {
    kind: number;
    pubkey: string;
    identifier: string;
  };
  liveActivity?: LiveActivityMetadata;

  // NIP-17 DM
  encrypted?: boolean;
  giftWrapped?: boolean;

  // Concord: the channel's own id. Not an address — a channel lives at a
  // derived pubkey and cannot be typed back in — but it identifies the channel
  // everywhere else, so it is offered for copying.
  channelId?: string;

  // NIP-10 thread
  rootEventId?: string; // Thread root event ID
  providedEventId?: string; // Original event from nevent (may be reply)
  threadDepth?: number; // Approximate depth of thread
  relays?: string[]; // Relays for this conversation

  // NIP-22 comment thread
  commentRootType?: "event" | "address" | "external";
  commentRootEventId?: string;
  commentRootAddress?: { kind: number; pubkey: string; identifier: string };
  commentRootExternal?: string;
  commentRootKind?: string; // K tag value ("30023", "web", "hashtag", etc.)
}

/**
 * Generic conversation abstraction
 * Works across all messaging protocols
 */
export interface Conversation {
  id: string; // Protocol-specific identifier
  type: ConversationType;
  protocol: ChatProtocol;
  title: string;
  participants: Participant[];
  metadata?: ConversationMetadata;
  lastMessage?: Message;
  unreadCount: number;
}

/**
 * Message metadata (reactions, zaps, encryption status, etc.)
 */
export interface MessageMetadata {
  encrypted?: boolean;
  /**
   * Encrypted, but not private about WHO or WHEN.
   *
   * A NIP-04 direct message hides its content and nothing else: the author,
   * the recipient and the timing are plain on a public event that any relay
   * carried. Rendering one under the same chrome as a gift-wrapped message
   * would claim a guarantee it does not have, so the row says so.
   */
  legacy?: boolean;
  reactions?: NostrEvent[];
  zaps?: NostrEvent[];
  deleted?: boolean;
  /**
   * Who removed it, when the removal was an act of MODERATION.
   *
   * Set only where a protocol can prove a third party took the message down.
   * An author deleting their own message leaves this absent — and generally
   * leaves no row at all — because naming the erasure is the opposite of
   * honouring it.
   */
  deletedBy?: string;
  hidden?: boolean; // NIP-28 channel hide
  /**
   * Shown collapsed by default, expandable, never removed: a Concord post its
   * author couldn't make in this Channel by the Roster as it stands, or made
   * while a Timeout of theirs ran (CORD-04 §8). Not a removal, so nobody is
   * named. `unauthorized`: a restricted Channel's post its Writers ledger
   * doesn't stand behind, shown only to a reader who manages the Channel
   * (CORD-03 §1 "Held posts").
   */
  collapsed?: "no-permission" | "timed-out" | "unauthorized";
  /**
   * Concord role mentions this message honours (CORD-03 §3, CORD-04 §8):
   * each renders as `@name` where the text carries it. `notifies` says whether
   * it pings the Role's holders.
   */
  roleMentions?: Array<{
    id: string;
    name: string;
    color: number;
    notifies: boolean;
  }>;
  /** It pings the reader through a Role they hold. */
  mentionsReaderByRole?: boolean;
  // Zap-specific metadata (for type: "zap" messages)
  zapAmount?: number; // Amount in sats
  zapRecipient?: string; // Pubkey of zap recipient
  /**
   * A kind-8333 on-chain zap, as the event states it.
   *
   * The amount inside is `claimedSats` — the SENDER'S OWN FIGURE, since an
   * 8333 is signed by the payer rather than by a recipient's provider. It is
   * not verified and MUST NOT be rendered. Only `OnchainZapAmount` may turn
   * one of these into a number, and only after summing the transaction's real
   * outputs. That is also why `zapAmount` stays unset on an on-chain row:
   * `ChatViewer` prints that field directly, so an on-chain claim landing
   * there would be displayed unchecked.
   */
  onchainZap?: OnchainZapClaim;
  // NIP-61 nutzap-specific metadata
  nutzapUnit?: string; // Unit for nutzap amount (sat, usd, eur, etc.)
  /**
   * Public git activity interleaved into a chat, for a Concord channel attached
   * to a NIP-34 repository. Present only on `type: "system"` rows.
   */
  git?: {
    /** What happened, already in words: "opened issue", "closed", … */
    action: string;
    /** The ticket's own title or subject, when it has one. */
    subject?: string;
    /** The event the row is about — an issue, a patch, or a status. */
    pointer: EventPointer;
    /** For a status row, the ticket it names. */
    ticket?: EventPointer;
  };
}

/**
 * Message type - system messages for events like join/leave, user messages for chat, zaps for stream tips
 */
export type MessageType = "user" | "system" | "zap";

/**
 * Generic message abstraction
 * Works across all messaging protocols
 */
export interface Message {
  id: string;
  conversationId: string;
  author: string; // pubkey
  content: string;
  timestamp: number;
  type?: MessageType; // Defaults to "user" if not specified
  replyTo?: EventPointer | AddressPointer; // Parent message pointer with relay hints
  /**
   * The message this one's thread hangs off, when the wire states it.
   *
   * Absent means the format carries only an immediate parent — NIP-29's `q`, a
   * NIP-17 `e` written before the markers — and the root has to be walked
   * client-side through whatever is loaded. Present is always preferred: a walk
   * stops at the edge of the window, and this does not.
   */
  threadRoot?: string;
  metadata?: MessageMetadata;
  protocol: ChatProtocol;
  event: NostrEvent; // Original Nostr event for verification
  /**
   * Where an OUTGOING message has got to, when the protocol tracks that.
   *
   * Absent is the normal case and means delivered — a message only carries this
   * while it is still the sender's problem. `"sending"` is queued and being
   * attempted, `"failed"` is queued and waiting for a retry the reader can
   * trigger. A row with this set exists nowhere but the sender's own device.
   */
  delivery?: "sending" | "failed";
}

/**
 * NIP-29 group identifier
 */
export interface GroupIdentifier {
  type: "group";
  /** Group ID (e.g., "bitcoin-dev") */
  value: string;
  /** Relay URL where the group is hosted (required for NIP-29) */
  relays: string[];
  /** Invite code from an `naddr1…?invite=<code>` reference, if it carried one. */
  invite?: string;
}

/**
 * Concord channel identifier (CORD-03).
 *
 * Both halves are raw hex and both are MEANINGLESS without the key material the
 * viewer's Community List holds — a channel id addresses nothing on its own, and
 * the stream it lives at derives from a secret. That is why this is never typed
 * by a user: it is produced by the community viewer from the folded channel
 * list, and `chat` resolves a community by NAME or id prefix against the
 * local vault instead.
 */
export interface ConcordIdentifier {
  type: "concord";
  /** community_id, lowercase hex. */
  communityId: string;
  /** channel id, lowercase hex. */
  channelId: string;
}

/**
 * NIP-53 live activity identifier
 */
export interface LiveActivityIdentifier {
  type: "live-activity";
  /** Address pointer for the live activity */
  value: {
    kind: 30311;
    pubkey: string;
    identifier: string;
  };
  /** Relay hints from naddr encoding */
  relays?: string[];
}

/**
 * NIP-17 direct message identifier (resolved pubkey)
 */
export interface DMIdentifier {
  type: "dm-recipient" | "chat-partner";
  /**
   * Who the conversation is with: one hex pubkey, or several colon-joined for
   * a group. The adapter adds the viewer and sorts — a conversation id has to
   * be the same string on both sides — so the order here does not matter.
   */
  value: string;
  /** Relay hints */
  relays?: string[];
}

/**
 * NIP-28 channel identifier (future)
 */
export interface ChannelIdentifier {
  type: "channel";
  /** Channel creation event ID or address */
  value: string;
  /** Relay hints */
  relays?: string[];
}

/**
 * Group list identifier (kind 10009)
 * Used to open multi-room chat interface
 */
export interface GroupListIdentifier {
  type: "group-list";
  /** Address pointer for the group list (kind 10009) */
  value: {
    kind: 10009;
    pubkey: string;
    identifier: string;
  };
  /** Relay hints from naddr encoding */
  relays?: string[];
}

/**
 * NIP-10 thread identifier (kind 1 note thread)
 */
export interface ThreadIdentifier {
  type: "thread";
  /** Event pointer to the provided event (may be root or a reply) */
  value: {
    id: string;
    relays?: string[];
    author?: string;
    kind?: number;
  };
  /** Relay hints from nevent encoding */
  relays?: string[];
}

/**
 * NIP-22 comment identifier (catch-all for non-kind-1 events)
 * Supports event roots, addressable event roots, and external identifier roots
 */
export interface CommentIdentifier {
  type: "comment";
  value: {
    /** Event ID for event roots (nevent/note) */
    eventId?: string;
    /** Address pointer for addressable event roots (naddr) */
    address?: { kind: number; pubkey: string; identifier: string };
    /** External identifier for I-tag roots (URL, hashtag, podcast GUID, etc.) */
    external?: string;
    /** Relay hints */
    relays?: string[];
    /** Author pubkey hint */
    author?: string;
    /** Event kind hint (may be 1111 if opened from a comment) */
    kind?: number;
  };
  relays?: string[];
}

/**
 * Protocol-specific identifier - discriminated union
 * Returned by adapter parseIdentifier()
 */
/**
 * No conversation at all: bare `chat`, which opens the browser.
 *
 * Deliberately OUTSIDE `ProtocolIdentifier`. It is the absence of a protocol,
 * not one more of them, and every consumer of that union reads a `value` off
 * whatever it is handed — a member without one would make each of them prove a
 * case that no adapter can ever produce. It reaches `WindowRenderer` through
 * `props.identifier`, which is the untyped window bag, and is the marker that
 * tells a window that named nothing apart from one whose props failed to load.
 */
export interface BrowserIdentifier {
  type: "browser";
}

export type ProtocolIdentifier =
  | ConcordIdentifier
  | GroupIdentifier
  | LiveActivityIdentifier
  | DMIdentifier
  | ChannelIdentifier
  | GroupListIdentifier
  | ThreadIdentifier
  | CommentIdentifier;

/**
 * Chat command parsing result
 */
export interface ChatCommandResult {
  protocol: ChatProtocol;
  identifier: ProtocolIdentifier;
  adapter: any; // Will be ChatProtocolAdapter but avoiding circular dependency
}

/**
 * Message loading options
 */
export interface LoadMessagesOptions {
  /** Initial relay read outcome; may recover after late authentication/EOSE. */
  onStatus?: (state: RelayLoadState) => void;
  limit?: number;
  before?: number; // Unix timestamp
  after?: number; // Unix timestamp
}

/**
 * Conversation creation parameters
 */
export interface CreateConversationParams {
  type: ConversationType;
  title?: string;
  participants: string[]; // pubkeys
  metadata?: Record<string, any>;
}

/**
 * Chat capabilities - what features a protocol supports
 */
export interface ChatCapabilities {
  supportsEncryption: boolean;
  /**
   * The viewer can delete their OWN messages through
   * `ChatProtocolAdapter.deleteMessage`. Absent means the protocol has no
   * self-delete surface here — not that deletion is impossible in it.
   */
  supportsDeletion?: boolean;
  supportsThreading: boolean;
  supportsModeration: boolean;
  supportsRoles: boolean;
  supportsGroupManagement: boolean;
  canCreateConversations: boolean;
  requiresRelay: boolean;
  /**
   * Where the composer's @-autocomplete should look.
   *
   * `"roster"` means this protocol knows exactly who is in the room and the
   * suggestions must come from there — a closed community, where the global
   * profile index offers strangers who will never read the message and omits
   * members who have no cached profile. Absent means the global index, which is
   * the right answer for a public thread.
   */
  mentionSuggestions?: "roster";
  /**
   * Outgoing messages carry a `delivery` state, and the adapter offers
   * `retrySend`/`discardSend` for the ones that are stuck. Absent means a send
   * either succeeds or throws, with nothing to show afterwards.
   */
  supportsDeliveryStatus?: boolean;
  /**
   * Message ids in this protocol exist on no relay.
   *
   * A NIP-17 message is an unsigned rumor inside a gift wrap: its id is
   * meaningful only to the people in the conversation. Any affordance that
   * hands that id outward — opening the event, copying an `nevent`, fetching
   * reactions — turns it into a query that announces the conversation happened
   * to whichever relay hears it. Absent means the ordinary case: a public,
   * addressable event.
   */
  messageIdsArePrivate?: boolean;
}
