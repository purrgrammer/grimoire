/**
 * Global application settings with localStorage persistence
 */

import { BehaviorSubject } from "rxjs";

// ============================================================================
// Settings Types
// ============================================================================

/**
 * Post composition settings
 */
export interface PostSettings {
  /** Include Grimoire client tag in published events */
  includeClientTag: boolean;
}

/**
 * Appearance settings
 */
export interface AppearanceSettings {
  /** Show client tags in event UI */
  showClientTags: boolean;
  /** Load media inline (images, videos, audio) - when false, show compact links */
  loadMedia: boolean;
  /**
   * Fold chat replies under the message they answer.
   *
   * On, a reply leaves the timeline and its parent grows a "n replies" row that
   * opens the thread beside the channel. Off, replies stay inline where they
   * are, each under its own quote of the parent — which is what every version
   * before this did.
   *
   * A reply whose parent is not loaded is never folded either way: see
   * `foldThreads` (`src/lib/chat/threads.ts`).
   */
  collapseThreads: boolean;
  /**
   * Render posts that contain only emoji at a larger size.
   *
   * On by default, including for a settings blob stored before this existed —
   * `validateSettings` merges each section onto its defaults. What counts as
   * emoji-only is `getEmojiOnlyTier` (`src/lib/emoji-only.ts`); which surfaces
   * honour it is the `bigEmoji` option of `RichText`.
   */
  bigEmoji: boolean;
}

/**
 * Desktop notification settings.
 *
 * Opt-in, and `enabled` is INTENT rather than permission: the browser owns
 * whether notifications may be shown, this owns whether Grimoire would like to.
 * Both must say yes. `defaultLevel` is the bottom of the Concord cascade — what
 * a channel nobody has set a level on is worth (`concord-notif-prefs.ts`).
 */
export interface NotificationSettings {
  /** Whether Grimoire should raise desktop notifications at all */
  enabled: boolean;
  /** Fallback per-channel level: every message, only mentions, or none */
  defaultLevel: "all" | "mentions" | "nothing";
}

/**
 * Window settings.
 */
export interface WindowSettings {
  /**
   * Ask before closing a window.
   *
   * Off, the toolbar X and the `k` shortcut close the window at once. On, both
   * open a confirm dialog first (`CloseWindowButton`). Off by default — also
   * for a settings blob stored before this existed, since `validateSettings`
   * merges each section onto its defaults.
   */
  confirmClose: boolean;
}

/**
 * Complete application settings structure
 */
export interface AppSettings {
  __version: 1;
  post: PostSettings;
  appearance: AppearanceSettings;
  notifications: NotificationSettings;
  windows: WindowSettings;
}

// ============================================================================
// Default Settings
// ============================================================================

const DEFAULT_POST_SETTINGS: PostSettings = {
  includeClientTag: true,
};

const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  showClientTags: true,
  loadMedia: true,
  collapseThreads: true,
  bigEmoji: true,
};

/**
 * Off, and mentions-only when switched on.
 *
 * An explorer that started firing OS notifications the moment you opened a
 * community would be a misread of what it is for.
 */
const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: false,
  defaultLevel: "mentions",
};

const DEFAULT_WINDOW_SETTINGS: WindowSettings = {
  confirmClose: false,
};

export const DEFAULT_SETTINGS: AppSettings = {
  __version: 1,
  post: DEFAULT_POST_SETTINGS,
  appearance: DEFAULT_APPEARANCE_SETTINGS,
  notifications: DEFAULT_NOTIFICATION_SETTINGS,
  windows: DEFAULT_WINDOW_SETTINGS,
};

// ============================================================================
// Storage and Validation
// ============================================================================

const SETTINGS_STORAGE_KEY = "grimoire-settings-v2";

/**
 * Validate settings structure and return valid settings
 * Falls back to defaults for invalid sections
 */
function validateSettings(settings: unknown): AppSettings {
  if (!settings || typeof settings !== "object") {
    return DEFAULT_SETTINGS;
  }

  const s = settings as Record<string, unknown>;

  return {
    __version: 1,
    post: {
      ...DEFAULT_POST_SETTINGS,
      ...((s.post as object) || {}),
    },
    appearance: {
      ...DEFAULT_APPEARANCE_SETTINGS,
      ...((s.appearance as object) || {}),
    },
    // Merged onto the defaults like the sections above it, which is what lets a
    // settings blob stored before notifications existed load unchanged. A
    // section this version no longer has (the removed `inference`) is dropped
    // here rather than carried forward.
    notifications: {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      ...((s.notifications as object) || {}),
    },
    windows: {
      ...DEFAULT_WINDOW_SETTINGS,
      ...((s.windows as object) || {}),
    },
  };
}

/**
 * Migrate settings from old format to current version
 */
function migrateSettings(stored: unknown): AppSettings {
  if (!stored || typeof stored !== "object") {
    return DEFAULT_SETTINGS;
  }

  const s = stored as Record<string, unknown>;

  // If it's already current format, validate and return
  if (s.__version === 1) {
    return validateSettings(stored);
  }

  // Migrate from old flat structure
  const migrated: AppSettings = {
    ...DEFAULT_SETTINGS,
  };

  // Migrate old includeClientTag setting
  if ("includeClientTag" in s && typeof s.includeClientTag === "boolean") {
    migrated.post.includeClientTag = s.includeClientTag;
  }

  return migrated;
}

/**
 * Load settings from localStorage with migration support
 */
function loadSettings(): AppSettings {
  try {
    const stored = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      return migrateSettings(parsed);
    }

    // Check for old settings key
    const oldStored = localStorage.getItem("grimoire-settings");
    if (oldStored) {
      const parsed = JSON.parse(oldStored);
      const migrated = migrateSettings(parsed);
      // Save to new key
      saveSettings(migrated);
      // Clean up old key
      localStorage.removeItem("grimoire-settings");
      return migrated;
    }
  } catch (err) {
    console.error("Failed to load settings:", err);
  }
  return DEFAULT_SETTINGS;
}

/**
 * Save settings to localStorage with error handling
 */
function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch (err) {
    console.error("Failed to save settings:", err);
  }
}

// ============================================================================
// Settings Manager
// ============================================================================

/**
 * Global settings manager with reactive updates
 */
class SettingsManager {
  private settings$ = new BehaviorSubject<AppSettings>(loadSettings());

  /**
   * Observable stream of settings
   */
  get stream$() {
    return this.settings$.asObservable();
  }

  /**
   * Get current settings value (non-reactive)
   */
  get value(): AppSettings {
    return this.settings$.value;
  }

  /**
   * Get a specific setting within a section
   */
  getSetting<
    S extends keyof Omit<AppSettings, "__version">,
    K extends keyof AppSettings[S],
  >(section: S, key: K): AppSettings[S][K] {
    return this.settings$.value[section][key];
  }

  /**
   * Update a specific setting within a section
   */
  updateSetting<
    S extends keyof Omit<AppSettings, "__version">,
    K extends keyof AppSettings[S],
  >(section: S, key: K, value: AppSettings[S][K]): void {
    const newSettings = {
      ...this.settings$.value,
      [section]: {
        ...this.settings$.value[section],
        [key]: value,
      },
    };
    this.settings$.next(newSettings);
    saveSettings(newSettings);
  }

  /**
   * Reset all settings to defaults
   */
  reset(): void {
    this.settings$.next(DEFAULT_SETTINGS);
    saveSettings(DEFAULT_SETTINGS);
  }
}

/**
 * Global settings manager instance
 */
export const settingsManager = new SettingsManager();
