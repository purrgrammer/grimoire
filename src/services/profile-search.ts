import { Index } from "flexsearch";
import type { NostrEvent } from "nostr-tools";
import { getProfileContent } from "applesauce-core/helpers";
import { getDisplayName } from "@/lib/nostr-utils";
import {
  emojiShortcodesToPlainText,
  getEmojiTags,
  type EmojiTag,
} from "@/lib/emoji-helpers";
import eventStore from "./event-store";
import db from "./db";

/**
 * Searchable text for a profile. Names carrying NIP-30 shortcodes are indexed
 * both raw and flattened, so ":H::e::n::k::y:" matches a query for "henky".
 */
function buildNameText(
  profile: ProfileSearchResult,
  emojis: EmojiTag[],
): string {
  const names = [profile.displayName, profile.username].filter(
    (name): name is string => Boolean(name),
  );
  const flattened = emojis.length
    ? names.map((name) => emojiShortcodesToPlainText(name, emojis))
    : [];

  return [...names, ...flattened, profile.nip05]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/**
 * What the index holds for a profile: its names, and its pubkey so a pasted
 * hex prefix still resolves.
 */
function buildSearchText(nameText: string, pubkey: string): string {
  return `${nameText} ${pubkey}`;
}

export interface ProfileSearchResult {
  pubkey: string;
  displayName: string;
  username?: string;
  nip05?: string;
  picture?: string;
  event?: NostrEvent;
}

/**
 * Singleton service for profile search and synchronous profile lookups.
 * Auto-initializes on module load by:
 * 1. Loading profiles from IndexedDB (fast startup)
 * 2. Subscribing to EventStore for new profiles
 */
class ProfileSearchService {
  private index: Index;
  private profiles: Map<string, ProfileSearchResult>;
  /**
   * Lowercased names and NIP-05 per pubkey, for matching INSIDE a name.
   *
   * The index tokenizes "forward": it knows every prefix of every word and
   * nothing else, so "kamoto" never finds "Satoshi Nakamoto" and "pamplona"
   * never finds "vitorpamplona". Indexing every substring instead ("full")
   * would also do it for each 64-character pubkey — two thousand entries per
   * profile — so the index keeps answering prefixes, which rank first, and a
   * linear pass over these strings supplies the rest. No pubkey in here: a
   * two-letter query would match the hex of nearly everyone.
   */
  private nameTexts: Map<string, string>;
  private initialized = false;

  constructor() {
    this.profiles = new Map();
    this.nameTexts = new Map();
    this.index = new Index({
      tokenize: "forward",
      cache: true,
      resolution: 9,
    });
  }

  /**
   * Initialize the service by loading from IndexedDB and subscribing to EventStore
   */
  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    // Load from Dexie first (persisted profiles for fast startup)
    try {
      const cachedProfiles = await db.profiles.toArray();
      for (const profile of cachedProfiles) {
        const { pubkey, created_at, ...metadata } = profile;
        const result: ProfileSearchResult = {
          pubkey,
          displayName: getDisplayName(pubkey, metadata),
          username: metadata?.name,
          nip05: metadata?.nip05,
          picture: metadata?.picture,
        };
        const nameText = buildNameText(result, profile.emojis ?? []);
        this.profiles.set(pubkey, result);
        this.nameTexts.set(pubkey, nameText);
        this.index.add(pubkey, buildSearchText(nameText, pubkey));
      }
      console.debug(
        `[ProfileSearch] Loaded ${cachedProfiles.length} profiles from IndexedDB`,
      );
    } catch (err) {
      console.warn("[ProfileSearch] Failed to load from IndexedDB:", err);
    }

    // Subscribe to EventStore for new kind 0 events
    eventStore.timeline([{ kinds: [0] }]).subscribe({
      next: (events) => {
        for (const event of events) {
          this.addProfile(event);
        }
      },
      error: (err) => {
        console.warn("[ProfileSearch] EventStore subscription error:", err);
      },
    });
  }

  /**
   * Add a profile to the search index
   */
  async addProfile(event: NostrEvent): Promise<void> {
    if (event.kind !== 0) return;

    const pubkey = event.pubkey;

    // `eventStore.timeline()` re-emits the WHOLE list for every profile that
    // arrives, so each one is offered again on every later arrival. Indexing
    // an id flexsearch already holds is an update — remove, then add — which
    // made a batch of n new profiles cost n² index writes.
    if (this.profiles.get(pubkey)?.event?.id === event.id) return;

    const metadata = getProfileContent(event);

    const profile: ProfileSearchResult = {
      pubkey,
      displayName: getDisplayName(pubkey, metadata),
      username: metadata?.name,
      nip05: metadata?.nip05,
      picture: metadata?.picture,
      event,
    };

    const nameText = buildNameText(profile, getEmojiTags(event));
    this.profiles.set(pubkey, profile);
    this.nameTexts.set(pubkey, nameText);

    await this.index.addAsync(pubkey, buildSearchText(nameText, pubkey));
  }

  /**
   * Add multiple profiles in batch
   */
  async addProfiles(events: NostrEvent[]): Promise<void> {
    for (const event of events) {
      await this.addProfile(event);
    }
  }

  /**
   * Remove a profile from the search index
   */
  async removeProfile(pubkey: string): Promise<void> {
    this.profiles.delete(pubkey);
    this.nameTexts.delete(pubkey);
    await this.index.removeAsync(pubkey);
  }

  /**
   * Search profiles by query string
   */
  async search(
    query: string,
    options: { limit?: number; offset?: number } = {},
  ): Promise<ProfileSearchResult[]> {
    const { limit = 10, offset = 0 } = options;

    if (!query.trim()) {
      // Return recent profiles when no query
      const items = Array.from(this.profiles.values()).slice(
        offset,
        offset + limit,
      );
      return items;
    }

    const needle = query.trim().toLowerCase();
    const wanted = limit + offset;

    // Prefix matches first, in the index's own order.
    const ids = (await this.index.searchAsync(needle, {
      limit: wanted,
    })) as string[];

    // Then names that merely CONTAIN the query, until the page is full. One
    // pass over a Map of short strings; it stops as soon as it has enough.
    if (ids.length < wanted) {
      const seen = new Set(ids);
      for (const [pubkey, nameText] of this.nameTexts) {
        if (seen.has(pubkey) || !nameText.includes(needle)) continue;
        ids.push(pubkey);
        if (ids.length >= wanted) break;
      }
    }

    // Map IDs to profiles
    const items = ids
      .slice(offset, offset + limit)
      .map((id) => this.profiles.get(id))
      .filter(Boolean) as ProfileSearchResult[];

    return items;
  }

  /**
   * Get profile by pubkey (synchronous)
   */
  getByPubkey(pubkey: string): ProfileSearchResult | undefined {
    return this.profiles.get(pubkey);
  }

  /**
   * Get total number of indexed profiles
   */
  get size(): number {
    return this.profiles.size;
  }
}

// Singleton instance
const profileSearch = new ProfileSearchService();

// Auto-initialize on module load
profileSearch.init();

export default profileSearch;
