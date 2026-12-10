// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Platform from "./platform";

vi.mock("./grimoire-native", () => ({
  GrimoireNative: { openExternal: vi.fn() },
  pluginErrorCode: () => undefined,
}));
vi.mock("./platform", async (importOriginal) => ({
  ...(await importOriginal<typeof Platform>()),
  isNativeApp: () => false,
}));

import { openExternal } from "./links";

/** On the web, openExternal is window.open: it must apply the app's allowlist. */
describe("openExternal on the web", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    "javascript:void(0)",
    " JaVaScRiPt:void(0)",
    "java\tscript:void(0)",
    "data:text/html,x",
    "vbscript:x",
    "file:///etc/passwd",
    "/relative",
  ])("refuses %j", async (url) => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    expect(await openExternal(url)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    "https://example.com/",
    "lightning:lnbc1",
    "nostrconnect://abc?relay=wss%3A%2F%2Fr.example",
  ])("opens %j without an opener", async (url) => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    expect(await openExternal(url)).toBe(true);
    expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
  });
});
