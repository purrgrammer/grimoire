import type { LucideIcon } from "lucide-react";

/**
 * What an icon on Home is.
 * - `system`: one of Grimoire's own views (Feed, Profile…), built in.
 * - `app`: a napplet (NIP-5D). It runs inside this app, with the permissions
 *   its manifest asks for.
 * - `site`: an nsite (NIP-5A). It runs on its own address, apart from this
 *   app and from every other one. That is the trust difference its ring
 *   marks.
 */
export type AppKind = "system" | "app" | "site";

/** What a manifest can ask for, in the terms the listing explains. */
export type Capability = "read" | "relays" | "storage" | "post" | "own-address";

export interface OrreryApp {
  id: string;
  name: string;
  kind: AppKind;
  /** The Nostr event kind behind it; `null` for a built-in view. */
  eventKind: number | null;
  publisher: string;
  summary: string;
  glyph: LucideIcon;
  /** Unix seconds of the published version. */
  updatedAt: number;
  /** A site's own address. */
  address?: string;
  capabilities: Capability[];
}

export type AppIconState = "default" | "pressed" | "loading" | "broken";

export interface Post {
  id: string;
  author: string;
  text: string;
  /** How long ago, already worded ("12 min"). Fixture text, not a clock. */
  ago: string;
}

export type WidgetSize = "small" | "medium" | "large";
export type WidgetState = "ready" | "loading" | "empty" | "error";

export interface WidgetModel {
  id: string;
  size: WidgetSize;
  title: string;
  /** The spell (kind 777) that feeds it. */
  spellName: string;
  /** Small: the number and what it counts. */
  count?: number;
  countLabel?: string;
  /** Medium and large. */
  posts?: Post[];
}

export interface HomePageModel {
  id: string;
  name: string;
  widgets: WidgetModel[];
  apps: OrreryApp[];
}

/** A row of the store, built from a spell. */
export interface ShelfModel {
  id: string;
  title: string;
  spellName: string;
  apps: OrreryApp[];
}

/** A spellbook (kind 30777) read as something you can add to Home. */
export interface SetupModel {
  id: string;
  name: string;
  author: string;
  summary: string;
  pages: { name: string; apps: OrreryApp[]; feeds: string[] }[];
  /** Ids of apps in the setup that are not on Home yet. */
  newAppIds: string[];
}

export type Verification = "checked" | "checking" | "failed";
