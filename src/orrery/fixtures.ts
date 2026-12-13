/**
 * Fixture data for the specimen. Nothing here is fetched, and no name is a
 * real app other than Grimoire's own views: the people, apps and sites are
 * placeholders.
 */
import {
  AtSign,
  BookOpen,
  CalendarDays,
  Camera,
  Compass,
  Feather,
  ListMusic,
  MessageCircle,
  Newspaper,
  NotebookPen,
  Rss,
  UserRound,
} from "lucide-react";
import { NSITE_KIND_NAMED } from "@/lib/nsite-kinds";
import type {
  HomePageModel,
  OrreryApp,
  Post,
  SetupModel,
  ShelfModel,
  WidgetModel,
} from "./types";

/** NIP-5D named napplet manifest. */
const NAPPLET_KIND_NAMED = 35129;

/** 2026-11-02T00:00:00Z, so the specimen reads the same every day. */
const PUBLISHED = 1793577600;
const DAY = 86400;

const system = (
  id: string,
  name: string,
  glyph: OrreryApp["glyph"],
  summary: string,
): OrreryApp => ({
  id,
  name,
  kind: "system",
  eventKind: null,
  publisher: "Grimoire",
  summary,
  glyph,
  updatedAt: PUBLISHED,
  capabilities: ["read", "relays"],
});

export const feed = system(
  "feed",
  "Feed",
  Rss,
  "Posts from people you follow.",
);
export const profile = system(
  "profile",
  "Profile",
  UserRound,
  "A person's page.",
);
export const chat = system("chat", "Chat", MessageCircle, "Group chats.");
export const mentions = system(
  "mentions",
  "Mentions",
  AtSign,
  "Posts that mention you.",
);

export const tideline: OrreryApp = {
  id: "tideline",
  name: "Tideline",
  kind: "app",
  eventKind: NAPPLET_KIND_NAMED,
  publisher: "Wren",
  summary: "A calm reader for long posts.",
  glyph: BookOpen,
  updatedAt: PUBLISHED - 3 * DAY,
  capabilities: ["read", "storage"],
};

export const quill: OrreryApp = {
  id: "quill",
  name: "Quill",
  kind: "app",
  eventKind: NAPPLET_KIND_NAMED,
  publisher: "Soren",
  summary: "Drafts and notes.",
  glyph: Feather,
  updatedAt: PUBLISHED - 9 * DAY,
  capabilities: ["read", "storage", "post"],
};

export const almanac: OrreryApp = {
  id: "almanac",
  name: "Almanac",
  kind: "app",
  eventKind: NAPPLET_KIND_NAMED,
  publisher: "Ines",
  summary: "Events near you.",
  glyph: CalendarDays,
  updatedAt: PUBLISHED - 21 * DAY,
  capabilities: ["read", "relays"],
};

export const lantern: OrreryApp = {
  id: "lantern",
  name: "Lantern",
  kind: "app",
  eventKind: NAPPLET_KIND_NAMED,
  publisher: "Wren",
  summary: "Photos from people you follow.",
  glyph: Camera,
  updatedAt: PUBLISHED - 2 * DAY,
  capabilities: ["read"],
};

export const mirasBlog: OrreryApp = {
  id: "miras-blog",
  name: "Mira's blog",
  kind: "site",
  eventKind: NSITE_KIND_NAMED,
  publisher: "Mira",
  summary: "Essays on slow software.",
  glyph: NotebookPen,
  updatedAt: PUBLISHED - 5 * DAY,
  address: "blog.mira.example",
  capabilities: ["own-address"],
};

export const fieldNotes: OrreryApp = {
  id: "field-notes",
  name: "Field Notes",
  kind: "site",
  eventKind: NSITE_KIND_NAMED,
  publisher: "Soren",
  summary: "A weekly letter.",
  glyph: Newspaper,
  updatedAt: PUBLISHED - 12 * DAY,
  address: "notes.soren.example",
  capabilities: ["own-address"],
};

export const wayfinder: OrreryApp = {
  id: "wayfinder",
  name: "Wayfinder",
  kind: "site",
  eventKind: NSITE_KIND_NAMED,
  publisher: "Ines",
  summary: "Maps people drew by hand.",
  glyph: Compass,
  updatedAt: PUBLISHED - 30 * DAY,
  address: "wayfinder.ines.example",
  capabilities: ["own-address"],
};

export const mixtape: OrreryApp = {
  id: "mixtape",
  name: "Mixtape",
  kind: "app",
  eventKind: NAPPLET_KIND_NAMED,
  publisher: "Mira",
  summary: "Playlists friends made.",
  glyph: ListMusic,
  updatedAt: PUBLISHED - 6 * DAY,
  capabilities: ["read", "storage"],
};

export const posts: Post[] = [
  {
    id: "p1",
    author: "Wren",
    text: "The tide tables are up for the week. Low water at six.",
    ago: "4 min",
  },
  {
    id: "p2",
    author: "Soren",
    text: "Finished the letterpress run. Forty prints, three keepers.",
    ago: "18 min",
  },
  {
    id: "p3",
    author: "Ines",
    text: "Market moved to the square on Saturday. Bring a bag.",
    ago: "1 h",
  },
  {
    id: "p4",
    author: "Mira",
    text: "New essay: what a home screen is for.",
    ago: "2 h",
  },
  {
    id: "p5",
    author: "Wren",
    text: "Fog this morning. The harbour is one grey sheet.",
    ago: "3 h",
  },
];

export const mentionsWidget: WidgetModel = {
  id: "w-mentions",
  size: "small",
  title: "Mentions",
  spellName: "Mentions of you",
  count: 4,
  countLabel: "new mentions",
  posts,
};

export const latestWidget: WidgetModel = {
  id: "w-latest",
  size: "medium",
  title: "Latest",
  spellName: "Posts by people you follow",
  count: 12,
  countLabel: "new posts",
  posts,
};

export const liveWidget: WidgetModel = {
  id: "w-live",
  size: "large",
  title: "Harbour",
  spellName: "Posts tagged harbour",
  count: 5,
  countLabel: "posts today",
  posts,
};

export const homePages: HomePageModel[] = [
  {
    id: "page-1",
    name: "Home",
    widgets: [mentionsWidget, latestWidget],
    apps: [tideline, mirasBlog, quill, almanac, lantern, fieldNotes],
  },
  {
    id: "page-2",
    name: "Reading",
    widgets: [liveWidget],
    apps: [wayfinder, mixtape],
  },
];

export const dockApps: (OrreryApp | null)[] = [feed, mentions, chat, profile];

export const followedShelf: ShelfModel = {
  id: "shelf-followed",
  title: "Apps and sites by people you follow",
  spellName: "Apps and sites by people you follow",
  apps: [tideline, mirasBlog, lantern, fieldNotes, mixtape, wayfinder],
};

export const readingSetup: SetupModel = {
  id: "setup-reading",
  name: "Slow reading",
  author: "Mira",
  summary: "Two pages for long posts and letters.",
  pages: [
    {
      name: "Read",
      apps: [tideline, mirasBlog, fieldNotes],
      feeds: ["Long posts by people you follow"],
    },
    {
      name: "Keep",
      apps: [quill, mixtape],
      feeds: ["Posts you saved", "Mentions of you"],
    },
  ],
  newAppIds: ["field-notes", "mixtape"],
};

export const openApps: OrreryApp[] = [tideline, mirasBlog, feed];
