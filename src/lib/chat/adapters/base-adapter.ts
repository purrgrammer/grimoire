import type { GroupMetadataEdit } from "@/lib/nip29/moderation";
import type { Observable, Subscription } from "rxjs";
import type { EventPointer, AddressPointer } from "nostr-tools/nip19";
import type {
  Conversation,
  Message,
  ProtocolIdentifier,
  ChatCapabilities,
  ChatProtocol,
  ConversationType,
  LoadMessagesOptions,
  CreateConversationParams,
} from "@/types/chat";
import type { NostrEvent } from "@/types/nostr";
import type { EmojiTag } from "@/lib/emoji-helpers";
import type {
  ChatAction,
  ChatActionContext,
  ChatActionResult,
  GetActionsOptions,
} from "@/types/chat-actions";

/**
 * Zap configuration for chat messages
 * Defines how zap requests should be constructed for protocol-specific tagging
 */
/**
 * A settled Lightning payment, with the proof a private zap rests on.
 *
 * The preimage is the whole point: `sha256(preimage)` is the invoice's payment
 * hash, so anyone holding both can verify the payment locally without asking a
 * provider, a relay or an indexer (CORD.md §"Private Zaps").
 */
export interface ZapPayment {
  amountMsats: number;
  bolt11: string;
  /** 64 lowercase hex characters, as the wallet returned them. */
  preimage: string;
  /** The zap comment. It reaches the protocol, never the LNURL provider. */
  comment: string;
  /**
   * NIP-30 emoji the comment uses. Carried like any message's, or the comment
   * arrives as a bare `:shortcode:` with nothing to resolve it against.
   */
  emojiTags?: EmojiTag[];
}

export interface ZapConfig {
  /** Whether zapping is supported for this message/conversation */
  supported: boolean;
  /** Reason why zapping is not supported (if supported=false) */
  unsupportedReason?: string;
  /** Recipient pubkey (who receives the sats) */
  recipientPubkey: string;
  /** Event being zapped for e-tag (e.g., chat message) */
  eventPointer?: {
    id: string;
    author?: string;
    relays?: string[];
  };
  /** Addressable event context for a-tag (e.g., live activity) */
  addressPointer?: {
    kind: number;
    pubkey: string;
    identifier: string;
    relays?: string[];
  };
  /** Custom tags to include in the zap request (beyond standard p/amount/relays) */
  customTags?: string[][];
  /** Relays where the zap receipt should be published */
  relays?: string[];
}

/**
 * Blob attachment metadata for imeta tags (NIP-92)
 */
export interface BlobAttachmentMeta {
  /** The URL of the blob */
  url: string;
  /** SHA256 hash of the blob content */
  sha256: string;
  /** MIME type of the blob */
  mimeType?: string;
  /** Size in bytes */
  size?: number;
  /** Blossom server URL */
  server?: string;
  /**
   * AES-GCM parameters, when the blob at `url` is CIPHERTEXT.
   *
   * Concord attachments are encrypted before upload, so the host never holds
   * the plaintext. These travel in the message's `imeta` and are the only copy
   * — losing them makes the blob permanently unreadable.
   */
  encryption?: {
    algorithm: "aes-gcm";
    key: string;
    nonce: string;
    /** SHA-256 of the plaintext, so a swapped blob fails closed. */
    ox: string;
  };
  /**
   * The plaintext's MIME. The server's own `m` describes the ciphertext, which
   * tells a reader nothing about what it will find inside.
   */
  originalMime?: string;
}

/**
 * Options for sending a message
 */
export interface SendMessageOptions {
  /** Event ID being replied to */
  replyTo?: string;
  /** NIP-30 custom emoji tags */
  emojiTags?: EmojiTag[];
  /** Blob attachments for imeta tags (NIP-92) */
  blobAttachments?: BlobAttachmentMeta[];
}

/**
 * Abstract base class for all chat protocol adapters
 *
 * Each adapter implements protocol-specific logic for:
 * - Identifier parsing and resolution
 * - Message loading and sending
 * - Conversation management
 * - Protocol capabilities
 *
 * Adapters manage their own relay subscriptions. Call cleanup() when
 * a conversation is closed to prevent memory leaks.
 */
export abstract class ChatProtocolAdapter {
  abstract readonly protocol: ChatProtocol;
  abstract readonly type: ConversationType;

  /** Active relay subscriptions by conversation ID */
  protected subscriptions = new Map<string, Subscription>();

  /**
   * Cleanup subscriptions for a specific conversation
   * Should be called when a chat window is closed
   */
  cleanup(conversationId: string): void {
    const sub = this.subscriptions.get(conversationId);
    if (sub) {
      sub.unsubscribe();
      this.subscriptions.delete(conversationId);
    }
  }

  /**
   * Cleanup all subscriptions
   * Should be called when the adapter is no longer needed
   */
  cleanupAll(): void {
    this.subscriptions.forEach((sub) => sub.unsubscribe());
    this.subscriptions.clear();
  }

  /**
   * Parse an identifier string to determine if this adapter can handle it
   * Returns null if the identifier doesn't match this protocol
   */
  abstract parseIdentifier(input: string): ProtocolIdentifier | null;

  /**
   * Resolve a protocol identifier into a full Conversation object
   * May involve fetching metadata from relays
   */
  abstract resolveConversation(
    identifier: ProtocolIdentifier,
  ): Promise<Conversation>;

  /**
   * The composer's gate as it moves while the conversation is open: emits
   * `{ notice, withholdPrivateZaps }` (a notice withholds the composer; none
   * offers it) whenever it changes. Optional: an adapter without one keeps the gate the
   * conversation resolved with (`metadata.composerNotice`).
   */
  composerGate$?(
    identifier: ProtocolIdentifier,
  ): Observable<{ notice?: string; withholdPrivateZaps?: boolean }> | undefined;

  /**
   * Load messages for a conversation
   * Returns an Observable that emits message arrays as they arrive
   */
  abstract loadMessages(
    conversation: Conversation,
    options?: LoadMessagesOptions,
  ): Observable<Message[]>;

  /**
   * Load more historical messages (pagination)
   */
  abstract loadMoreMessages(
    conversation: Conversation,
    before: number,
  ): Promise<Message[]>;

  /**
   * Send a message to a conversation
   * Returns when the message has been published
   */
  abstract sendMessage(
    conversation: Conversation,
    content: string,
    options?: SendMessageOptions,
  ): Promise<void>;

  /**
   * Send a reaction (kind 7) to a message
   * @param conversation - The conversation context
   * @param messageId - The event ID being reacted to
   * @param emoji - The reaction emoji (unicode or :shortcode:)
   * @param customEmoji - Optional NIP-30 custom emoji metadata
   */
  abstract sendReaction(
    conversation: Conversation,
    messageId: string,
    emoji: string,
    customEmoji?: EmojiTag,
  ): Promise<void>;

  /**
   * Delete one of the viewer's OWN messages.
   *
   * Optional: only adapters advertising `supportsDeletion` implement it, and the
   * UI offers it only for the viewer's own messages. Deleting someone ELSE's
   * message is moderation, which is a different capability.
   */
  deleteMessage?(conversation: Conversation, messageId: string): Promise<void>;

  /**
   * Pin a message into the conversation's pin list, replacing it whole.
   *
   * Optional — only NIP-29 groups define a pin list (`kind:9010` /
   * `kind:39005`). Feature-detected the same way as `deleteMessage`, and the
   * UI gates it to the group's admins/moderators; the relay is the actual
   * enforcer.
   */
  pinMessage?(conversation: Conversation, messageId: string): Promise<void>;

  /** The inverse of {@link pinMessage}. */
  unpinMessage?(conversation: Conversation, messageId: string): Promise<void>;

  /**
   * Repoint the reader's saved entry for this conversation at another relay.
   * NIP-29 only: a group that moved keeps its id and changes its relay.
   */
  moveGroupBookmark?(
    conversation: Conversation,
    toRelayUrl: string,
  ): Promise<void>;

  /**
   * Moderation — acting on OTHER people's messages and membership. Optional and
   * feature-detected like the pin list; only NIP-29 defines them (`kind:9005`,
   * `9001`, `9000`, `9002`). The UI offers them to the group's admins and
   * moderators, and the relay decides.
   */
  removeMessage?(conversation: Conversation, messageId: string): Promise<void>;
  removeMember?(conversation: Conversation, pubkey: string): Promise<void>;
  putMember?(
    conversation: Conversation,
    pubkey: string,
    roles?: string[],
  ): Promise<void>;
  editGroupMetadata?(
    conversation: Conversation,
    edit: GroupMetadataEdit,
  ): Promise<void>;

  /**
   * Announce a settled Lightning payment as a zap ON THIS PROTOCOL, rather than
   * as a public NIP-57 receipt.
   *
   * Optional, and its presence is what selects the private zap flow: a sealed
   * protocol cannot use NIP-57 at all — the receipt is a public event naming the
   * recipient, the amount and the message id, published by the recipient's
   * wallet provider to relays that would then know the conversation happened.
   * An adapter implementing this takes the announcement into its own transport;
   * one that does not gets the public flow through {@link getZapConfig}.
   */
  sendZap?(
    conversation: Conversation,
    messageId: string,
    payment: ZapPayment,
  ): Promise<void>;

  /**
   * Try a queued message again, now.
   *
   * `messageId` is the id of the row the timeline is showing with a `delivery`
   * state — which is NOT a message id on any relay, because the message never
   * reached one. Optional: only adapters advertising `supportsDeliveryStatus`
   * have anything to retry, and the UI feature-detects.
   */
  retrySend?(conversation: Conversation, messageId: string): Promise<void>;

  /** Give up on a queued message and forget it. Same id as `retrySend`. */
  discardSend?(conversation: Conversation, messageId: string): Promise<void>;

  /**
   * How far into this conversation the viewer has read, in unix SECONDS.
   *
   * Optional, and read state is per-PROTOCOL by nature: there is no wire format
   * for it in any of these NIPs, so an adapter that implements this is saying it
   * has somewhere local to keep the stamp. 0 means "never read", which is not
   * the same as "all read" — see the divider, which deliberately shows nothing
   * for a channel the viewer has never opened.
   */
  getLastRead?(conversation: Conversation): Promise<number>;

  /**
   * Mark this conversation read up to `timestampSecs`.
   *
   * The caller passes the newest message it has LOADED. An adapter may stamp
   * higher: what the viewer can see and what is unread are not the same set
   * whenever the protocol hides rows (moderation, expiry, key rotation), and a
   * stamp that cannot reach the hidden rows is a badge no user action clears.
   * Stamping is expected to be monotonic — never move a conversation backwards.
   */
  markRead?(conversation: Conversation, timestampSecs: number): Promise<void>;

  /**
   * Get the capabilities of this protocol
   * Used to determine which UI features to show
   */
  abstract getCapabilities(): ChatCapabilities;

  /**
   * Load a replied-to message by pointer (event ID with optional relay hints)
   * First checks EventStore, then fetches from protocol-specific relays if needed
   * Returns null if event cannot be loaded
   */
  abstract loadReplyMessage(
    conversation: Conversation,
    pointer: EventPointer | AddressPointer,
  ): Promise<NostrEvent | null>;

  /**
   * Load list of all conversations for this protocol
   * Optional - not all protocols support conversation lists
   */
  loadConversationList?(): Observable<Conversation[]>;

  /**
   * Create a new conversation
   * Optional - not all protocols support creation
   */
  createConversation?(params: CreateConversationParams): Promise<Conversation>;

  /**
   * Join an existing conversation
   * Optional - only for protocols with join semantics (groups)
   */
  joinConversation?(conversation: Conversation): Promise<void>;

  /**
   * Leave a conversation
   * Optional - only for protocols with leave semantics (groups)
   */
  leaveConversation?(conversation: Conversation): Promise<void>;

  /**
   * Get zap configuration for a message
   * Returns configuration for how zap requests should be constructed,
   * including protocol-specific tagging (e.g., a-tag for live activities)
   *
   * Default implementation returns unsupported.
   * Override in adapters that support zapping.
   *
   * @param message - The message being zapped
   * @param conversation - The conversation context
   * @returns ZapConfig with supported=true and tagging info, or supported=false with reason
   */
  getZapConfig(_message: Message, _conversation: Conversation): ZapConfig {
    return {
      supported: false,
      unsupportedReason: "Zaps are not supported for this protocol",
      recipientPubkey: "",
    };
  }

  /**
   * Get available actions for this protocol
   * Actions are protocol-specific slash commands like /join, /leave, etc.
   * Can be filtered based on conversation and user context
   * Returns empty array by default
   */
  getActions(_options?: GetActionsOptions): ChatAction[] {
    return [];
  }

  /**
   * Execute a chat action by name
   * Returns error if action not found
   */
  async executeAction(
    actionName: string,
    context: ChatActionContext,
  ): Promise<ChatActionResult> {
    // Get actions with context for validation
    const action = this.getActions({
      conversation: context.conversation,
      activePubkey: context.activePubkey,
    }).find((a) => a.name === actionName);

    if (!action) {
      return {
        success: false,
        message: `Unknown action: /${actionName}`,
      };
    }

    return action.handler(context);
  }
}
