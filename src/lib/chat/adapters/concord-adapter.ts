/**
 * Concord chat adapter — one channel of one community (CORD-03).
 *
 * Unlike every other adapter here, this one does NOT subscribe to relays for
 * messages. Concord traffic is opaque kind-1059 wraps, so a wrap is decrypted
 * once at ingest and the recovered rumor is stored; the timeline then reads back
 * out of Dexie as an ordinary indexed query with no crypto. `loadMessages`
 * therefore emits from the STORE, and live delivery arrives as a doorbell from
 * the wire (`c2:<channel>`) rather than as events on a socket this adapter owns.
 * The backfill it kicks alongside is for HISTORY — paging backwards — not for
 * new messages.
 *
 * Sending is PUBLISH-FIRST: build, seal, wrap, publish, and only then write to
 * the store. The invariant that buys is that **`concordRumors` never holds a
 * message no relay accepted** — a row in the store means it was delivered, and
 * nothing in the timeline's history can be a message that only ever existed
 * here.
 *
 * A message still in flight is not written into the store, then. It lives in
 * the OUTBOX (`concord-outbox.ts`), a separate table, and is merged into the
 * emitted timeline carrying a `delivery` state the reader can see and act on.
 * So `sendMessage` resolves once the message is QUEUED rather than once it is
 * delivered: the composer clears immediately, a failure shows up as a badge
 * with Retry and Discard beside it instead of as a toast that took the text
 * with it, and a send attempted with no connection survives until there is one.
 * Every pre-queue refusal — signed out, banned, dissolved, rate-limited, an
 * unresolvable reply parent, a signer that will not answer — still throws, and
 * that is exactly when putting the text back in the composer is right.
 *
 * **Reactions and self-deletes are unchanged**, deliberately: they publish
 * first and throw on failure, with nothing queued. A queued reaction would need
 * a UI surface of its own and an answer to "react to a message that was deleted
 * while you were offline" that no CORD document gives, and a self-delete that
 * resolved optimistically would let the context menu say "Message deleted"
 * about a message that is still there. So only messages queue — which is also
 * what lets the timeline merge treat every outbox row as a message row.
 */

import { subscribeWriterKeys } from "@/services/concord-writer-keys";
import {
  armWriterRoute,
  routeWriterWrite,
  writerComposerNotice,
} from "@/services/concord-writer-send";
import {
  debounceTime,
  distinctUntilChanged,
  filter,
  from,
  Observable,
  ReplaySubject,
  switchMap,
} from "rxjs";
import type { AddressPointer, EventPointer } from "nostr-tools/nip19";

import {
  chatModerationOf,
  writerContextOf,
  type WriterContext,
  type CollapseReason,
  isTimelinePostKind,
  foldTimeline,
  type OpenedChat,
  type ReactionEntry,
} from "@/lib/concord/chat";
import { filterEpochCutoff } from "@/lib/concord/chat";
import type { OpenedEvent } from "@/lib/concord/stream";
import { KIND_COMMENT, KIND_ONCHAIN_ZAP, KIND_ZAP } from "@/lib/concord/kinds";
import { ONCHAIN_ZAP_PREFIX, type OnchainZapClaim } from "@/lib/onchain-zap";
import { zapRumorTags, type ZapEntry } from "@/lib/concord/zaps";
import type { BlobAttachmentMeta } from "./base-adapter";
import type { FoldedControl } from "@/lib/concord/control";
import { channelGitRepositories } from "@/lib/concord/git";
import { gitActivityRows } from "@/lib/concord/git-activity";
import {
  GIT_ACTIVITY_KINDS,
  startChannelGitActivity,
  stopAllGitActivity,
  stopChannelGitActivity,
} from "@/services/concord-git-activity";
import eventStore from "@/services/event-store";
import type { Channel, Community } from "@/lib/concord/types";
import {
  channelScope,
  foldScope,
  guestbookScope,
  onWireScope,
} from "@/lib/concord/wire-bus";
import {
  readStoredRoster,
  readWriterDepartures,
  rosterParticipants,
  syncRoster,
} from "@/services/concord-members";
import {
  buildChatSend,
  type BuildChatSendOptions,
  type ReplyParent,
} from "@/lib/concord/send";
import {
  consumeSend,
  isRateLimitedKind,
  SendRateLimitError,
} from "@/lib/concord/send-rate-limit";
import {
  KIND_DELETE,
  KIND_EDIT,
  KIND_MESSAGE,
  KIND_REACTION,
} from "@/lib/concord/kinds";
import { Permissions } from "@/lib/concord/roles";
import {
  channelPermissionsOf,
  nicknamesOf,
  RESTRICTED_POSTING_NOTICE,
  writerRouting,
  writesMoveAway,
  timeoutRunsAt,
  timeoutsOf,
  type MemberTimeout,
} from "@/lib/concord/roles-v2";
import { messageExpirationOf } from "@/lib/concord/disappearing";
import { extractMentionTags } from "@/lib/chat/mentions";
import { timelineSignature } from "@/lib/chat/timeline-signature";
import { emitWireScopes } from "@/lib/concord/wire-bus";
import { syncChannel } from "@/services/concord-channel-sync";
import {
  resolveChannel,
  type ResolvedChannel,
} from "@/services/concord-channel-resolve";
import { publishWrap } from "@/services/concord-publish";
import {
  DISSOLVED_POSTING_NOTICE,
  dissolvedAt,
} from "@/services/concord-dissolution";
import {
  drainOutbox,
  enqueueOutbox,
  holdOutboxRow,
  markOutboxFailed,
  outboxForChannel,
  removeOutbox,
  retryOutbox,
} from "@/services/concord-outbox";
import type { ChannelUnread } from "@/services/concord-rumor-store";
import { readRowJudges, type RowStands } from "@/services/concord-writer-judge";
import {
  channelAuthors,
  channelUnreadSummary,
  queryChannelRumors,
  queryLiveGuestbook,
  readChannelRumor,
  writeChatRumors,
} from "@/services/concord-rumor-store";
import { holdReleaseAtMs } from "@/lib/concord/clock";
import {
  CONCORD_READ_MAX_FUTURE_SECS,
  markChannelRead,
  readLastRead,
} from "@/services/concord-reads";
import accountManager from "@/services/accounts";
import {
  heldRolesOf,
  roleMentionContextOf,
  roleMentionsOf,
} from "@/lib/concord/role-mentions";
import type {
  ChatCapabilities,
  ConcordIdentifier,
  Conversation,
  LoadMessagesOptions,
  Message,
  Participant,
  ProtocolIdentifier,
} from "@/types/chat";
import type { NostrEvent } from "@/types/nostr";
import type { EmojiTag } from "@/lib/emoji-helpers";

import {
  ChatProtocolAdapter,
  type SendMessageOptions,
  type ZapPayment,
} from "./base-adapter";

/** How many timeline rows one page holds. */
const PAGE_ROWS = 200;

/** `communityId:channelId` — the Conversation id, and the emitter key. */
/** What `composerGate$` emits. */
type Gate = { notice?: string; withholdPrivateZaps?: boolean };

const conversationIdOf = (id: ConcordIdentifier) =>
  `${id.communityId}:${id.channelId}`;

function parseConversationId(conversationId: string): ConcordIdentifier | null {
  const [communityId, channelId] = conversationId.split(":");
  if (!/^[0-9a-f]{64}$/.test(communityId ?? "")) return null;
  if (!/^[0-9a-f]{64}$/.test(channelId ?? "")) return null;
  return { type: "concord", communityId, channelId };
}

export class ConcordAdapter extends ChatProtocolAdapter {
  readonly protocol = "concord" as const;
  readonly type = "group" as const;

  /**
   * Per-conversation emitters, so a backfill can push into a live timeline.
   *
   * A ReplaySubject(1) rather than a BehaviorSubject seeded with `[]`:
   * ChatViewer reads an undefined stream as "still loading" and an empty array
   * as "no messages yet", so seeding it would flash
   * "No messages yet. Start the conversation!" over a channel that is merely
   * still being read. Replaying the last value is what makes re-entering a
   * channel paint instantly.
   */
  private timelines = new Map<string, ReplaySubject<Message[]>>();

  /** Conversations whose read+backfill has already been kicked off. */
  private started = new Set<string>();

  /** Last emitted timeline signature per conversation (see {@link publish}). */
  private lastEmitted = new Map<string, string>();

  /** Wire-bus unsubscribes, one per live conversation. */
  private doorbells = new Map<string, () => void>();

  /**
   * One timer per conversation, armed for the nearest HELD message (CORD-03
   * §3): a message dated ahead of the clock that the fold withheld. When it
   * comes due the channel's wire scope is rung, exactly as a fresh arrival
   * rings it — so the doorbell above repaints, and `useConcordNotifier`
   * announces it then, "as if it arrived then".
   */
  private holds = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * How many rows the reader has asked this conversation to show, per paging.
   *
   * It lives on the adapter rather than in a `read()` argument because the two
   * reads that repaint the timeline cannot carry it: the doorbell closure is
   * pinned to the `options` its `loadMessages` call was made with (ChatViewer
   * passes none), and the backfill's `onFresh` re-read is pinned the same way.
   * Without this, every "load older" click fetched history into the store and
   * then immediately re-read the newest {@link PAGE_ROWS} rows over it, so the
   * page was never rendered and the button did nothing at all.
   */
  private windows = new Map<string, number>();

  /**
   * The timeline read running per conversation (and options), and the one
   * queued behind it.
   *
   * A backfill repaints on every relay's page while doorbells ring, so three
   * reads of one channel overlapping was routine (#301), each paying for the
   * whole read. A caller arriving while one runs cannot simply share it: that
   * read may have started before the write the caller is repainting for. So it
   * waits for exactly ONE more read, started once the running one finishes, and
   * every caller arriving in the meantime shares that one.
   */
  private reads = new Map<
    string,
    { current: Promise<Message[]>; trailing?: Promise<Message[]> }
  >();

  /**
   * Background publishes this adapter has started and not yet finished.
   *
   * `sendMessage` resolves at enqueue, so its relay work outlives the call. The
   * set exists so a test can wait for that work rather than racing it — nothing
   * in the app reads it.
   */
  private sending = new Set<Promise<void>>();

  /** Test seam: settle every background publish already started. */
  async _settleSends(): Promise<void> {
    await Promise.allSettled([...this.sending]);
  }

  /**
   * A Concord channel is never addressed by a typed string.
   *
   * Both ids are raw hex and both are meaningless without held key material, so
   * there is nothing a user could usefully type — the community viewer builds
   * the identifier from the folded channel list instead. Accepting
   * `<community>:<channel>` here is for round-tripping a Conversation id, not a
   * user-facing syntax.
   */
  parseIdentifier(input: string): ConcordIdentifier | null {
    return parseConversationId(input.trim().toLowerCase());
  }

  async resolveConversation(
    identifier: ProtocolIdentifier,
  ): Promise<Conversation> {
    if (identifier.type !== "concord") {
      throw new Error(
        `Concord adapter cannot handle identifier type: ${identifier.type}`,
      );
    }
    const { community, channel, folded } = await this.resolve(identifier);

    // The roster is read LOCALLY and refreshed behind the open. The Guestbook is
    // off-consensus (CORD-02 §5) and the observed-authors half already comes
    // from stored chat rumors, so the store answers immediately and usefully;
    // blocking a channel open on a REQ to a relay that may never answer would
    // trade a live channel for a member count.
    const roster = await readStoredRoster(community, folded);
    void syncRoster(community, folded).catch(() => undefined);

    // Only the live epoch's Nicknames and Timeouts count (CORD-04 §8, §10).
    const guestbook = await queryLiveGuestbook(community);
    const nicknames = nicknamesOf(
      folded,
      guestbook,
      folded.rolesV2 ? timeoutsOf(folded, guestbook) : undefined,
    );

    const participants: Participant[] = rosterParticipants(roster, folded, {
      idHex: channel.idHex,
      isPrivate: channel.isPrivate,
      // Only a private channel narrows, so only it pays for this read.
      ...(channel.isPrivate
        ? { authors: await channelAuthors(community.idHex, channel.idHex) }
        : {}),
    });

    return {
      id: conversationIdOf(identifier),
      type: "group",
      protocol: "concord",
      title: channel.name,
      participants,
      metadata: {
        // The community's name leads the description: the window title carries
        // the channel, and the reader needs to know which community it is in.
        description: [
          folded.metadata?.name ?? community.name,
          // CORD-03 §2: the Channel's own topic says what it is for.
          channel.topic,
          folded.metadata?.description,
        ]
          .filter(Boolean)
          .join(" — "),
        encrypted: true,
        // The community's relay set, so the chat header can show where this
        // channel is actually being read from — the same affordance NIP-29
        // gets from its single relay. The FOLD is the authority (CORD-02 §6);
        // `community.relays` is the join-time preview and only stands in until
        // a metadata edition has been read.
        relays:
          folded.metadata?.relays && folded.metadata.relays.length > 0
            ? folded.metadata.relays
            : community.relays,
        // Not a typeable address — a channel lives at a derived pubkey and has
        // no `relay'id` form to paste back — but the id is what identifies a
        // channel in the store, in a filter and in a bug report, so it is worth
        // being able to copy.
        channelId: channel.idHex,
        ...(await this.composerGate(community, channel, folded)),
        // CORD-04 §10, as of this open: shown only inside this community's
        // own views (`NicknameProvider` in ChatViewer), never elsewhere.
        ...(nicknames.size > 0
          ? { nicknames: Object.fromEntries(nicknames) }
          : {}),
      },
      // A SNAPSHOT, taken as the channel opens — `Conversation` is resolved
      // once and does not re-resolve when a message lands. Live badges come
      // from `useConcordUnread`, which re-runs the same summary off Dexie.
      // Both paths share `channelUnreadSummary`, so they can be stale relative
      // to one another but never disagree about what "unread" means.
      unreadCount: (
        await this.unread(
          identifier,
          folded.banned,
          (
            await readRowJudges(
              community,
              folded,
              accountManager.active$.value?.pubkey,
            )
          ).get(channel.idHex.toLowerCase()),
        )
      ).count,
    };
  }

  /**
   * Emit this channel's timeline from the store, and backfill alongside.
   *
   * The store is the read surface, so the first emission is whatever a previous
   * session already decrypted — a cold channel paints immediately and fills in.
   */
  loadMessages(
    conversation: Conversation,
    options?: LoadMessagesOptions,
  ): Observable<Message[]> {
    const identifier = parseConversationId(conversation.id);
    if (!identifier) return new Observable<Message[]>((s) => s.complete());

    let subject = this.timelines.get(conversation.id);
    if (!subject) {
      subject = new ReplaySubject<Message[]>(1);
      this.timelines.set(conversation.id, subject);
    }
    const emitter = subject;

    // ONCE per conversation. `loadMessages` is called again whenever the
    // caller's `conversation` object identity changes, and the emitter is shared
    // per channel — so without this each call started another read+backfill pair
    // pushing into the same stream. The visible symptom is a timeline that
    // flashes: every emission is a fresh array, which re-anchors the virtualizer.
    if (this.started.has(conversation.id)) return emitter.asObservable();
    this.started.add(conversation.id);

    // Public NIP-34 activity for whatever repository the channel is attached
    // to. It rings the same wire scope the doorbell above listens on, so an
    // issue landing repaints the timeline exactly as a message does.
    void this.resolve(identifier)
      .then(({ channel }) =>
        startChannelGitActivity(channel.idHex, channel.repositories),
      )
      .catch(() => undefined);

    // Seed the window from what this caller asked for. The repaints that follow
    // a "load older" click read with no options at all, so a caller asking for
    // more than {@link PAGE_ROWS} would watch its timeline SHRINK on the first
    // click. Inside the started-gate, so a repeat call cannot clobber a window
    // the reader has already paged wider.
    this.windows.set(conversation.id, options?.limit ?? PAGE_ROWS);

    // Live delivery. The wire has already decrypted and stored whatever caused
    // the ring, so the response is a local re-read — no relay in the path, and
    // `publish` stays silent if the timeline did not actually change.
    this.doorbells.get(conversation.id)?.();
    const reread = () => {
      void this.readMerged(identifier, options)
        .then((next) => this.publish(conversation.id, emitter, next))
        .catch(() => undefined);
    };
    // A restricted Channel is judged by its Writers ledger and the Guestbook's
    // departures, so a move in either takes back what no longer stands
    // (CORD-03 §1 "Take-backs"). Both only ring where a ledger is kept.
    const bells = [
      onWireScope(channelScope(identifier.channelId), reread),
      onWireScope(foldScope(identifier.communityId), reread),
      onWireScope(guestbookScope(identifier.communityId), reread),
    ];
    this.doorbells.set(conversation.id, () => {
      for (const off of bells) off();
    });

    void (async () => {
      try {
        // Paint from the store first, then backfill and repaint. A user
        // reopening a channel should not stare at an empty pane while a relay
        // round-trips.
        // Paint the store's answer — but ONLY if there is one. An empty first
        // read is indistinguishable from an empty channel to the reader, so
        // emitting it puts "No messages yet" over a channel whose history is
        // still on the wire. Staying silent leaves the stream undefined, which
        // is what ChatViewer reads as "still loading".
        const stored = await this.readMerged(identifier, options);
        if (stored.length > 0) this.publish(conversation.id, emitter, stored);
        // Repaint as each relay lands, not once at the end: the first relay to
        // answer is what the reader is waiting for, and `publish` stays silent
        // when a page added nothing new.
        await this.backfill(identifier, undefined, () => {
          void this.readMerged(identifier, options).then((next) =>
            this.publish(conversation.id, emitter, next),
          );
        });
        // After the backfill an empty answer IS the answer: the channel is
        // empty, and saying so is now honest.
        this.publish(
          conversation.id,
          emitter,
          await this.readMerged(identifier, options),
        );
      } catch (error) {
        console.warn("[concord] could not load the timeline:", error);
      }
    })();

    return emitter.asObservable();
  }

  /**
   * Emit only when the timeline actually changed.
   *
   * A repaint with identical content still hands the virtualizer a fresh array,
   * which re-anchors the scroll — so a re-read that found nothing new has to be
   * silent rather than merely harmless. What "changed" means lives in
   * {@link timelineSignature}, where the fields that must repaint are listed.
   */
  private publish(
    conversationId: string,
    emitter: ReplaySubject<Message[]>,
    next: Message[],
  ): void {
    // A read started by an open that has since been torn down (a channel
    // switched away from and back to) must not publish: it would record its
    // page as emitted, and the live stream would then skip that same page as
    // unchanged and never paint.
    if (this.timelines.get(conversationId) !== emitter) return;
    const signature = timelineSignature(next);
    if (this.lastEmitted.get(conversationId) === signature) return;
    this.lastEmitted.set(conversationId, signature);
    emitter.next(next);
  }

  /**
   * Page backwards: widen what the timeline shows, and fill it in.
   *
   * The caller's `before` is the oldest row it currently renders. Widening the
   * window is what actually makes the page appear — the returned array is not a
   * render path (ChatViewer counts it and throws it away), so a `loadMoreMessages`
   * that only fetched left the reader looking at the same messages.
   *
   * The page returned for that count is STRICTLY older than `before`. The store's
   * bound is inclusive, so `<=` would hand back the boundary row the caller
   * already has and make "is this the end of the history" off by one. The cost of
   * strict is that same-second siblings of the oldest rendered row do not count —
   * they still RENDER, because the emitter publishes the whole widened window;
   * only the count is short, and only 50+ messages sharing one second could end
   * paging a click early.
   */
  async loadMoreMessages(
    conversation: Conversation,
    before: number,
  ): Promise<Message[]> {
    const identifier = parseConversationId(conversation.id);
    if (!identifier) return [];
    const conversationId = conversationIdOf(identifier);
    // Widen BEFORE the fetch: the repaint each relay's page triggers reads
    // through this window, and a window grown afterwards would show the reader
    // nothing until the last relay had answered.
    const previous = this.windows.get(conversationId) ?? PAGE_ROWS;
    this.windows.set(conversationId, previous + PAGE_ROWS);

    const emitter = this.timelines.get(conversationId);
    const repaint = async (): Promise<Message[]> => {
      const next = await this.readMerged(identifier);
      if (emitter) this.publish(conversationId, emitter, next);
      return next;
    };

    // Backfill the relays BELOW the oldest row we hold — the page the caller
    // wants may only exist on the wire — repainting as each relay lands.
    try {
      await this.backfill(identifier, before, () => {
        void repaint().catch(() => undefined);
      });
    } catch (error) {
      // A failed click showed the reader nothing, so it must not leave the
      // window wide: every later doorbell ring would then re-read and re-fold a
      // page more than the timeline is showing, forever. The realistic thrower
      // is `resolve()` — a locked vault — which throws before any repaint, so
      // there is nothing on screen to contradict.
      this.windows.set(conversationId, previous);
      throw error;
    }
    const widened = await repaint();
    // Queued rows are excluded explicitly, not merely by being newer than the
    // boundary: this page is counted against the page size to decide whether
    // any history is left, and a message that has not been SENT yet is no
    // evidence about what a relay still holds.
    return widened.filter((m) => !m.delivery && m.timestamp < before);
  }

  /**
   * How far into this channel the viewer has read, in seconds. 0 if never.
   *
   * Local to this device and this account: nothing about read state goes on the
   * wire, because no CORD document defines a read marker to put there.
   */
  async getLastRead(conversation: Conversation): Promise<number> {
    const identifier = parseConversationId(conversation.id);
    const pubkey = accountManager.active$.value?.pubkey;
    if (!identifier || !pubkey) return 0;
    return readLastRead(pubkey, identifier.communityId, identifier.channelId);
  }

  /**
   * Stamp this channel read — and stamp it high enough to actually clear.
   *
   * **The invariant this method exists for: the stamp must be able to cover
   * everything the count counts.** The caller hands over the newest message the
   * TIMELINE is showing, but the timeline is the fold's output, and the fold
   * drops a banned author's messages, rumors past their NIP-40 deadline, and
   * rows sealed under a retired epoch. Dexie still holds every one of them, so
   * any of them can be NEWER than the newest thing on screen — and stamping the
   * newest thing on screen would leave the badge lit with nothing the reader
   * could ever click to clear it. So the stamp is raised to the summary's
   * `latest`, which is by construction the newest row the count counted.
   *
   * The clamp on the other side is for the same reason in the opposite
   * direction: `created_at` is whatever the author wrote, and a message dated
   * up to an hour ahead is stored but HELD off screen (CORD-03 §3), so it must
   * not mark the channel read before anyone could see it. Both bounds use the
   * SAME allowance the scan does — clamping one and not the other re-creates
   * whichever bug was not clamped.
   *
   * A message arriving between the summary and the write is marked read. That is
   * acceptable and matches armada: the channel is open and on screen.
   */
  async markRead(
    conversation: Conversation,
    timestampSecs: number,
  ): Promise<void> {
    const identifier = parseConversationId(conversation.id);
    const pubkey = accountManager.active$.value?.pubkey;
    if (!identifier || !pubkey) return;
    // Nothing loaded is not "everything read": without this, `latest` below
    // would stamp a channel the reader has not seen a single message of.
    if (!Number.isFinite(timestampSecs) || timestampSecs <= 0) return;

    const nowSecs = Math.floor(Date.now() / 1000);
    const requested = Math.min(
      timestampSecs,
      nowSecs + CONCORD_READ_MAX_FUTURE_SECS,
    );
    const summary = await channelUnreadSummary(
      identifier.communityId,
      identifier.channelId,
      {
        after: requested,
        nowSecs,
        maxFutureSecs: CONCORD_READ_MAX_FUTURE_SECS,
        selfPubkey: pubkey,
      },
    );
    await markChannelRead(
      pubkey,
      identifier.communityId,
      identifier.channelId,
      Math.max(requested, summary.latest),
    );
  }

  getCapabilities(): ChatCapabilities {
    return {
      supportsEncryption: true,
      supportsThreading: true,
      // Grimoire reads moderation state and honours it; it never issues any.
      // Armada stays the client that bans, kicks, promotes and rotates.
      supportsModeration: false,
      supportsRoles: true,
      supportsGroupManagement: false,
      // A community is joined in Armada. Grimoire enters through the member's
      // own Community List and nothing else.
      canCreateConversations: false,
      // Self-delete only — see {@link deleteMessage}.
      supportsDeletion: true,
      // Messages carry a delivery state and can be retried or discarded; see
      // the module docstring for why reactions and deletes do not.
      supportsDeliveryStatus: true,
      requiresRelay: true,
      // The membership is known and closed, so the composer offers it and
      // nothing else. `resolveConversation` has already narrowed it to whoever
      // can actually open a private channel.
      mentionSuggestions: "roster",
      // A Concord message id is a RUMOR id: it exists on no relay, so an
      // nevent built from it, or a `{ids:[…]}` fetch for it, announces that the
      // sealed conversation happened. The UI gates "Open Event" and "Copy ID"
      // on this.
      messageIdsArePrivate: true,
    };
  }

  async sendMessage(
    conversation: Conversation,
    content: string,
    options?: SendMessageOptions,
  ): Promise<void> {
    const identifier = this.identifierOf(conversation);
    const { community, channel, folded } = await this.resolve(identifier);

    // A threaded reply cites its parent's kind, author and root tags, so the
    // parent has to be resolved rather than guessed. It only ever exists in the
    // local store — a Concord reply names a RUMOR id — and failing loudly is
    // right: degrading to an untagged kind-9 would silently post the reply as a
    // new top-level message.
    let replyTo: ReplyParent | undefined;
    if (options?.replyTo) {
      const parent = await this.findRumor(identifier, options.replyTo);
      if (!parent) {
        throw new Error("Can't find the message you're replying to.");
      }
      replyTo = parent;
    }

    const extraTags: string[][] = [
      ...(options?.emojiTags?.map(emojiTag) ?? []),
      ...(options?.blobAttachments?.map(imetaTag) ?? []),
      // NIP-27 mentions, recovered from the rendered content. Sealed in the
      // rumor like every other tag here, so it reaches the channel's members
      // and no relay. The sender is excluded (you cannot mention yourself into
      // a notification) and so is a reply's parent, whom the NIP-22 tags above
      // already name.
      ...extractMentionTags(content, [
        // Empty when no account is active, which `send` refuses a line later.
        accountManager.active$.value?.pubkey ?? "",
        ...(replyTo ? [replyTo.pubkey] : []),
      ]),
    ];

    // Everything that can refuse still throws from here, which is what puts the
    // typed text back in the composer.
    const { built, account } = await this.prepareSend(
      community,
      channel,
      folded,
      {
        content,
        ...(replyTo ? { replyTo } : {}),
        ...(extraTags.length > 0 ? { extraTags } : {}),
      },
    );

    // Queued, and that is what this resolves on. Waiting for the relay would
    // pin the composer for up to the publish timeout and leave no moment at
    // which a "sending" badge could ever be shown.
    const row = await enqueueOutbox({
      pubkey: account.pubkey,
      communityId: community.idHex,
      channel: channel.idHex,
      kind: built.rumor.kind,
      content,
      ...(options?.replyTo ? { replyToId: options.replyTo } : {}),
      ...(extraTags.length > 0 ? { extraTags } : {}),
      createdAt: built.createdAt,
      lastAttemptRumorId: built.rumor.id,
    });
    emitWireScopes([channelScope(channel.idHex)]);

    // Claimed for the whole background attempt: a drain firing while this
    // publish is still open would otherwise rebuild the row under a fresh rumor
    // id and send the same message twice.
    const release = holdOutboxRow(row.id);

    // From here nothing throws to the caller: the message is safe in the
    // outbox, and rethrowing would restore text the reader can already see
    // sitting in the timeline with a badge on it.
    const task = (async () => {
      try {
        // The wrap in hand is this attempt's — freshly built, so there is
        // nothing to rebuild for the FIRST try. Only a later drain rebuilds.
        await publishWrap(community.relays, built.wrap);
      } catch (error) {
        await markOutboxFailed(
          row.id,
          error instanceof Error ? error.message : String(error),
        );
        emitWireScopes([channelScope(channel.idHex)]);
        return;
      }
      const written = await writeChatRumors(community.idHex, [
        {
          rumorId: built.rumor.id,
          author: account.pubkey,
          kind: built.rumor.kind,
          content: built.rumor.content,
          tags: built.rumor.tags,
          createdAt: built.createdAt,
          ms: built.ms,
          wrapId: built.wrap.id,
          channel: channel.idHex,
          ...(built.writerAddress
            ? { writerAddress: built.writerAddress }
            : {}),
        },
      ]);
      // Dropped whether or not the store took it. A relay HAS the message, so
      // marking this failed would rebuild and republish it on the next drain —
      // a visible duplicate that the rumor-id dedupe cannot catch, because the
      // rumor never reached the store to be found. The wire echo restores the
      // row instead.
      await removeOutbox(row.id);
      if (!written.ok) {
        console.warn(
          "[concord] sent, but this device could not save it — it will reappear when it is fetched again",
        );
      }
      emitWireScopes([channelScope(channel.idHex)]);
    })();
    this.sending.add(task);
    void task.finally(() => {
      release();
      this.sending.delete(task);
    });
  }

  async sendReaction(
    conversation: Conversation,
    messageId: string,
    emoji: string,
    customEmoji?: EmojiTag,
  ): Promise<void> {
    const identifier = this.identifierOf(conversation);
    const { community, channel, folded } = await this.resolve(identifier);
    const target = await this.findRumor(identifier, messageId);
    if (!target) throw new Error("Can't find the message you're reacting to.");

    // Publish-first end to end, and it throws on failure — no outbox. See the
    // module docstring for why a queued reaction is a different feature.
    const { built, account } = await this.prepareSend(
      community,
      channel,
      folded,
      {
        // A NIP-30 reaction's content is the shortcode; the `emoji` tag carries
        // the image. A plain unicode reaction is its own content.
        content: customEmoji ? `:${customEmoji.shortcode}:` : emoji,
        kind: KIND_REACTION,
        target: messageId,
        targetPubkey: target.pubkey,
        targetKind: target.kind,
        ...(customEmoji ? { extraTags: [emojiTag(customEmoji)] } : {}),
      },
    );
    await this.publishAndStore(community, channel, built, account);
  }

  /**
   * Seal a settled payment into the channel as a private zap (CORD.md §3).
   *
   * A kind-9735 rumor carrying `bolt11` + `preimage`, sealed to the payer's real
   * identity like any message. Nothing about it reaches a relay in the clear, so
   * no provider, indexer or relay learns that a community, a message or a zapper
   * exists.
   *
   * Queued through the outbox rather than published-and-thrown like a reaction:
   * the sats are already gone by the time this is called, so a failed publish
   * has to be retried, not surrendered. The first attempt still happens inline.
   */
  async sendZap(
    conversation: Conversation,
    messageId: string,
    payment: ZapPayment,
  ): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(payment.preimage)) {
      throw new Error("A private zap needs its payment proof.");
    }
    const identifier = this.identifierOf(conversation);
    const { community, channel, folded } = await this.resolve(identifier);
    const target = await this.findRumor(identifier, messageId);
    if (!target) throw new Error("Can't find the message you're zapping.");

    // The `e` target rides in `extraTags`, not `target`: a drain rebuilds the
    // rumor from `kind` + `extraTags` alone, and `replyToId` is left unset
    // because the drain would turn it into a NIP-22 kind-1111 comment.
    const extraTags = [
      ...zapRumorTags({
        targetId: messageId,
        targetKind: target.kind,
        recipient: target.pubkey,
        amountMsats: payment.amountMsats,
        bolt11: payment.bolt11,
        preimage: payment.preimage,
      }),
      // NIP-30, exactly as a message carries them: the comment is rendered by
      // every member, and a shortcode with no `emoji` tag renders as text.
      ...(payment.emojiTags?.map(emojiTag) ?? []),
    ];

    const { built, account } = await this.prepareSend(
      community,
      channel,
      folded,
      { content: payment.comment, kind: KIND_ZAP, extraTags },
    );

    const row = await enqueueOutbox({
      pubkey: account.pubkey,
      communityId: community.idHex,
      channel: channel.idHex,
      kind: KIND_ZAP,
      content: payment.comment,
      extraTags,
      createdAt: built.createdAt,
      lastAttemptRumorId: built.rumor.id,
    });
    emitWireScopes([channelScope(channel.idHex)]);

    const release = holdOutboxRow(row.id);
    try {
      await publishWrap(community.relays, built.wrap);
    } catch (error) {
      // Kept in the outbox for the next drain — the payment settled, so this
      // proof is the only record of it and must not be dropped.
      await markOutboxFailed(
        row.id,
        error instanceof Error ? error.message : String(error),
      );
      emitWireScopes([channelScope(channel.idHex)]);
      release();
      throw error;
    }
    const written = await writeChatRumors(community.idHex, [
      {
        rumorId: built.rumor.id,
        author: account.pubkey,
        kind: built.rumor.kind,
        content: built.rumor.content,
        tags: built.rumor.tags,
        createdAt: built.createdAt,
        ms: built.ms,
        wrapId: built.wrap.id,
        channel: channel.idHex,
        ...(built.writerAddress ? { writerAddress: built.writerAddress } : {}),
      },
    ]);
    await removeOutbox(row.id);
    release();
    if (!written.ok) {
      console.warn(
        "[concord] zap sent, but this device could not save it — it will reappear when it is fetched again",
      );
    }
    emitWireScopes([channelScope(channel.idHex)]);
  }

  /**
   * Delete one of the viewer's OWN messages (NIP-09).
   *
   * Self-delete only. Grimoire reads moderation state and honours it but never
   * issues any — deleting someone else's message is a `MANAGE_MESSAGES` action
   * that belongs in Armada, and `foldTimeline` already refuses a delete from an
   * author who does not outrank the target.
   */
  async deleteMessage(
    conversation: Conversation,
    messageId: string,
  ): Promise<void> {
    const identifier = this.identifierOf(conversation);
    const { community, channel, folded } = await this.resolve(identifier);
    const pubkey = accountManager.active$.value?.pubkey;
    const target = await this.findRumor(identifier, messageId);
    if (!target) throw new Error("Can't find the message you're deleting.");
    if (!pubkey || target.pubkey !== pubkey) {
      throw new Error("You can only delete your own messages here.");
    }

    // Publish-first, and it throws: the context menu says "Message deleted" on
    // resolve, so resolving before a relay took the tombstone would be a lie.
    const { built, account } = await this.prepareSend(
      community,
      channel,
      folded,
      {
        content: "",
        kind: KIND_DELETE,
        target: messageId,
        targetKind: target.kind,
      },
    );
    await this.publishAndStore(community, channel, built, account);
  }

  /**
   * Try a queued message again, now.
   *
   * A fresh rumor, not the one that failed — see the outbox docstring. The ring
   * is so the badge flips back to "sending" before the attempt is made rather
   * than after it finishes.
   */
  async retrySend(
    conversation: Conversation,
    messageId: string,
  ): Promise<void> {
    const identifier = this.identifierOf(conversation);
    await retryOutbox(messageId);
    emitWireScopes([channelScope(identifier.channelId)]);
    await drainOutbox();
  }

  /** Give up on a queued message. Nothing was ever published, so nothing leaks. */
  async discardSend(
    conversation: Conversation,
    messageId: string,
  ): Promise<void> {
    const identifier = this.identifierOf(conversation);
    await removeOutbox(messageId);
    emitWireScopes([channelScope(identifier.channelId)]);
  }

  /**
   * A replied-to message is always already in the store: a Concord reply cites a
   * RUMOR id, which exists nowhere else. Nothing to fetch, and no relay to fetch
   * it from — an id we do not hold means a message in a channel or epoch this
   * member cannot read, which is ordinary rather than an error.
   */
  async loadReplyMessage(
    conversation: Conversation,
    pointer: EventPointer | AddressPointer,
  ): Promise<NostrEvent | null> {
    if (!("id" in pointer)) return null;
    const identifier = parseConversationId(conversation.id);
    if (!identifier) return null;
    const hit = await readChannelRumor(
      identifier.communityId,
      identifier.channelId,
      pointer.id,
    );
    if (!hit) return null;
    // A restricted Channel's post previews only where it stands (CORD-03 §1:
    // a held post is never "previewed").
    // So does a read-address post the ledger holds.
    if (!(await this.stands(identifier, hit))) return null;
    return toEvent(hit) as NostrEvent;
  }

  /** Whether the Writers ledger stands behind a stored rumor (CORD-03 §1). */
  private async stands(
    identifier: ConcordIdentifier,
    rumor: OpenedEvent,
  ): Promise<boolean> {
    try {
      // "Its own posts it keeps" (CORD-03 §1): the timeline shows them, so a
      // reply to one previews too.
      if (rumor.author === accountManager.active$.value?.pubkey) return true;
      const { community, folded } = await this.resolve(identifier);
      const atWriter = rumor.tags.some((t) => t[0] === "wepoch");
      // No ledger: nothing to judge at the read address, and a writer-address
      // post no ledger names stands nowhere.
      if (!folded.writers?.has(identifier.channelId.toLowerCase())) {
        return !atWriter;
      }
      const judge = chatModerationOf(
        folded,
        community.id,
        identifier.channelId,
        undefined,
        undefined,
        await this.writerContext(community, folded),
      ).judgeWrite;
      if (!judge) return false;
      const verdict = judge({
        ...rumor,
        channelIdHex: identifier.channelId,
        epoch: 0n,
      });
      return verdict === "stands" || verdict === "roster";
    } catch {
      // Unresolvable: only a read-address post previews, as before a ledger.
      return !rumor.tags.some((t) => t[0] === "wepoch");
    }
  }

  cleanup(conversationId: string): void {
    super.cleanup(conversationId);
    const identifier = parseConversationId(conversationId);
    if (identifier) stopChannelGitActivity(identifier.channelId);
    this.timelines.get(conversationId)?.complete();
    this.timelines.delete(conversationId);
    this.started.delete(conversationId);
    this.lastEmitted.delete(conversationId);
    this.windows.delete(conversationId);
    this.doorbells.get(conversationId)?.();
    this.doorbells.delete(conversationId);
    this.scheduleHoldRelease(conversationId, undefined, undefined);
  }

  cleanupAll(): void {
    super.cleanupAll();
    stopAllGitActivity();
    for (const subject of this.timelines.values()) subject.complete();
    for (const off of this.doorbells.values()) off();
    for (const timer of this.holds.values()) clearTimeout(timer);
    this.timelines.clear();
    this.started.clear();
    this.lastEmitted.clear();
    this.windows.clear();
    this.doorbells.clear();
    this.holds.clear();
  }

  /**
   * Re-arm (or disarm, with no `heldUntil`) the hold timer for a conversation.
   *
   * Armed from every fold, so it always tracks the NEAREST held message: when
   * one comes due the ring re-folds, and that fold arms the next. A message
   * held on a channel nobody has open is not timed at all — the fold that
   * would hold it never runs — and that is right: it shows, counts and
   * announces on the next read after its time, which is what the spec asks.
   */
  private scheduleHoldRelease(
    conversationId: string,
    channelIdHex: string | undefined,
    heldUntil: number | undefined,
  ): void {
    const armed = this.holds.get(conversationId);
    if (armed !== undefined) {
      clearTimeout(armed);
      this.holds.delete(conversationId);
    }
    if (heldUntil === undefined || channelIdHex === undefined) return;
    const delay = Math.max(0, holdReleaseAtMs(heldUntil) - Date.now());
    this.holds.set(
      conversationId,
      setTimeout(() => {
        this.holds.delete(conversationId);
        emitWireScopes([channelScope(channelIdHex)]);
      }, delay),
    );
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  /**
   * What this channel has waiting for the active account.
   *
   * Two bounded index reads and no fold — the same summary the sidebar hook
   * runs, deliberately, so a snapshot and a live badge can never mean different
   * things. Nobody signed in has nothing unread.
   */
  private async unread(
    identifier: ConcordIdentifier,
    /** The fold's banlist, when the caller already holds it. */
    bannedAuthors?: ReadonlySet<string>,
    /** The Channel's Writers ledger judge (CORD-03 §1), where it keeps one. */
    stands?: RowStands,
  ): Promise<ChannelUnread> {
    const pubkey = accountManager.active$.value?.pubkey;
    if (!pubkey) return { count: 0, latest: 0, mention: false, capped: false };
    const after = await readLastRead(
      pubkey,
      identifier.communityId,
      identifier.channelId,
    );
    return channelUnreadSummary(identifier.communityId, identifier.channelId, {
      after,
      nowSecs: Math.floor(Date.now() / 1000),
      maxFutureSecs: CONCORD_READ_MAX_FUTURE_SECS,
      selfPubkey: pubkey,
      ...(bannedAuthors ? { bannedAuthors } : {}),
      ...(stands ? { stands } : {}),
    });
  }

  /** The community, the channel view, and the control fold behind them. */
  private resolve(identifier: ConcordIdentifier): Promise<ResolvedChannel> {
    // Shared with the outbox drain, which resolves the same channel from a wire
    // doorbell where no adapter exists — see `concord-channel-resolve.ts`.
    return resolveChannel(identifier.communityId, identifier.channelId);
  }

  /**
   * Everything that can refuse a send, and the build itself.
   *
   * Split from the publish so a message can be QUEUED between the two while a
   * reaction or a delete goes straight through. Every failure in here throws,
   * for both paths, and none of them has a side effect to unwind.
   */
  /**
   * The Timeouts standing in this Community's Guestbook (CORD-04 §8). Only a
   * Community on Roles v2 has any, so a legacy one costs no read.
   */
  /**
   * What a restricted Channel's Writers ledger judges by (CORD-03 §1) beyond
   * the fold: the root cutovers, each member's spans away, and the reader.
   */
  private async writerContext(
    community: Community,
    folded: FoldedControl,
  ): Promise<WriterContext> {
    return {
      ...writerContextOf(community),
      departures: await readWriterDepartures(community, folded),
      ...(accountManager.active$.value?.pubkey
        ? { self: accountManager.active$.value.pubkey }
        : {}),
    };
  }

  /**
   * CORD-02 §9: a dissolved Community takes nothing new. Otherwise CORD-03
   * §1: a Channel whose ledger moves posts offers the composer only once this
   * account can post at its writer address.
   */
  private async composerGate(
    community: Community,
    channel: Channel,
    folded: FoldedControl,
  ): Promise<{ composerNotice?: string; withholdPrivateZaps?: boolean }> {
    if (
      (await dissolvedAt(community.idHex).catch(() => undefined)) !== undefined
    ) {
      return { composerNotice: DISSOLVED_POSTING_NOTICE };
    }
    return this.restrictedComposer(community, channel, folded);
  }

  /**
   * The gate, live: re-read when a writer or certifier key is adopted
   * (`subscribeWriterKeys`) or the Community's fold moves (a ledger
   * edition: restricted, reopened, a stop, a fresh epoch), so a key that
   * arrives while the channel is open lifts its notice without a reopen.
   */
  composerGate$(
    identifier: ProtocolIdentifier,
  ):
    Observable<{ notice?: string; withholdPrivateZaps?: boolean }> | undefined {
    if (identifier.type !== "concord") return undefined;
    const id = identifier as ConcordIdentifier;
    const rings = new Observable<void>((subscriber) => {
      const offKeys = subscribeWriterKeys(() => subscriber.next());
      const offControl = onWireScope(foldScope(id.communityId), () =>
        subscriber.next(),
      );
      // The gate is per account: a switch re-reads it.
      const account = accountManager.active$.subscribe?.(() =>
        subscriber.next(),
      );
      return () => {
        offKeys();
        offControl();
        account?.unsubscribe();
      };
    });
    return rings.pipe(
      debounceTime(250),
      switchMap(() =>
        from(
          this.resolve(id)
            .then(({ community, channel, folded }) =>
              this.composerGate(community, channel, folded),
            )
            .then((gate): Gate | undefined => ({
              notice: gate.composerNotice,
              withholdPrivateZaps: gate.withholdPrivateZaps,
            }))
            .catch((): Gate | undefined => undefined),
        ),
      ),
      filter((gate): gate is Gate => gate !== undefined),
      distinctUntilChanged(
        (a, b) =>
          a.notice === b.notice &&
          a.withholdPrivateZaps === b.withholdPrivateZaps,
      ),
    );
  }

  /**
   * CORD-03 §1: in a Channel whose ledger moves posts to a writer address,
   * the composer shows only once this account can post there (a key and a
   * certificate for the live epoch, and its own judge stands the post); the
   * notice says why not. Private zaps stay withheld there: a zap is paid
   * before its announcement is judged, so one that wouldn't stand would be
   * money sent for nothing.
   */
  private async restrictedComposer(
    community: Community,
    channel: Channel,
    folded: FoldedControl,
  ): Promise<{ composerNotice?: string; withholdPrivateZaps?: boolean }> {
    if (!writerRouting(folded, channel.idHex)) return {};
    const self = accountManager.active$.value?.pubkey;
    // The same CORD-04 §8 check the send makes: a key alone isn't the right
    // to post, and a composer that sends nothing would mislead.
    const perms =
      self && self !== folded.ownerHex
        ? channelPermissionsOf(folded, channel.idHex, self)
        : undefined;
    const notice = !self
      ? RESTRICTED_POSTING_NOTICE
      : perms !== undefined &&
          (perms & Permissions.SEND_MESSAGES) !== Permissions.SEND_MESSAGES
        ? "You can't post in this channel."
        : await writerComposerNotice({
            community,
            channel,
            folded,
            self,
            kind: KIND_MESSAGE,
            context: await this.writerContext(community, folded),
          });
    return {
      ...(notice ? { composerNotice: notice } : {}),
      withholdPrivateZaps: true,
    };
  }

  private async timeouts(
    community: Community,
    folded: FoldedControl,
  ): Promise<Map<string, MemberTimeout>> {
    if (!folded.rolesV2) return new Map();
    return timeoutsOf(folded, await queryLiveGuestbook(community));
  }

  private async prepareSend(
    community: Community,
    channel: Channel,
    folded: FoldedControl,
    opts: Omit<BuildChatSendOptions, "channel" | "pubkey" | "timerSecs">,
  ): Promise<{
    built: Awaited<ReturnType<typeof buildChatSend>>;
    account: { pubkey: string };
  }> {
    const account = accountManager.active$.value;
    if (!account?.pubkey) throw new Error("Sign in to send a message.");
    if (folded.banned.has(account.pubkey)) {
      throw new Error("You have been banned from this community.");
    }
    const kind = opts.replyTo ? KIND_COMMENT : (opts.kind ?? KIND_MESSAGE);
    // CORD-03 §1: a restricted Channel takes this write at its writer
    // address. Route it there with the key and certificate this account
    // adopted, judged by our own reader first; a write that wouldn't stand
    // is refused, with the reason, before anything is signed.
    const ms = opts.ms ?? Date.now();
    const route = writesMoveAway(folded, channel.idHex, kind)
      ? await routeWriterWrite({
          community,
          channel,
          folded,
          self: account.pubkey,
          kind,
          ms,
          context: await this.writerContext(community, folded),
        })
      : undefined;
    // CORD-04 §8: an honest client doesn't offer what its user lacks in this
    // Channel. Readers collapse such a post and ignore such a reaction, so
    // sending one would only publish something nobody shows. An unresolved
    // policy refuses nothing.
    const needed =
      kind === KIND_REACTION
        ? Permissions.ADD_REACTIONS
        : kind === KIND_DELETE
          ? undefined
          : isTimelinePostKind(kind)
            ? Permissions.SEND_MESSAGES
            : undefined;
    // CORD-04 §8: while a Timeout of theirs runs, a client stops offering its
    // user composition, edits and reactions; readers collapse what they post.
    if (
      kind !== KIND_DELETE &&
      account.pubkey !== folded.ownerHex &&
      (isTimelinePostKind(kind) || kind === KIND_REACTION || kind === KIND_EDIT)
    ) {
      const mine = (await this.timeouts(community, folded)).get(account.pubkey);
      if (timeoutRunsAt(mine, Math.floor(Date.now() / 1000))) {
        throw new Error("You're timed out in this community for now.");
      }
    }
    if (needed !== undefined && account.pubkey !== folded.ownerHex) {
      const perms = channelPermissionsOf(folded, channel.idHex, account.pubkey);
      if (perms !== undefined && (perms & needed) !== needed) {
        throw new Error(
          needed === Permissions.ADD_REACTIONS
            ? "You can't react in this channel."
            : "You can't post in this channel.",
        );
      }
    }
    // A dissolved community honors nothing new (CORD-02 §9: the seal is one-way).
    //
    // ONE CARVE-OUT, and it is the spec's: a member's delete of their own past
    // message is always honored, even post-seal. A self-scrub cannot inject
    // content, and a departing member deserves to erase themselves.
    //
    // Reads the local store only, so it costs no network — and fails OPEN on a
    // store error, matching armada and Vector: an unreadable cache must not
    // block a legitimate send.
    if (kind !== KIND_DELETE) {
      const dead = await dissolvedAt(community.idHex).catch(() => undefined);
      if (dead !== undefined) throw new Error(DISSOLVED_POSTING_NOTICE);
    }
    // Spend the budget BEFORE anything with a side effect, so a refusal leaves
    // nothing signed, published or stored to unwind.
    if (isRateLimitedKind(kind)) {
      const waitMs = consumeSend(community.idHex);
      if (waitMs > 0) throw new SendRateLimitError(waitMs);
    }

    if (route) armWriterRoute(route, community.relays);
    const built = await buildChatSend(
      {
        ...opts,
        channel,
        pubkey: account.pubkey,
        // The timer as folded AT SEND TIME. A fold that has not landed reads as
        // off, and the tag as signed governs — so a client behind the head
        // sends what it knew, rather than guessing.
        timerSecs: messageExpirationOf(folded.metadata),
        ms,
        ...(route ? { route } : {}),
      },
      account.signer,
    );
    return { built, account: { pubkey: account.pubkey } };
  }

  /**
   * Publish, store, ring — the half that talks to relays.
   *
   * Nothing reaches the store until a relay accepted the wrap, and the doorbell
   * rings only after the write so the re-read finds it.
   */
  private async publishAndStore(
    community: Community,
    channel: Channel,
    built: Awaited<ReturnType<typeof buildChatSend>>,
    account: { pubkey: string },
  ): Promise<void> {
    await publishWrap(community.relays, built.wrap);

    // Accepted somewhere. Store it exactly as an ingested wrap would be, so the
    // row a reload reads back is identical to the one the wire writes when our
    // own wrap comes round again.
    const written = await writeChatRumors(community.idHex, [
      {
        rumorId: built.rumor.id,
        author: account.pubkey,
        kind: built.rumor.kind,
        content: built.rumor.content,
        tags: built.rumor.tags,
        createdAt: built.createdAt,
        ms: built.ms,
        wrapId: built.wrap.id,
        channel: channel.idHex,
        ...(built.writerAddress ? { writerAddress: built.writerAddress } : {}),
      },
    ]);
    // The message IS delivered — a relay took it — but locally invisible, and a
    // silent resolve here would be the same lie publish-first exists to avoid.
    // Say so, and let the composer keep the text.
    if (!written.ok) {
      throw new Error(
        "Sent, but this device could not save it — it may not appear here until it is fetched again.",
      );
    }
    emitWireScopes([channelScope(channel.idHex)]);
  }

  /**
   * One stored rumor of this channel, by id.
   *
   * A direct read, NOT a slice of the timeline: the viewer pages backwards
   * without limit, so a windowed lookup would refuse to reply to, react to, or
   * delete exactly the older messages someone scrolled up to reach.
   */
  private async findRumor(
    identifier: ConcordIdentifier,
    rumorId: string,
  ): Promise<
    { pubkey: string; kind: number; tags: string[][]; id: string } | undefined
  > {
    const hit = await readChannelRumor(
      identifier.communityId,
      identifier.channelId,
      rumorId,
    );
    return hit
      ? {
          id: hit.rumorId,
          pubkey: hit.author,
          kind: hit.kind,
          tags: hit.tags,
        }
      : undefined;
  }

  /** The identifier behind a conversation, or a refusal naming why not. */
  private identifierOf(conversation: Conversation): ConcordIdentifier {
    const identifier = parseConversationId(conversation.id);
    if (!identifier) throw new Error("That is not a Concord conversation.");
    return identifier;
  }

  private async backfill(
    identifier: ConcordIdentifier,
    before?: number,
    onFresh?: () => void,
  ): Promise<void> {
    const { community, channel } = await this.resolve(identifier);
    await syncChannel(community, channel, {
      until: before,
      ...(onFresh ? { onFresh } : {}),
    });
  }

  /**
   * The timeline as the reader should see it: what was delivered, plus what is
   * still trying to be.
   *
   * The queued rows go at the BOTTOM regardless of when they were composed. A
   * failed send from an hour ago sorted into its own place in the history would
   * be buried where nobody would ever find it, and the one thing it needs is to
   * be found.
   */
  private readMerged(
    identifier: ConcordIdentifier,
    options?: LoadMessagesOptions,
  ): Promise<Message[]> {
    const key = `${conversationIdOf(identifier)}|${options?.limit ?? ""}|${
      options?.before ?? ""
    }`;
    const slot = this.reads.get(key);
    if (!slot) return this.startRead(key, identifier, options);
    slot.trailing ??= slot.current
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => this.startRead(key, identifier, options));
    return slot.trailing;
  }

  /** One read, registered as the running one until it settles. */
  private startRead(
    key: string,
    identifier: ConcordIdentifier,
    options?: LoadMessagesOptions,
  ): Promise<Message[]> {
    const current: Promise<Message[]> = this.readMergedNow(
      identifier,
      options,
    ).finally(() => {
      if (this.reads.get(key)?.current === current) this.reads.delete(key);
    });
    this.reads.set(key, { current });
    return current;
  }

  private async readMergedNow(
    identifier: ConcordIdentifier,
    options?: LoadMessagesOptions,
  ): Promise<Message[]> {
    const stored = await this.read(identifier, options);
    const pubkey = accountManager.active$.value?.pubkey;
    if (!pubkey) return stored;
    const queued = await outboxForChannel(
      identifier.communityId,
      identifier.channelId,
      pubkey,
    );
    if (queued.length === 0) return stored;

    // The echo race: a send writes its store row, rings the doorbell, and only
    // then drops its outbox row. A re-read in that window would otherwise show
    // the same message twice — once delivered and once still sending.
    const delivered = new Set(stored.map((m) => m.id));
    const conversationId = conversationIdOf(identifier);
    const pending = queued
      .filter(
        (row) =>
          !(row.lastAttemptRumorId && delivered.has(row.lastAttemptRumorId)),
      )
      .map((row): Message => {
        const event = toEvent({
          rumorId: row.id,
          author: row.pubkey,
          kind: row.kind,
          content: row.content,
          tags: row.extraTags ?? [],
          createdAt: row.createdAt,
        }) as NostrEvent;
        // A queued zap is not a queued message: rendering it as one would show
        // an empty "sending" bubble. It gets the zap row it will become, with
        // the delivery state still on it — the sats have already moved, so the
        // reader is entitled to see that the announcement is still trying.
        if (row.kind === KIND_ZAP) {
          const tag = (name: string) =>
            row.extraTags?.find(([n]) => n === name)?.[1];
          const msats = Number(tag("amount"));
          return {
            ...zapMessage(
              {
                id: row.id,
                pubkey: row.pubkey,
                recipient: tag("p") ?? "",
                sats: Number.isFinite(msats) ? Math.floor(msats / 1000) : 0,
                comment: row.content,
                emojiTags: row.extraTags?.filter(([n]) => n === "emoji") ?? [],
                createdAt: row.createdAt,
              },
              tag("e") ?? "",
              conversationId,
            ),
            delivery: row.status,
          };
        }
        return {
          id: row.id,
          conversationId,
          author: row.pubkey,
          content: row.content,
          timestamp: row.createdAt,
          type: "user" as const,
          ...(row.replyToId ? { replyTo: { id: row.replyToId } } : {}),
          metadata: { encrypted: true },
          protocol: "concord" as const,
          event,
          delivery: row.status,
        };
      });
    return pending.length > 0 ? [...stored, ...pending] : stored;
  }

  /** Read the store, fold, and map to grimoire's `Message` shape. */
  private async read(
    identifier: ConcordIdentifier,
    options?: LoadMessagesOptions,
  ): Promise<Message[]> {
    const { community, channel, folded } = await this.resolve(identifier);
    // Whatever the caller asked for, never less than the reader has paged into
    // view — see {@link windows} for why the callers cannot say so themselves.
    const limit = Math.max(
      options?.limit ?? PAGE_ROWS,
      this.windows.get(conversationIdOf(identifier)) ?? 0,
    );
    const rows = await queryChannelRumors(
      identifier.communityId,
      identifier.channelId,
      {
        limit,
        ...(options?.before !== undefined ? { until: options.before } : {}),
      },
    );

    // The rows carry no epoch — that lives on the wire — so re-attach it from
    // the channel's current stream for the cutoff filter. Rows sealed under a
    // retired epoch were already refused at ingest by the decode path; this is
    // the read-side half, for rows stored before the rotation was adopted.
    const opened: OpenedChat[] = rows.map((row) => ({
      ...row,
      channelIdHex: identifier.channelId,
      epoch: channel.current.epoch,
    }));

    // The SAME wiring local search folds with — see `chatModerationOf`. A
    // search result the timeline would refuse to render is the one failure
    // search cannot have.
    const moderation = chatModerationOf(
      folded,
      community.id,
      identifier.channelId,
      await this.timeouts(community, folded),
      undefined,
      await this.writerContext(community, folded),
    );
    // A page of older history holds only that page's posts: it records
    // nothing toward the Community's held budget, which the timeline window
    // judges (CORD-03 §1 "Held posts").
    if (options?.before !== undefined) delete moderation.heldScope;
    // A dissolved Community's history still reads; nothing past the tombstone
    // does (CORD-02 §9).
    const dead = await dissolvedAt(community.idHex).catch(() => undefined);
    if (dead !== undefined) moderation.dissolvedAtMs = dead;
    const timeline = foldTimeline(
      filterEpochCutoff(opened, channel),
      moderation,
    );

    const conversationId = conversationIdOf(identifier);
    // A message the fold withheld for being dated ahead of the clock (CORD-03
    // §3) comes back into view by a re-read, and nothing else would trigger
    // one on a quiet channel — so the fold's clock arms it.
    this.scheduleHoldRelease(
      conversationId,
      identifier.channelId,
      timeline.heldUntil,
    );
    // Role mentions (CORD-03 §3, CORD-04 §8): judged on the message's own
    // tags against the Roster as it stands, never an Edit's.
    const mentionCtx = roleMentionContextOf(folded);
    const reader = accountManager.active$.value?.pubkey ?? "";
    const heldRoles = reader ? heldRolesOf(folded, reader) : new Set<string>();
    const messages = timeline.messages.map((ev): Message => {
      const parent = parentPointerOf(ev);
      const threadRoot = threadRootOf(ev);
      const roleMentions = roleMentionsOf(ev, mentionCtx);
      return {
        id: ev.rumorId,
        conversationId,
        author: ev.author,
        content: ev.content,
        timestamp: ev.createdAt,
        type: "user" as const,
        ...(parent ? { replyTo: parent } : {}),
        ...(threadRoot ? { threadRoot } : {}),
        metadata: {
          encrypted: true,
          // Concord seals reactions inside wraps, so a `#e` relay query can
          // never find them. The fold already tallied them; hand them over as
          // the events the reaction UI expects.
          reactions: reactionEventsFor(ev.rumorId, timeline.reactions),
          ...(roleMentions.length > 0
            ? {
                roleMentions,
                ...(ev.author !== reader &&
                roleMentions.some((m) => m.notifies && heldRoles.has(m.id))
                  ? { mentionsReaderByRole: true }
                  : {}),
              }
            : {}),
          ...(timeline.collapsed.has(ev.rumorId)
            ? {
                collapsed: collapsedAs(timeline.collapsed.get(ev.rumorId)),
              }
            : {}),
        },
        protocol: "concord" as const,
        event: toEvent(ev) as NostrEvent,
      };
    });

    // Moderator removals, as rows saying only that a message was here and who
    // took it down. Self-deletes are not in `removed` and never become a row.
    //
    // The event handed over is SCRUBBED — no content, no tags — while the id
    // stays the real rumor id, so React keys and dedupe still work and the
    // withheld text reaches no renderer. The id then no longer hashes its
    // content, which for Concord costs nothing that was not already given up:
    // `toEvent` has always emitted an empty `sig` because a rumor has none and
    // nothing re-verifies. The row carries no raw-event affordance, so the
    // scrubbed event is never surfaced — but a future generic "view raw event"
    // over `Message.event` would have to special-case a deleted row.
    const tombstones = timeline.removed.map(({ target, deleter }): Message => ({
      id: target.rumorId,
      conversationId,
      author: target.author,
      content: "",
      timestamp: target.createdAt,
      // "user", not "system", deliberately: `groupSystemMessages` collapses
      // only system rows, and a tombstone that could be grouped away would
      // take a jump target with it.
      type: "user" as const,
      metadata: { encrypted: true, deleted: true, deletedBy: deleter },
      protocol: "concord" as const,
      event: toEvent({ ...target, content: "", tags: [] }) as NostrEvent,
    }));
    // Verified private zaps, as their own rows citing what they paid for. The
    // fold has already thrown out every unproven one and counted each payment
    // once, so a row here means value verifiably moved.
    const zaps: Message[] = [];
    for (const [targetId, entries] of timeline.zaps) {
      for (const entry of entries) {
        zaps.push(zapMessage(entry, targetId, conversationId));
      }
    }
    // On-chain zaps, as rows citing what they paid for. Unlike the Lightning
    // ones above, these are NOT yet proven — the fold could not reach a
    // blockchain — so the row carries the claim and `OnchainZapAmount` checks
    // it before drawing a figure. See the note on `FoldedTimeline.onchainZaps`.
    for (const [targetId, claims] of timeline.onchainZaps) {
      for (const claim of claims) {
        zaps.push(onchainZapMessage(claim, targetId, conversationId));
      }
    }

    const chat =
      tombstones.length === 0 && zaps.length === 0
        ? messages
        : [...messages, ...tombstones, ...zaps].sort(
            (a, b) => a.timestamp - b.timestamp,
          );

    return [...chat, ...this.gitRows(identifier, folded, chat)].sort(
      (a, b) => a.timestamp - b.timestamp,
    );
  }

  /**
   * The channel's public git activity, as rows to interleave.
   *
   * Read from the EventStore, which `concord-git-activity` fills — no relay in
   * this path, exactly like the chat rows beside it. The FULL interval list is
   * what decides membership, not `Channel.repositories`: a repository that was
   * attached last year and detached since still owns the activity written while
   * it was live, and hiding that would rewrite the channel's history.
   */
  private gitRows(
    identifier: ConcordIdentifier,
    folded: FoldedControl,
    chat: Message[],
  ): Message[] {
    const metadata = folded.channels.get(identifier.channelId)?.metadata;
    if (!metadata) return [];
    const attachments = channelGitRepositories(metadata);
    if (attachments.length === 0) return [];
    const coordinates = [
      ...new Set(attachments.map((a) => a.address.coordinate)),
    ];
    const events = eventStore.getTimeline([
      { kinds: GIT_ACTIVITY_KINDS, "#a": coordinates },
    ]);
    return gitActivityRows(
      events,
      attachments,
      conversationIdOf(identifier),
      chat[0]?.timestamp,
    );
  }
}

/**
 * One verified zap as a chat row.
 *
 * The synthesized event carries the rumor's own id and a kind-9735 shape, but no
 * `description` tag — there is no NIP-57 zap request to put there, and the zap
 * row tolerates its absence (it reads the target from `replyTo`).
 */
function zapMessage(
  entry: ZapEntry,
  targetId: string,
  conversationId: string,
): Message {
  return {
    id: entry.id,
    conversationId,
    author: entry.pubkey,
    content: entry.comment,
    timestamp: entry.createdAt,
    type: "zap" as const,
    replyTo: { id: targetId },
    metadata: {
      encrypted: true,
      zapAmount: entry.sats,
      zapRecipient: entry.recipient,
    },
    protocol: "concord" as const,
    event: toEvent({
      rumorId: entry.id,
      author: entry.pubkey,
      kind: KIND_ZAP,
      content: entry.comment,
      tags: [
        ["e", targetId],
        ["p", entry.recipient],
        ["amount", String(entry.sats * 1000)],
        // Carried onto the synthesized event because that is what `RichText`
        // resolves a `:shortcode:` against.
        ...entry.emojiTags,
      ],
      createdAt: entry.createdAt,
    }) as NostrEvent,
  };
}

/**
 * One on-chain zap claim as a chat row.
 *
 * `zapAmount` is deliberately absent. `ChatViewer` prints that field straight
 * out, and this amount is the sender's own word about a transaction nobody has
 * checked yet; the claim goes in `onchainZap`, where only `OnchainZapAmount`
 * reads it. The synthesized event carries the rumor's real `i`/`p`/`amount`
 * tags, so `RichText` and the kind renderer see the event as published.
 *
 * A NOTE ON WHAT THIS ROW COSTS THE READER, since this is a sealed plane and
 * that is the whole point of it. Emitting the row means `OnchainZapAmount`
 * will look the transaction up, which sends its txid to a block explorer. The
 * chain is public, but the CORRELATION is not: a third party learns that
 * somebody fetched this txid moments after it was named inside an encrypted
 * channel. The user chose automatic verification everywhere, knowing that.
 * Should it ever want undoing, the seam is here — hand the claim to the row
 * without a verdict and let the reader ask for one, rather than anywhere
 * downstream, because by the time `OnchainZapAmount` has the claim the fetch
 * is already a foregone conclusion.
 */
function onchainZapMessage(
  claim: OnchainZapClaim,
  targetId: string,
  conversationId: string,
): Message {
  return {
    id: claim.eventId,
    conversationId,
    author: claim.senderPubkey,
    content: claim.comment,
    timestamp: claim.createdAt,
    type: "zap" as const,
    replyTo: { id: targetId },
    metadata: {
      encrypted: true,
      onchainZap: claim,
    },
    protocol: "concord" as const,
    event: toEvent({
      rumorId: claim.eventId,
      author: claim.senderPubkey,
      kind: KIND_ONCHAIN_ZAP,
      content: claim.comment,
      tags: [
        ["i", `${ONCHAIN_ZAP_PREFIX}${claim.txid}`],
        ["e", targetId],
        ...claim.recipientPubkeys.map((pk) => ["p", pk]),
        ["amount", String(claim.claimedSats)],
      ],
      createdAt: claim.createdAt,
    }) as NostrEvent,
  };
}

/** A NIP-30 `emoji` tag: shortcode, image, and the set it came from. */
function emojiTag(emoji: EmojiTag): string[] {
  return [
    "emoji",
    emoji.shortcode,
    emoji.url,
    ...(emoji.address ? [emoji.address] : []),
  ];
}

/** A NIP-92 `imeta` tag for one attachment, in the shape other clients read. */
export function imetaTag(blob: BlobAttachmentMeta): string[] {
  const parts = [`url ${blob.url}`];
  // For an encrypted upload the server's `m`, `x` and `size` all describe the
  // CIPHERTEXT. `m` is the one that matters to a reader deciding what it is
  // about to render, so the plaintext's own type wins where we know it.
  const mime = blob.originalMime ?? blob.mimeType;
  if (mime) parts.push(`m ${mime}`);
  if (blob.sha256) parts.push(`x ${blob.sha256}`);
  if (blob.size !== undefined) parts.push(`size ${blob.size}`);
  if (blob.encryption) {
    // Vector / 0xChat's field names, which is what makes the blob readable by
    // armada and by them. The key travels with the message because the message
    // is already sealed to the members who may see it.
    parts.push(`encryption-algorithm ${blob.encryption.algorithm}`);
    parts.push(`decryption-key ${blob.encryption.key}`);
    parts.push(`decryption-nonce ${blob.encryption.nonce}`);
    parts.push(`ox ${blob.encryption.ox}`);
  }
  return ["imeta", ...parts];
}

/**
 * The message a rumor is a reply to, as an event pointer.
 *
 * Two distinct shapes, and conflating them is a rendering bug in every other
 * client: a NIP-22 kind-1111 comment names its IMMEDIATE parent in the
 * lowercase `e` tag (the uppercase `E` is the thread root, which is not what a
 * reply preview should show), while a kind-9 message uses `q` for an INLINE
 * quote-reply per NIP-C7. Both are rumor ids, so no relay hint is meaningful —
 * the target exists nowhere but this member's own store.
 */
function parentPointerOf(ev: {
  kind: number;
  tags: string[][];
}): EventPointer | undefined {
  const tag =
    ev.kind === KIND_COMMENT
      ? ev.tags.find((t) => t[0] === "e" && t[1])
      : ev.tags.find((t) => t[0] === "q" && t[1]);
  if (!tag) return undefined;
  return { id: tag[1], ...(tag[3] ? { author: tag[3] } : {}) };
}

/**
 * The message whose thread a rumor belongs to, when the wire says so.
 *
 * A kind-1111 states it outright: `buildConcordCommentTags` copies the parent's
 * uppercase `E` when the parent had one and otherwise names the parent, so `E`
 * is the thread root at any depth — no walk, and no dependence on the ancestors
 * still being inside the loaded window.
 *
 * A kind-9 `q` quote states nothing. Its root is whatever `foldThreads` can
 * reach by following parents, which is the same ceiling every NIP-29 reply has.
 */
function threadRootOf(ev: {
  kind: number;
  tags: string[][];
}): string | undefined {
  if (ev.kind !== KIND_COMMENT) return undefined;
  return ev.tags.find((t) => t[0] === "E" && t[1])?.[1];
}

/**
 * The fold's reaction tally for one message, as the kind-7 events the reaction
 * UI aggregates.
 *
 * Synthesized rather than stored: the fold has already deduped per reactor and
 * resolved deletes, so re-deriving from raw rows would undo that work. The ids
 * are the real reaction rumor ids, so a later self-delete still matches.
 */
function reactionEventsFor(
  targetId: string,
  reactions: Map<string, Map<string, ReactionEntry>>,
): NostrEvent[] | undefined {
  const byEmoji = reactions.get(targetId);
  if (!byEmoji || byEmoji.size === 0) return undefined;
  const out: NostrEvent[] = [];
  for (const [emoji, entry] of byEmoji) {
    for (const [pubkey, rumorId] of entry.reactors) {
      out.push({
        id: rumorId,
        pubkey,
        kind: 7,
        content: entry.url ? `:${emoji}:` : emoji,
        tags: [
          ["e", targetId],
          ...(entry.url ? [["emoji", emoji, entry.url]] : []),
        ],
        created_at: 0,
        sig: "",
      } as NostrEvent);
    }
  }
  return out;
}

/**
 * A stored rumor as grimoire's renderers expect an event.
 *
 * `sig` is empty and stays empty: a rumor has none by construction — authorship
 * was proved by the seal signature at ingest (CORD-01) — and inventing one would
 * claim a proof that does not exist. Every renderer here reads content, tags,
 * kind and pubkey; nothing re-verifies.
 */
function toEvent(ev: {
  rumorId: string;
  author: string;
  kind: number;
  content: string;
  tags: string[][];
  createdAt: number;
}) {
  return {
    id: ev.rumorId,
    pubkey: ev.author,
    kind: ev.kind,
    content: ev.content,
    tags: ev.tags,
    created_at: ev.createdAt,
    sig: "",
  };
}

/** The timeline's collapse reason, as the chat UI names it. */
function collapsedAs(
  reason: CollapseReason | undefined,
): "timed-out" | "no-permission" | "unauthorized" {
  return reason === "timeout"
    ? "timed-out"
    : reason === "held"
      ? "unauthorized"
      : "no-permission";
}
