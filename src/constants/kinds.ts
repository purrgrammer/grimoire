import {
  Activity,
  AlertCircle,
  ArrowRight,
  Award,
  BarChart3,
  Bitcoin,
  ShieldCheck,
  Bookmark,
  Calendar,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  CircleDot,
  Cloud,
  Coins,
  HandCoins,
  Compass,
  LogOut,
  Phone,
  Database,
  Eye,
  EyeOff,
  FileCode,
  FileDiff,
  FileEdit,
  FileText,
  Filter,
  Flag,
  FolderGit2,
  Gavel,
  GitBranch,
  GitMerge,
  Globe,
  Boxes,
  GitPullRequest,
  GraduationCap,
  BookHeart,
  HardDrive,
  Hash,
  Heart,
  Highlighter,
  Image,
  Key,
  Landmark,
  Library,
  List,
  ListChecks,
  ListFilter,
  ListMusic,
  Lock,
  Mail,
  Map,
  MapPin,
  MapPinCheck,
  MessageCircle,
  MessageSquare,
  Mic,
  Music,
  Package,
  PackageOpen,
  Pin,
  Podcast,
  Play,
  Presentation,
  Radio,
  Repeat,
  Search,
  Settings,
  Shield,
  ShieldBan,
  ShoppingBag,
  Smile,
  Star,
  Tag,
  Ticket,
  Trash2,
  User,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  UserX,
  Video,
  Wallet,
  Palette,
  WandSparkles,
  XCircle,
  Zap,
  ScrollText,
  type LucideIcon,
  Check,
  ThumbsUp,
} from "lucide-react";

export interface CommunityNip {
  title: string;
  identifier: string;
  pubkey: string;
  relayHints?: string[];
}

export interface EventKind {
  kind: number | string;
  name: string;
  description: string;
  nip: string;
  icon: LucideIcon;
  communityNip?: CommunityNip;
}

export const SPELL_KIND = 777;
export const SPELLBOOK_KIND = 30777;
export const SCROLL_KIND = 1227;
export const PAYMENT_TARGETS_KIND = 10133;
/**
 * On-chain zap (Ditto's `NIP.md`). The number pairs with NIP-57's: 9735 is
 * Lightning's P2P port, 8333 is Bitcoin mainnet's.
 */
export const ONCHAIN_ZAP_KIND = 8333;
/**
 * Scruple Tips — a draft NIP (nostr-protocol/nips#2579), not yet merged. Both
 * numbers may still change, so nothing outside this file spells them out.
 * 9322 is a tip carrying a P2PK-locked `scashA…` eCash token; 10022 is the
 * recipient's replaceable tip configuration (receiving keys and federations).
 */
export const SCRUPLE_TIP_KIND = 9322;
export const SCRUPLE_TIP_CONFIG_KIND = 10022;

/**
 * P2P orders (NIP-69). Scruple Talk publishes its XSL/BTC orderbook on the
 * same kind with its own tags (`side`, `sats_per_xsl`, …); see
 * `src/lib/scruple-order.ts`.
 */
export const P2P_ORDER_KIND = 38383;

/**
 * Scruple Talk trade receipts and reviews/disputes. Mostro uses the same
 * numbers with other tags (38384 user rating, 38385 instance info); see
 * `src/lib/scruple-trade.ts` for how the two are told apart.
 */
export const SCRUPLE_TRADE_RECEIPT_KIND = 38384;
export const SCRUPLE_TRADE_REVIEW_KIND = 38385;

// NKBIP-01 is published as a community NIP (kind 30817), not a nostr-protocol
// NIP, so the badge resolves to that event. No relay hints: outbox resolves it.
const NKBIP01_COMMUNITY_NIP: CommunityNip = {
  title: "NKBIP-01",
  identifier: "nkbip-01",
  pubkey: "fd208ee8c8f283780a9552896e4823cc9dc6bfd442063889577106940fd927c1",
};

export const EVENT_KINDS: Record<number | string, EventKind> = {
  // Core protocol kinds
  0: {
    kind: 0,
    name: "Profile",
    description: "User Metadata",
    nip: "01",
    icon: User,
  },
  1: {
    kind: 1,
    name: "Note",
    description: "Short Text Note",
    nip: "10",
    icon: MessageSquare,
  },
  2: {
    kind: 2,
    name: "Relay Recommendation",
    description: "Recommend Relay",
    nip: "01",
    icon: Radio,
  },
  3: {
    kind: 3,
    name: "Contact List",
    description: "Follows",
    nip: "02",
    icon: Users,
  },
  4: {
    kind: 4,
    name: "Encrypted DM",
    description: "Encrypted Direct Messages",
    nip: "04",
    icon: Lock,
  },
  5: {
    kind: 5,
    name: "Deletion",
    description: "Event Deletion Request",
    nip: "09",
    icon: Trash2,
  },
  6: {
    kind: 6,
    name: "Repost",
    description: "Repost",
    nip: "18",
    icon: Repeat,
  },
  7: {
    kind: 7,
    name: "Reaction",
    description: "Reaction",
    nip: "25",
    icon: Heart,
  },
  8: {
    kind: 8,
    name: "Badge Award",
    description: "Badge Award",
    nip: "58",
    icon: Award,
  },
  9: {
    kind: 9,
    name: "Chat",
    description: "Chat Message",
    nip: "C7",
    icon: MessageCircle,
  },

  // Group chat
  10: {
    kind: 10,
    name: "Group Reply",
    description: "Group Chat Threaded Reply",
    nip: "29",
    icon: MessageCircle,
  },
  11: {
    kind: 11,
    name: "Thread",
    description: "Thread",
    nip: "7D",
    icon: Landmark,
  },
  12: {
    kind: 12,
    name: "Group Thread",
    description: "Group Thread Reply",
    nip: "29",
    icon: MessageCircle,
  },
  13: { kind: 13, name: "Seal", description: "Seal", nip: "59", icon: Lock },
  14: {
    kind: 14,
    name: "Direct Message",
    description: "Direct Message",
    nip: "17",
    icon: MessageSquare,
  },
  15: {
    kind: 15,
    name: "File Message",
    description: "File Message",
    nip: "17",
    icon: FileText,
  },
  16: {
    kind: 16,
    name: "Generic Repost",
    description: "Generic Repost",
    nip: "18",
    icon: Repeat,
  },
  17: {
    kind: 17,
    name: "Website Reaction",
    description: "Reaction to a website",
    nip: "25",
    icon: Heart,
  },

  18: {
    kind: 18,
    name: "Repost",
    description: "Repost with optional comment",
    nip: "18",
    icon: Repeat,
  },

  // Media
  20: {
    kind: 20,
    name: "Picture",
    description: "Picture",
    nip: "68",
    icon: Image,
  },
  21: {
    kind: 21,
    name: "Video",
    description: "Video Event",
    nip: "71",
    icon: Video,
  },
  22: {
    kind: 22,
    name: "Short Video",
    description: "Short-form Portrait Video Event",
    nip: "71",
    icon: Video,
  },
  24: {
    kind: 24,
    name: "Public Message",
    description: "Public Message",
    nip: "A4",
    icon: MessageSquare,
  },

  // References (NKBIP-03) - External spec, commented out
  // 30: {
  //   kind: 30,
  //   name: "Internal Reference",
  //   description: "Internal reference",
  //   nip: "NKBIP-03",
  //   icon: Link,
  // },
  // 31: {
  //   kind: 31,
  //   name: "External Reference",
  //   description: "External web reference",
  //   nip: "NKBIP-03",
  //   icon: ExternalLink,
  // },
  // 32: {
  //   kind: 32,
  //   name: "Hardcopy Reference",
  //   description: "Hardcopy reference",
  //   nip: "NKBIP-03",
  //   icon: BookOpen,
  // },
  // 33: {
  //   kind: 33,
  //   name: "Prompt Reference",
  //   description: "Prompt reference",
  //   nip: "NKBIP-03",
  //   icon: MessageSquareText,
  // },

  // Channels
  40: {
    kind: 40,
    name: "Channel Create",
    description: "Channel Creation",
    nip: "28",
    icon: Hash,
  },
  41: {
    kind: 41,
    name: "Channel Metadata",
    description: "Channel Metadata",
    nip: "28",
    icon: Settings,
  },
  42: {
    kind: 42,
    name: "Channel Message",
    description: "Channel Message",
    nip: "28",
    icon: MessageSquare,
  },
  43: {
    kind: 43,
    name: "Channel Hide",
    description: "Channel Hide Message",
    nip: "28",
    icon: EyeOff,
  },
  44: {
    kind: 44,
    name: "Channel Mute",
    description: "Channel Mute User",
    nip: "28",
    icon: Eye,
  },

  // Podcasts
  54: {
    kind: 54,
    name: "Podcast Episode",
    description: "Podcast Episode",
    nip: "F4",
    icon: Podcast,
  },

  // Special events
  62: {
    kind: 62,
    name: "Vanish Request",
    description: "Request to Vanish",
    nip: "62",
    icon: Trash2,
  },
  64: {
    kind: 64,
    name: "Chess",
    description: "Chess (PGN)",
    nip: "64",
    icon: Package,
  },
  78: {
    kind: 78,
    name: "App Data",
    description: "Application-specific Data",
    nip: "78",
    icon: Settings,
  },

  // Marmot Protocol - External spec, commented out
  // 443: {
  //   kind: 443,
  //   name: "KeyPackage",
  //   description: "KeyPackage",
  //   nip: "Marmot",
  //   icon: Key,
  // },
  // 444: {
  //   kind: 444,
  //   name: "Welcome Message",
  //   description: "Welcome Message",
  //   nip: "Marmot",
  //   icon: Mail,
  // },
  // 445: {
  //   kind: 445,
  //   name: "Group Event",
  //   description: "Group Event",
  //   nip: "Marmot",
  //   icon: Users,
  // },

  // Merge Requests
  818: {
    kind: 818,
    name: "Merge Request",
    description: "Merge Requests",
    nip: "54",
    icon: GitMerge,
  },

  // Marketplace
  1018: {
    kind: 1018,
    name: "Poll Response",
    description: "Response to a poll",
    nip: "88",
    icon: ListChecks,
  },

  // Data vending machine
  5000: {
    kind: 5000,
    name: "Job Request",
    description: "Data vending machine job request",
    nip: "90",
    icon: BarChart3,
  },
  6000: {
    kind: 6000,
    name: "Job Result",
    description: "Data vending machine job result",
    nip: "90",
    icon: BarChart3,
  },
  7000: {
    kind: 7000,
    name: "Job Feedback",
    description: "Job feedback",
    nip: "90",
    icon: MessageCircle,
  },

  // Marketplace
  1021: {
    kind: 1021,
    name: "Bid",
    description: "Bid",
    nip: "15",
    icon: ShoppingBag,
  },
  1022: {
    kind: 1022,
    name: "Bid Confirm",
    description: "Bid confirmation",
    nip: "15",
    icon: ShoppingBag,
  },

  // Content
  1040: {
    kind: 1040,
    name: "Timestamp",
    description: "OpenTimestamps",
    nip: "03",
    icon: Calendar,
  },
  1059: {
    kind: 1059,
    name: "Gift Wrap",
    description: "Gift Wrap",
    nip: "59",
    icon: Package,
  },
  1063: {
    kind: 1063,
    name: "File Metadata",
    description: "File Metadata",
    nip: "94",
    icon: FileText,
  },
  1068: {
    kind: 1068,
    name: "Poll",
    description: "Poll",
    nip: "88",
    icon: ListChecks,
  },
  1111: {
    kind: 1111,
    name: "Comment",
    description: "Comment",
    nip: "22",
    icon: MessageCircle,
  },
  1244: {
    kind: 1244,
    name: "Voice Comment",
    description: "Voice Message Comment",
    nip: "A0",
    icon: Mic,
  },
  1222: {
    kind: 1222,
    name: "Voice Message",
    description: "Voice Message",
    nip: "A0",
    icon: Mic,
  },
  1227: {
    kind: 1227,
    name: "Scroll",
    description: "WebAssembly Scroll Program",
    nip: "5C",
    icon: ScrollText,
  },
  1234: {
    kind: 1234,
    name: "Draft Checkpoint",
    description: "Draft Checkpoint",
    nip: "37",
    icon: FileEdit,
  },
  1311: {
    kind: 1311,
    name: "Live Chat",
    description: "Live Chat Message",
    nip: "53",
    icon: MessageCircle,
  },
  1337: {
    kind: 1337,
    name: "Code",
    description: "Code Snippet",
    nip: "C0",
    icon: FileCode,
  },

  // Git stuff
  1617: {
    kind: 1617,
    name: "Patch",
    description: "Git Patches",
    nip: "34",
    icon: FileDiff,
  },
  1618: {
    kind: 1618,
    name: "Pull Request",
    description: "Git Pull Requests",
    nip: "34",
    icon: GitPullRequest,
  },
  1619: {
    kind: 1619,
    name: "PR Updates",
    description: "Pull Request Updates",
    nip: "34",
    icon: GitBranch,
  },
  1621: {
    kind: 1621,
    name: "Issue",
    description: "Issues",
    nip: "34",
    icon: AlertCircle,
  },
  1622: {
    kind: 1622,
    name: "Git Reply",
    description: "Git Replies (deprecated)",
    nip: "34",
    icon: MessageCircle,
  },
  1630: {
    kind: 1630,
    name: "Open Status",
    description: "Open",
    nip: "34",
    icon: CircleDot,
  },
  1631: {
    kind: 1631,
    name: "Applied/Merged",
    description: "Applied / Merged for Patches; Resolved for Issues",
    nip: "34",
    icon: CheckCircle2,
  },
  1632: {
    kind: 1632,
    name: "Closed Status",
    description: "Closed",
    nip: "34",
    icon: XCircle,
  },
  1633: {
    kind: 1633,
    name: "Draft Status",
    description: "Draft",
    nip: "34",
    icon: FileEdit,
  },

  // Problem tracking - External spec (nostrocket), commented out
  // 1971: {
  //   kind: 1971,
  //   name: "Problem Tracker",
  //   description: "Problem Tracker",
  //   nip: "nostrocket",
  //   icon: Bug,
  // },

  // Moderation
  1984: {
    kind: 1984,
    name: "Report",
    description: "Reporting",
    nip: "56",
    icon: Flag,
  },
  1985: {
    kind: 1985,
    name: "Label",
    description: "Label",
    nip: "32",
    icon: Tag,
  },
  // 1986: {
  //   kind: 1986,
  //   name: "Relay Reviews",
  //   description: "Relay reviews",
  //   nip: "",
  //   icon: Star,
  // },
  // 1987: {
  //   kind: 1987,
  //   name: "AI Embeddings",
  //   description: "AI Embeddings / Vector lists",
  //   nip: "NKBIP-02",
  //   icon: Brain,
  // },

  // Torrents
  2003: {
    kind: 2003,
    name: "Torrent",
    description: "Torrent",
    nip: "35",
    icon: Package,
  },
  2004: {
    kind: 2004,
    name: "Torrent Comment",
    description: "Torrent Comment",
    nip: "35",
    icon: MessageCircle,
  },
  // 2022: {
  //   kind: 2022,
  //   name: "Coinjoin Pool",
  //   description: "Coinjoin Pool",
  //   nip: "joinstr",
  //   icon: Coins,
  // },

  3367: {
    kind: 3367,
    name: "Color Moment",
    description: "Color Moment",
    nip: "CM",
    icon: Palette,
    communityNip: {
      title: "NIP-CM",
      identifier: "nip-cm-color-moments",
      pubkey:
        "86184109eae937d8d6f980b4a0b46da4ef0d983eade403ee1b4c0b6bde238b47",
    },
  },

  // Cyberspace: DECK-0003 SNO (Simple Nostr Objects). Not a NIP, hence
  // `nip: ""`. https://github.com/arkin0x/cyberspace/blob/master/decks/DECK-0003-sno.md
  3330: {
    kind: 3330,
    name: "Cyberspace Shard",
    description: "An SNO object hidden at a place in cyberspace (DECK-0003)",
    nip: "",
    icon: Boxes,
  },
  11333: {
    kind: 11333,
    name: "Cyberspace Avatar",
    description: "An avatar carrying an SNO object (DECK-0003)",
    nip: "",
    icon: Boxes,
  },
  33331: {
    kind: 33331,
    name: "SNO Object",
    description: "Simple Nostr Object: a small 3D mesh as JSON (DECK-0003)",
    nip: "",
    icon: Boxes,
  },

  // Community
  4550: {
    kind: 4550,
    name: "Community Post",
    description: "Community Post Approval",
    nip: "72",
    icon: Users,
  },

  // Nsites
  5128: {
    kind: 5128,
    name: "Nsite Snapshot",
    description: "nsite manifest snapshot",
    nip: "5A",
    icon: Globe,
  },
  5129: {
    kind: 5129,
    name: "Napplet Snapshot",
    description: "Napplet manifest snapshot",
    nip: "5D",
    icon: Boxes,
  },

  // Cashu
  7374: {
    kind: 7374,
    name: "Reserved Cashu Token",
    description: "Reserved Cashu Wallet Tokens",
    nip: "60",
    icon: Wallet,
  },
  7375: {
    kind: 7375,
    name: "Cashu Token",
    description: "Cashu Wallet Tokens",
    nip: "60",
    icon: Wallet,
  },
  7376: {
    kind: 7376,
    name: "Cashu History",
    description: "Cashu Wallet History",
    nip: "60",
    icon: Wallet,
  },

  // Geocaching
  7516: {
    kind: 7516,
    name: "Geocache Log",
    description: "Geocache log",
    nip: "CC",
    icon: MapPin,
  },
  7517: {
    kind: 7517,
    name: "Geocache Proof",
    description: "Geocache proof of find",
    nip: "CC",
    icon: MapPinCheck,
  },

  // User management
  8000: {
    kind: 8000,
    name: "Add User",
    description: "Add User",
    nip: "43",
    icon: UserPlus,
  },
  8001: {
    kind: 8001,
    name: "Remove User",
    description: "Remove User",
    nip: "43",
    icon: UserMinus,
  },

  // Zaps
  9321: {
    kind: 9321,
    name: "Nutzap",
    description: "Nutzap",
    nip: "61",
    icon: Zap,
  },
  // Draft NIP (nostr-protocol/nips#2579), unnumbered — `nip: ""` until it is.
  [SCRUPLE_TIP_KIND]: {
    kind: SCRUPLE_TIP_KIND,
    name: "Scruple Tip",
    description: "Scruple eCash tip (draft NIP)",
    nip: "",
    icon: HandCoins,
  },
  // 9467: {
  //   kind: 9467,
  //   name: "Tidal Login",
  //   description: "Tidal login",
  //   nip: "Tidal-nostr",
  //   icon: LogIn,
  // },

  // Zaps
  9041: {
    kind: 9041,
    name: "Zap Goal",
    description: "Zap Goal",
    nip: "75",
    icon: Zap,
  },
  9734: {
    kind: 9734,
    name: "Zap Request",
    description: "Zap Request",
    nip: "57",
    icon: Zap,
  },
  9735: { kind: 9735, name: "Zap", description: "Zap", nip: "57", icon: Zap },
  // Specified in Ditto's own NIP.md rather than as a numbered NIP, and not
  // published as a kind-30817 community NIP either, so there is nothing for a
  // badge to resolve — hence `nip: ""`, the same as grimoire's own kinds.
  [ONCHAIN_ZAP_KIND]: {
    kind: ONCHAIN_ZAP_KIND,
    name: "On-chain Zap",
    description: "On-chain Bitcoin zap attribution",
    nip: "",
    icon: Bitcoin,
  },
  [SPELL_KIND]: {
    kind: SPELL_KIND,
    name: "Spell",
    description: "REQ Command Spell",
    nip: "",
    icon: WandSparkles,
  },
  [SPELLBOOK_KIND]: {
    kind: SPELLBOOK_KIND,
    name: "Spellbook",
    description: "Grimoire Layout Configuration",
    nip: "",
    icon: BookHeart,
  },
  9802: {
    kind: 9802,
    name: "Highlight",
    description: "Highlights",
    nip: "84",
    icon: Highlighter,
  },

  // Lists (kind 10000+)
  10000: {
    kind: 10000,
    name: "Mute List",
    description: "Mute list",
    nip: "51",
    icon: EyeOff,
  },
  10001: {
    kind: 10001,
    name: "Pin List",
    description: "Pin list",
    nip: "51",
    icon: Pin,
  },
  10002: {
    kind: 10002,
    name: "Relay List",
    description: "Relay List Metadata",
    nip: "65",
    icon: Radio,
  },
  10003: {
    kind: 10003,
    name: "Bookmark List",
    description: "Bookmark list",
    nip: "51",
    icon: Bookmark,
  },
  10004: {
    kind: 10004,
    name: "Community List",
    description: "Communities list",
    nip: "51",
    icon: Users,
  },
  10005: {
    kind: 10005,
    name: "Public Chat List",
    description: "Public chats list",
    nip: "51",
    icon: MessageCircle,
  },
  10006: {
    kind: 10006,
    name: "Blocked Relay List",
    description: "Blocked relays list",
    nip: "51",
    icon: ShieldBan,
  },
  10007: {
    kind: 10007,
    name: "Search Relay List",
    description: "Search relays list",
    nip: "51",
    icon: Search,
  },
  10008: {
    kind: 10008,
    name: "Profile Badge",
    description: "Profile Badges",
    nip: "58",
    icon: Award,
  },
  10009: {
    kind: 10009,
    name: "User Group List",
    description: "User groups",
    nip: "51",
    icon: Users,
  },
  10011: {
    kind: 10011,
    name: "External Identities",
    description: "External Identities",
    nip: "39",
    icon: UserCheck,
  },
  10012: {
    kind: 10012,
    name: "Favorite Relay List",
    description: "Favorite relays list",
    nip: "51",
    icon: Star,
  },
  10013: {
    kind: 10013,
    name: "Private Event Relay",
    description: "Private event relay list",
    nip: "37",
    icon: Lock,
  },
  10015: {
    kind: 10015,
    name: "Interest List",
    description: "Interests list",
    nip: "51",
    icon: Heart,
  },
  10017: {
    kind: 10017,
    name: "Git Authors",
    description: "Code follow list (NIP-34 event producers)",
    nip: "51",
    icon: FileCode,
  },
  10018: {
    kind: 10018,
    name: "Favorite Repositories",
    description: "Favorite git repositories list",
    nip: "51",
    icon: FolderGit2,
  },
  10019: {
    kind: 10019,
    name: "Nutzap Mint Rec",
    description: "Nutzap Mint Recommendation",
    nip: "61",
    icon: Coins,
  },
  [SCRUPLE_TIP_CONFIG_KIND]: {
    kind: SCRUPLE_TIP_CONFIG_KIND,
    name: "Scruple Tip Config",
    description:
      "Scruple Tip Configuration (draft NIP): tip receiving keys, accepted federations and tip relays",
    nip: "",
    icon: Coins,
  },
  10020: {
    kind: 10020,
    name: "Media Follow List",
    description: "Media follows",
    nip: "51",
    icon: Play,
  },
  10027: {
    kind: 10027,
    name: "Favorite Scrolls",
    description: "Favorite scrolls list",
    nip: "5C",
    icon: ScrollText,
  },
  10030: {
    kind: 10030,
    name: "Emoji List",
    description: "User emoji list",
    nip: "51",
    icon: Smile,
  },
  10050: {
    kind: 10050,
    name: "DM Relay List",
    description: "Relay list to receive DMs",
    nip: "51",
    icon: Mail,
  },
  10051: {
    kind: 10051,
    name: "KeyPackage Relays",
    description: "KeyPackage Relays List",
    nip: "Marmot",
    icon: Key,
  },
  10040: {
    kind: 10040,
    name: "Trusted Providers",
    description: "Trusted Assertion Provider List",
    nip: "85",
    icon: Shield,
  },
  10054: {
    kind: 10054,
    name: "Favorite Podcasts",
    description: "Favorite podcasts list",
    nip: "51",
    icon: Star,
  },
  10063: {
    kind: 10063,
    name: "Blossom Server List",
    description: "User's Blossom blob storage servers",
    nip: "B7",
    icon: HardDrive,
  },
  10064: {
    kind: 10064,
    name: "Authored Podcasts",
    description: "Authored podcasts list",
    nip: "51",
    icon: Mic,
  },
  10096: {
    kind: 10096,
    name: "File Storage",
    description: "File storage server list (deprecated)",
    nip: "96",
    icon: Cloud,
  },
  10101: {
    kind: 10101,
    name: "Wiki Authors",
    description: "Good wiki authors",
    nip: "54",
    icon: Users,
  },
  10102: {
    kind: 10102,
    name: "Wiki Relays",
    description: "Good wiki relays",
    nip: "54",
    icon: Radio,
  },
  [PAYMENT_TARGETS_KIND]: {
    kind: PAYMENT_TARGETS_KIND,
    name: "Payment Targets",
    description: "Payment addresses across networks",
    nip: "A3",
    icon: Wallet,
  },
  10154: {
    kind: 10154,
    name: "Podcast Metadata",
    description: "Podcast Metadata",
    nip: "F4",
    icon: Podcast,
  },
  10166: {
    kind: 10166,
    name: "Relay Monitor",
    description: "Relay Monitor Announcement",
    nip: "66",
    icon: Activity,
  },
  10317: {
    kind: 10317,
    name: "Grasp List",
    description: "User Grasp List",
    nip: "34",
    icon: FolderGit2,
  },
  10777: {
    kind: 10777,
    name: "Favorite Spells",
    description:
      'User\'s favorite spells ("e" tags) and bookmarked spellbooks ("a" tags)',
    nip: "",
    icon: WandSparkles,
  },
  10312: {
    kind: 10312,
    name: "Room Presence",
    description: "Room Presence",
    nip: "53",
    icon: Users,
  },
  // 10377: {
  //   kind: 10377,
  //   name: "Proxy Announce",
  //   description: "Proxy Announcement",
  //   nip: "Nostr Epoxy",
  //   icon: Network,
  // },
  // 11111: {
  //   kind: 11111,
  //   name: "Transport Method",
  //   description: "Transport Method Announcement",
  //   nip: "Nostr Epoxy",
  //   icon: Truck,
  // },

  // Wallet & Auth
  13194: {
    kind: 13194,
    name: "Wallet Info",
    description: "Wallet Info",
    nip: "47",
    icon: Wallet,
  },
  13534: {
    kind: 13534,
    name: "Relay Members",
    description: "Membership Lists",
    nip: "43",
    icon: Users,
  },
  15129: {
    kind: 15129,
    name: "Napplet Manifest",
    description: "Root napplet manifest",
    nip: "5D",
    icon: Boxes,
  },
  15128: {
    kind: 15128,
    name: "Nsite Manifest",
    description: "Root nsite manifest",
    nip: "5A",
    icon: Globe,
  },
  // 14388: {
  //   kind: 14388,
  //   name: "Sound Effect List",
  //   description: "User Sound Effect Lists",
  //   nip: "Corny Chat",
  //   icon: Music,
  // },
  17375: {
    kind: 17375,
    name: "Cashu Wallet Event",
    description: "Cashu Wallet Event",
    nip: "60",
    icon: Wallet,
  },
  // 21000: {
  //   kind: 21000,
  //   name: "Lightning Pub RPC",
  //   description: "Lightning Pub RPC",
  //   nip: "Lightning.Pub",
  //   icon: Zap,
  // },
  22242: {
    kind: 22242,
    name: "Client Auth",
    description: "Client Authentication",
    nip: "42",
    icon: Key,
  },
  23194: {
    kind: 23194,
    name: "Wallet Request",
    description: "Wallet Request",
    nip: "47",
    icon: Wallet,
  },
  23195: {
    kind: 23195,
    name: "Wallet Response",
    description: "Wallet Response",
    nip: "47",
    icon: Wallet,
  },
  24133: {
    kind: 24133,
    name: "Nostr Connect",
    description: "Nostr Connect",
    nip: "46",
    icon: Key,
  },
  24242: {
    kind: 24242,
    name: "Blossom Blobs",
    description: "Blobs stored on mediaservers",
    nip: "B7",
    icon: Database,
  },
  27235: {
    kind: 27235,
    name: "HTTP Auth",
    description: "HTTP Authentication",
    nip: "98",
    icon: Key,
  },
  28934: {
    kind: 28934,
    name: "Join Request",
    description: "Relay join request with invite code",
    nip: "43",
    icon: UserPlus,
  },
  28935: {
    kind: 28935,
    name: "Invite Request",
    description: "Request invite code from relay",
    nip: "43",
    icon: Mail,
  },
  28936: {
    kind: 28936,
    name: "Leave Request",
    description: "Request to revoke relay access",
    nip: "43",
    icon: UserMinus,
  },

  // Group moderation — the table in NIP-29's "Group state -- or moderation".
  // 9003, 9004 and 9006 left the spec but are still on relays, so they keep a
  // name; `nip29-kinds.test.ts` holds the rest to the spec's list.
  9000: {
    kind: 9000,
    name: "Group Put User",
    description: "Adds a user to a group, or sets their roles",
    nip: "29",
    icon: UserCheck,
  },
  9001: {
    kind: 9001,
    name: "Group Remove User",
    description: "Removes a user from a group",
    nip: "29",
    icon: UserX,
  },
  9002: {
    kind: 9002,
    name: "Group Edit Metadata",
    description: "Edits a group's name, picture, about and flags",
    nip: "29",
    icon: Settings,
  },
  9003: {
    kind: 9003,
    name: "Group Add Permission",
    description: "Group add permission (deprecated)",
    nip: "29",
    icon: Shield,
  },
  9004: {
    kind: 9004,
    name: "Group Remove Permission",
    description: "Group remove permission (deprecated)",
    nip: "29",
    icon: Shield,
  },
  9005: {
    kind: 9005,
    name: "Group Delete Event",
    description: "Deletes an event from a group",
    nip: "29",
    icon: Trash2,
  },
  9006: {
    kind: 9006,
    name: "Group Edit Status",
    description: "Group edit status (deprecated)",
    nip: "29",
    icon: Settings,
  },
  9007: {
    kind: 9007,
    name: "Group Create",
    description: "Creates a group on a relay",
    nip: "29",
    icon: UserPlus,
  },
  9008: {
    kind: 9008,
    name: "Group Delete",
    description: "Deletes a group from a relay",
    nip: "29",
    icon: Trash2,
  },
  9009: {
    kind: 9009,
    name: "Group Create Invite",
    description: "Creates an invite code for a group",
    nip: "29",
    icon: Ticket,
  },
  9010: {
    kind: 9010,
    name: "Group Pin List",
    description: "Replaces a group's list of pinned events",
    nip: "29",
    icon: Pin,
  },
  9021: {
    kind: 9021,
    name: "Group Join Request",
    description: "Asks a relay for admission to a group",
    nip: "29",
    icon: Users,
  },
  9022: {
    kind: 9022,
    name: "Group Leave Request",
    description: "Asks a relay to remove you from a group",
    nip: "29",
    icon: LogOut,
  },

  // Replaceable events (kind 30000+)
  30000: {
    kind: 30000,
    name: "Follow Set",
    description: "Follow sets",
    nip: "51",
    icon: Users,
  },
  30001: {
    kind: 30001,
    name: "Generic List",
    description: "Generic lists (deprecated)",
    nip: "51",
    icon: List,
  },
  30002: {
    kind: 30002,
    name: "Relay Set",
    description: "Relay sets",
    nip: "51",
    icon: Radio,
  },
  30003: {
    kind: 30003,
    name: "Bookmark Set",
    description: "Bookmark sets",
    nip: "51",
    icon: Bookmark,
  },
  30004: {
    kind: 30004,
    name: "Curation Set",
    description: "Curation sets",
    nip: "51",
    icon: ListFilter,
  },
  30005: {
    kind: 30005,
    name: "Video Set",
    description: "Video sets",
    nip: "51",
    icon: Video,
  },
  30006: {
    kind: 30006,
    name: "Picture Set",
    description: "Picture sets",
    nip: "51",
    icon: Image,
  },
  30007: {
    kind: 30007,
    name: "Kind Mute Set",
    description: "Kind mute sets",
    nip: "51",
    icon: Filter,
  },
  30008: {
    kind: 30008,
    name: "Badge Set",
    description: "Badge Set",
    nip: "58",
    icon: Award,
  },
  30009: {
    kind: 30009,
    name: "Badge",
    description: "Badge Definition",
    nip: "58",
    icon: Award,
  },
  30015: {
    kind: 30015,
    name: "Interest Set",
    description: "Interest sets",
    nip: "51",
    icon: Heart,
  },
  30017: {
    kind: 30017,
    name: "Stall",
    description: "Create or update a stall",
    nip: "15",
    icon: ShoppingBag,
  },
  30018: {
    kind: 30018,
    name: "Product",
    description: "Create or update a product",
    nip: "15",
    icon: ShoppingBag,
  },
  30019: {
    kind: 30019,
    name: "Marketplace UI/UX",
    description: "Marketplace UI/UX",
    nip: "15",
    icon: BookHeart,
  },
  30020: {
    kind: 30020,
    name: "Product Auction",
    description: "Product sold as an auction",
    nip: "15",
    icon: Gavel,
  },
  30023: {
    kind: 30023,
    name: "Article",
    description: "Long-form Content",
    nip: "23",
    icon: FileText,
  },
  30024: {
    kind: 30024,
    name: "Draft Article",
    description: "Draft Long-form Content",
    nip: "23",
    icon: FileText,
  },
  30030: {
    kind: 30030,
    name: "Emoji Set",
    description: "Emoji sets",
    nip: "51",
    icon: Smile,
  },
  30040: {
    kind: 30040,
    name: "Publication Index",
    description: "Curated Publication Index",
    nip: "NKBIP-01",
    icon: Library,
    communityNip: NKBIP01_COMMUNITY_NIP,
  },
  30041: {
    kind: 30041,
    name: "Publication Content",
    description: "Curated Publication Content",
    nip: "NKBIP-01",
    icon: FileText,
    communityNip: NKBIP01_COMMUNITY_NIP,
  },
  30063: {
    kind: 30063,
    name: "App Release",
    description: "Release artifact sets",
    nip: "51",
    icon: Package,
  },
  30078: {
    kind: 30078,
    name: "App Data",
    description: "Application-specific Data",
    nip: "78",
    icon: Settings,
  },
  30142: {
    kind: 30142,
    name: "Educational Resource",
    description: "AMB Educational Resource Metadata",
    nip: "AMB",
    icon: GraduationCap,
    communityNip: {
      title: "NIP-AMB",
      identifier: "edufeed-amb",
      pubkey:
        "bdc21f93b1e2cb75608cecd7a0a00a779779d9367dc9798bd9f213f06c95bc48",
    },
  },
  30166: {
    kind: 30166,
    name: "Relay Discovery",
    description: "Relay Discovery",
    nip: "66",
    icon: Compass,
  },
  30267: {
    kind: 30267,
    name: "App Collection",
    description: "App curation sets",
    nip: "51",
    icon: BookHeart,
  },
  30311: {
    kind: 30311,
    name: "Live Event",
    description: "Live Event",
    nip: "53",
    icon: Video,
  },
  30382: {
    kind: 30382,
    name: "User Assertion",
    description: "User Trusted Assertion",
    nip: "85",
    icon: ShieldCheck,
  },
  30383: {
    kind: 30383,
    name: "Event Assertion",
    description: "Event Trusted Assertion",
    nip: "85",
    icon: ShieldCheck,
  },
  30384: {
    kind: 30384,
    name: "Address Assertion",
    description: "Addressable Trusted Assertion",
    nip: "85",
    icon: ShieldCheck,
  },
  30385: {
    kind: 30385,
    name: "External Assertion",
    description: "Trusted Assertion: External Identifier",
    nip: "85",
    icon: ShieldCheck,
  },
  30312: {
    kind: 30312,
    name: "Interactive Room",
    description: "Interactive Room",
    nip: "53",
    icon: Users,
  },
  30313: {
    kind: 30313,
    name: "Conference Event",
    description: "Conference Event",
    nip: "53",
    icon: Presentation,
  },
  30315: {
    kind: 30315,
    name: "User Status",
    description: "User Statuses",
    nip: "38",
    icon: MessageSquare,
  },
  // 30388: {
  //   kind: 30388,
  //   name: "Slide Set",
  //   description: "Slide Set",
  //   nip: "Corny Chat",
  //   icon: Presentation,
  // },
  30402: {
    kind: 30402,
    name: "Classified",
    description: "Classified Listing",
    nip: "99",
    icon: ShoppingBag,
  },
  30403: {
    kind: 30403,
    name: "Classified Draft",
    description: "Draft Classified Listing",
    nip: "99",
    icon: ShoppingBag,
  },
  30617: {
    kind: 30617,
    name: "Repository",
    description: "Repository announcements",
    nip: "34",
    icon: FolderGit2,
  },
  30618: {
    kind: 30618,
    name: "Repo State",
    description: "Repository state announcements",
    nip: "34",
    icon: FolderGit2,
  },
  30817: {
    kind: 30817,
    name: "Community NIP",
    description: "Community-published NIP document",
    nip: "",
    icon: FileText,
  },
  30818: {
    kind: 30818,
    name: "Wiki",
    description: "Wiki article",
    nip: "54",
    icon: FileText,
  },
  30819: {
    kind: 30819,
    name: "Wiki Redirect",
    description: "Redirects",
    nip: "54",
    icon: ArrowRight,
  },
  31234: {
    kind: 31234,
    name: "Draft Event",
    description: "Draft Event",
    nip: "37",
    icon: FileEdit,
  },
  // 31388: {
  //   kind: 31388,
  //   name: "Link Set",
  //   description: "Link Set",
  //   nip: "Corny Chat",
  //   icon: Link,
  // },
  // 31890: {
  //   kind: 31890,
  //   name: "Feed",
  //   description: "Feed",
  //   nip: "NUD: Custom Feeds",
  //   icon: Rss,
  // },
  // Attestr attestation. Not a NIP: specified in the author's own draft,
  // https://github.com/dadofsambonzuki/attestr/blob/main/docs/attestation-nip.md
  // so there is nothing for a badge to resolve — hence `nip: ""`.
  31871: {
    kind: 31871,
    name: "Attestation",
    description: "An attestor's verdict on another event (Attestr)",
    nip: "",
    icon: ShieldCheck,
  },
  31922: {
    kind: 31922,
    name: "Calendar Event",
    description: "Date-Based Calendar Event",
    nip: "52",
    icon: CalendarDays,
  },
  31923: {
    kind: 31923,
    name: "Calendar Event",
    description: "Time-Based Calendar Event",
    nip: "52",
    icon: CalendarClock,
  },
  31924: {
    kind: 31924,
    name: "Calendar",
    description: "Calendar",
    nip: "52",
    icon: Calendar,
  },
  31925: {
    kind: 31925,
    name: "Calendar RSVP",
    description: "Calendar Event RSVP",
    nip: "52",
    icon: Calendar,
  },
  31989: {
    kind: 31989,
    name: "Recommendation",
    description: "Handler recommendation",
    nip: "89",
    icon: Star,
  },
  31990: {
    kind: 31990,
    name: "Handler",
    description: "Handler information",
    nip: "89",
    icon: Package,
  },
  32267: {
    kind: 32267,
    name: "App",
    description: "Software Application",
    nip: "82",
    icon: Package,
    communityNip: {
      title: "NIP-82",
      identifier: "82",
      pubkey:
        "78ce6faa72264387284e647ba6938995735ec8c7d5c5a65737e55130f026307d",
    },
  },
  // 32388: {
  //   kind: 32388,
  //   name: "Room Favorites",
  //   description: "User Room Favorites",
  //   nip: "Corny Chat",
  //   icon: Star,
  // },
  // 33388: {
  //   kind: 33388,
  //   name: "High Scores",
  //   description: "High Scores",
  //   nip: "Corny Chat",
  //   icon: Star,
  // },
  34128: {
    kind: 34128,
    name: "Legacy Nsite",
    description: "Legacy nsite manifest (deprecated)",
    nip: "5A",
    icon: Globe,
  },
  34235: {
    kind: 34235,
    name: "Video",
    description: "Addressable Video Event",
    nip: "71",
    icon: Video,
  },
  34236: {
    kind: 34236,
    name: "Short Video",
    description: "Addressable Short Video Event",
    nip: "71",
    icon: Video,
  },
  34139: {
    kind: 34139,
    name: "Playlist",
    description: "Music playlist",
    nip: "",
    icon: ListMusic,
  },
  // 34388: {
  //   kind: 34388,
  //   name: "Sound Effects",
  //   description: "Sound Effects",
  //   nip: "Corny Chat",
  //   icon: Music,
  // },
  34550: {
    kind: 34550,
    name: "Community",
    description: "Community Definition",
    nip: "72",
    icon: Users,
  },
  35128: {
    kind: 35128,
    name: "Named Nsite",
    description: "Named nsite manifest",
    nip: "5A",
    icon: Globe,
  },
  35129: {
    kind: 35129,
    name: "Named Napplet",
    description: "Named napplet manifest",
    nip: "5D",
    icon: Boxes,
  },
  36787: {
    kind: 36787,
    name: "Music Track",
    description: "Music track with audio and metadata",
    nip: "",
    icon: Music,
  },
  37516: {
    kind: 37516,
    name: "Geocache",
    description: "Geocache Listing",
    nip: "CC",
    icon: Map,
  },
  37517: {
    kind: 37517,
    name: "Geocache Curation",
    description: "Geocache Curation List",
    nip: "CC",
    icon: ListFilter,
  },
  38172: {
    kind: 38172,
    name: "Cashu Mint",
    description: "Cashu Mint Announcement",
    nip: "87",
    icon: Coins,
  },
  38173: {
    kind: 38173,
    name: "Fedimint Announce",
    description: "Fedimint Announcement",
    nip: "87",
    icon: Coins,
  },
  [P2P_ORDER_KIND]: {
    kind: P2P_ORDER_KIND,
    name: "P2P Order",
    description: "Peer-to-peer Order events",
    nip: "69",
    icon: ShoppingBag,
  },
  [SCRUPLE_TRADE_RECEIPT_KIND]: {
    kind: SCRUPLE_TRADE_RECEIPT_KIND,
    name: "Trade Receipt / Rating",
    description:
      "Scruple Talk trade receipt; Mostro uses this kind for user ratings",
    nip: "",
    icon: Check,
  },
  [SCRUPLE_TRADE_REVIEW_KIND]: {
    kind: SCRUPLE_TRADE_REVIEW_KIND,
    name: "Trade Review / Instance Info",
    description:
      "Scruple Talk trade review or dispute; Mostro uses this kind for instance info",
    nip: "",
    icon: ThumbsUp,
  },
  39089: {
    kind: 39089,
    name: "Starter Pack",
    description: "Starter packs",
    nip: "51",
    icon: PackageOpen,
  },
  39092: {
    kind: 39092,
    name: "Media Starter Pack",
    description: "Media starter packs",
    nip: "51",
    icon: Play,
  },
  39000: {
    kind: 39000,
    name: "Group",
    description: "Group Metadata",
    nip: "29",
    icon: Users,
  },
  39001: {
    kind: 39001,
    name: "Group Admins",
    description: "Group Admins List",
    nip: "29",
    icon: UserCheck,
  },
  39002: {
    kind: 39002,
    name: "Group Members",
    description: "Group Members List",
    nip: "29",
    icon: Users,
  },
  39003: {
    kind: 39003,
    name: "Group Roles",
    description: "The roles a group's relay supports",
    nip: "29",
    icon: Shield,
  },
  39004: {
    kind: 39004,
    name: "Group Participants",
    description: "Who is live in a group's audio/video space",
    nip: "29",
    icon: Phone,
  },
  39005: {
    kind: 39005,
    name: "Group Pinned Events",
    description: "Events pinned in a group, in display order",
    nip: "29",
    icon: Pin,
  },
  39701: {
    kind: 39701,
    name: "Web Bookmark",
    description: "Web bookmarks",
    nip: "B0",
    icon: Bookmark,
  },
};

export function getKindInfo(kind: number): EventKind | undefined {
  return EVENT_KINDS[kind];
}

export function getKindName(kind: number): string {
  return EVENT_KINDS[kind]?.name || `Kind ${kind}`;
}

export function getKindIcon(kind: number): LucideIcon {
  return EVENT_KINDS[kind]?.icon || MessageSquare;
}

export function getCommunityNipForNipId(
  nipId: string,
): CommunityNip | undefined {
  for (const entry of Object.values(EVENT_KINDS)) {
    if (entry.nip === nipId && entry.communityNip) {
      return entry.communityNip;
    }
  }
  return undefined;
}
