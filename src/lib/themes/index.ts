// Types
export type {
  Theme,
  ThemeColors,
  ThemeSyntax,
  ThemeScrollbar,
  ThemeGradient,
  ThemeMeta,
  HSLValue,
  RGBValue,
  BuiltinThemeId,
} from "./types";
export { isBuiltinTheme } from "./types";

// Built-in themes
export {
  darkTheme,
  lightTheme,
  plan9Theme,
  builtinThemes,
  builtinThemeList,
  getBuiltinTheme,
} from "./builtin";

// Theme application
export { applyTheme, getThemeVariables } from "./apply";

// "System": follow the OS colour scheme
export type { ColorScheme } from "./system";
export {
  SYSTEM_THEME_ID,
  SYSTEM_THEME_FOR_SCHEME,
  getSystemColorScheme,
  subscribeSystemColorScheme,
  resolveThemeId,
} from "./system";

// Context and hooks
export { ThemeProvider, useTheme } from "./context";
