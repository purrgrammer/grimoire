import type { BuiltinThemeId } from "./types";

/**
 * The "System" theme: not a palette of its own but a choice that follows the
 * OS colour scheme (`prefers-color-scheme`), live.
 *
 * It is stored as the theme id `"system"` and resolved to one of two built-in
 * themes every time the scheme is read. The theme model has no notion of a
 * preferred light or dark variant, so it resolves to the default of each.
 */
export const SYSTEM_THEME_ID = "system";

export type ColorScheme = "light" | "dark";

/** The built-in theme "System" resolves to for each OS colour scheme. */
export const SYSTEM_THEME_FOR_SCHEME: Record<ColorScheme, BuiltinThemeId> = {
  light: "light",
  dark: "dark",
};

/**
 * What "System" means where the OS scheme cannot be read (no `matchMedia`):
 * dark, the app's default theme.
 */
const FALLBACK_SCHEME: ColorScheme = "dark";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function darkQuery(): MediaQueryList | null {
  try {
    if (typeof window === "undefined" || !window.matchMedia) return null;
    return window.matchMedia(DARK_QUERY) ?? null;
  } catch {
    return null;
  }
}

/** The OS colour scheme right now. */
export function getSystemColorScheme(): ColorScheme {
  const query = darkQuery();
  if (!query) return FALLBACK_SCHEME;
  return query.matches ? "dark" : "light";
}

/**
 * Call `onChange` whenever the OS colour scheme flips. Returns the
 * unsubscribe function. A no-op where `matchMedia` is unavailable.
 */
export function subscribeSystemColorScheme(onChange: () => void): () => void {
  const query = darkQuery();
  if (!query) return () => undefined;
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }
  // WebViews and Safari before 14 only have the deprecated pair.
  if (typeof query.addListener === "function") {
    query.addListener(onChange);
    return () => query.removeListener(onChange);
  }
  return () => undefined;
}

/**
 * The id of the theme to actually paint: "system" becomes the built-in theme
 * for `scheme`; every other id is returned untouched.
 */
export function resolveThemeId(themeId: string, scheme: ColorScheme): string {
  return themeId === SYSTEM_THEME_ID
    ? SYSTEM_THEME_FOR_SCHEME[scheme]
    : themeId;
}
