// @vitest-environment jsdom
/**
 * The "System" theme (#256): a stored choice of `"system"` that resolves to
 * the light or the dark built-in theme from `prefers-color-scheme`, and keeps
 * following it while the app is open.
 *
 * What must not move: an explicit choice (dark, light, plan9) ignores the OS
 * scheme entirely, and a first run with nothing stored still gets the default
 * handed to ThemeProvider.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { ThemeProvider, useTheme } from "./context";
import { darkTheme, lightTheme, plan9Theme } from "./builtin";
import {
  SYSTEM_THEME_ID,
  getSystemColorScheme,
  resolveThemeId,
  subscribeSystemColorScheme,
} from "./system";

const STORAGE_KEY = "grimoire-theme";

type Listener = () => void;

/** A `prefers-color-scheme: dark` MediaQueryList the test can flip. */
function fakeColorScheme(initial: "light" | "dark", legacy = false) {
  const listeners = new Set<Listener>();
  const query = {
    media: "(prefers-color-scheme: dark)",
    matches: initial === "dark",
    ...(legacy
      ? {
          addListener: (l: Listener) => listeners.add(l),
          removeListener: (l: Listener) => listeners.delete(l),
        }
      : {
          addEventListener: (_: string, l: Listener) => listeners.add(l),
          removeEventListener: (_: string, l: Listener) => listeners.delete(l),
        }),
  };
  const matchMedia = vi.fn(() => query);
  vi.stubGlobal("matchMedia", matchMedia);
  return {
    listeners,
    matchMedia,
    set(scheme: "light" | "dark") {
      query.matches = scheme === "dark";
      for (const l of [...listeners]) l();
    },
  };
}

function store(themeId: string) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ themeId, customThemes: [] }),
  );
}

function storedThemeId(): unknown {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}").themeId;
}

/** The background actually painted: the variable applyTheme() set on <html>. */
function background(): string {
  return document.documentElement.style.getPropertyValue("--background");
}

let hook: { current: ReturnType<typeof useTheme> };
const ctx = () => hook.current;

function mount(defaultTheme = "dark") {
  const view = renderHook(() => useTheme(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ThemeProvider defaultTheme={defaultTheme}>{children}</ThemeProvider>
    ),
  });
  hook = view.result;
  return view;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("style");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("resolveThemeId", () => {
  it("resolves system to the default light and dark themes", () => {
    expect(resolveThemeId(SYSTEM_THEME_ID, "light")).toBe("light");
    expect(resolveThemeId(SYSTEM_THEME_ID, "dark")).toBe("dark");
  });

  it("leaves every explicit choice alone", () => {
    for (const id of ["dark", "light", "plan9", "my-custom-theme"]) {
      expect(resolveThemeId(id, "light")).toBe(id);
      expect(resolveThemeId(id, "dark")).toBe(id);
    }
  });
});

describe("getSystemColorScheme", () => {
  it("reads prefers-color-scheme", () => {
    const os = fakeColorScheme("light");
    expect(getSystemColorScheme()).toBe("light");
    os.set("dark");
    expect(getSystemColorScheme()).toBe("dark");
  });

  it("is dark, the app default, where matchMedia does not exist", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(getSystemColorScheme()).toBe("dark");
  });

  it("is dark where matchMedia throws", () => {
    vi.stubGlobal("matchMedia", () => {
      throw new Error("nope");
    });
    expect(getSystemColorScheme()).toBe("dark");
  });
});

describe("subscribeSystemColorScheme", () => {
  it("notifies on a flip and stops after unsubscribe", () => {
    const os = fakeColorScheme("light");
    const onChange = vi.fn();
    const unsubscribe = subscribeSystemColorScheme(onChange);
    os.set("dark");
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(os.listeners.size).toBe(0);
    os.set("light");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("falls back to addListener/removeListener", () => {
    const os = fakeColorScheme("light", true);
    const onChange = vi.fn();
    const unsubscribe = subscribeSystemColorScheme(onChange);
    os.set("dark");
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(os.listeners.size).toBe(0);
  });

  it("is a no-op where matchMedia does not exist", () => {
    vi.stubGlobal("matchMedia", undefined);
    const unsubscribe = subscribeSystemColorScheme(() => undefined);
    expect(() => unsubscribe()).not.toThrow();
  });
});

describe("ThemeProvider with the system theme", () => {
  it("paints the light theme under a light OS scheme", () => {
    fakeColorScheme("light");
    store("system");
    mount();
    expect(ctx().themeId).toBe("system");
    expect(ctx().theme.id).toBe("light");
    expect(background()).toBe(lightTheme.colors.background);
  });

  it("paints the dark theme under a dark OS scheme", () => {
    fakeColorScheme("dark");
    store("system");
    mount();
    expect(ctx().themeId).toBe("system");
    expect(ctx().theme.id).toBe("dark");
    expect(background()).toBe(darkTheme.colors.background);
  });

  it("follows a live OS flip, both ways, without a remount", () => {
    const os = fakeColorScheme("light");
    store("system");
    mount();
    expect(background()).toBe(lightTheme.colors.background);

    act(() => os.set("dark"));
    expect(ctx().theme.id).toBe("dark");
    expect(background()).toBe(darkTheme.colors.background);

    act(() => os.set("light"));
    expect(ctx().theme.id).toBe("light");
    expect(background()).toBe(lightTheme.colors.background);

    // The choice is still "system" — a flip never rewrites it to a theme.
    expect(ctx().themeId).toBe("system");
    expect(storedThemeId()).toBe("system");
  });

  it("can be chosen and left through setTheme", () => {
    const os = fakeColorScheme("light");
    store("dark");
    mount();
    expect(background()).toBe(darkTheme.colors.background);

    act(() => ctx().setTheme(SYSTEM_THEME_ID));
    expect(storedThemeId()).toBe("system");
    expect(background()).toBe(lightTheme.colors.background);

    act(() => ctx().setTheme("plan9"));
    act(() => os.set("dark"));
    expect(storedThemeId()).toBe("plan9");
    expect(background()).toBe(plan9Theme.colors.background);
  });

  it("is not offered as a theme: availableThemes stays the real palettes", () => {
    fakeColorScheme("light");
    mount();
    expect(ctx().availableThemes.map((t) => t.id)).toEqual([
      "dark",
      "light",
      "plan9",
    ]);
  });

  it("does not let a custom theme answer to the id system", () => {
    fakeColorScheme("light");
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        themeId: "system",
        customThemes: [{ ...plan9Theme, id: "system", name: "Impostor" }],
      }),
    );
    mount();
    expect(ctx().theme.id).toBe("light");
  });

  it("removes its listener on unmount", () => {
    const os = fakeColorScheme("light");
    store("system");
    const view = mount();
    expect(os.listeners.size).toBe(1);
    view.unmount();
    expect(os.listeners.size).toBe(0);
    // A flip after unmount reaches nobody and repaints nothing.
    os.set("dark");
    expect(background()).toBe(lightTheme.colors.background);
  });

  it("falls back to dark where matchMedia does not exist", () => {
    vi.stubGlobal("matchMedia", undefined);
    store("system");
    expect(() => mount()).not.toThrow();
    expect(ctx().themeId).toBe("system");
    expect(ctx().theme.id).toBe("dark");
    expect(background()).toBe(darkTheme.colors.background);
  });
});

describe("ThemeProvider with an explicit choice", () => {
  it.each([
    ["dark", darkTheme],
    ["light", lightTheme],
    ["plan9", plan9Theme],
  ] as const)("keeps %s whatever the OS scheme does", (id, theme) => {
    // Start on the opposite scheme, then flip through both.
    const os = fakeColorScheme(id === "dark" ? "light" : "dark");
    store(id);
    mount("system");
    expect(ctx().themeId).toBe(id);
    expect(background()).toBe(theme.colors.background);

    act(() => os.set("dark"));
    act(() => os.set("light"));
    expect(ctx().themeId).toBe(id);
    expect(ctx().theme.id).toBe(id);
    expect(background()).toBe(theme.colors.background);
    expect(storedThemeId()).toBe(id);
  });

  it("gives a first run the default it was handed, not the OS scheme", () => {
    fakeColorScheme("light");
    mount("dark");
    expect(ctx().themeId).toBe("dark");
    expect(background()).toBe(darkTheme.colors.background);
    expect(storedThemeId()).toBe("dark");
  });
});

describe("index.html pre-paint guard", () => {
  const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

  function prePaint(): { background: string; foreground: string } {
    new Function(script)();
    const style = document.documentElement.style;
    return {
      background: style.getPropertyValue("--background"),
      foreground: style.getPropertyValue("--foreground"),
    };
  }

  const dark = {
    background: darkTheme.colors.background,
    foreground: darkTheme.colors.foreground,
  };
  // Nothing set: the stylesheet's own light colours stand.
  const untouched = { background: "", foreground: "" };

  it("exists", () => {
    expect(script).toContain(STORAGE_KEY);
  });

  it("paints dark for a first run, matching the default theme", () => {
    fakeColorScheme("light");
    expect(prePaint()).toEqual(dark);
  });

  it("paints dark for a stored dark choice under a light OS", () => {
    fakeColorScheme("light");
    store("dark");
    expect(prePaint()).toEqual(dark);
  });

  it("resolves system from the OS scheme", () => {
    fakeColorScheme("dark");
    store("system");
    expect(prePaint()).toEqual(dark);

    document.documentElement.removeAttribute("style");
    fakeColorScheme("light");
    expect(prePaint()).toEqual(untouched);
  });

  it("resolves system to dark where matchMedia does not exist", () => {
    vi.stubGlobal("matchMedia", undefined);
    store("system");
    expect(prePaint()).toEqual(dark);
  });

  it("leaves a stored light choice alone under a dark OS", () => {
    fakeColorScheme("dark");
    store("light");
    expect(prePaint()).toEqual(untouched);
  });

  it("survives unreadable storage", () => {
    fakeColorScheme("dark");
    localStorage.setItem(STORAGE_KEY, "{not json");
    expect(() => prePaint()).not.toThrow();
  });
});
