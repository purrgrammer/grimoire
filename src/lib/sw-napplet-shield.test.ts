import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * public/sw.js answers an offline navigation with the cached index.html. For
 * the napplet shield that would boot a second grimoire inside the napplet's
 * parent frame, so the shield is precached and never replaced by the app.
 */

type Listener = (event: unknown) => void;

function loadWorker(cached: Record<string, string>) {
  const listeners: Record<string, Listener> = {};
  const precached: string[] = [];
  const self = {
    addEventListener: (type: string, fn: Listener) => (listeners[type] = fn),
    skipWaiting: () => {},
    clients: { claim: () => Promise.resolve() },
    location: { origin: "https://grimoire.test" },
  };
  const caches = {
    open: async () => ({
      addAll: async (urls: string[]) => void precached.push(...urls),
      put: async () => {},
    }),
    keys: async () => [],
    match: async (req: string | { url: string }) => {
      const url = typeof req === "string" ? req : new URL(req.url).pathname;
      return url in cached ? new Response(cached[url]) : undefined;
    },
  };
  const offline = () => Promise.reject(new TypeError("offline"));
  new Function(
    "self",
    "caches",
    "fetch",
    readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8"),
  )(self, caches, offline);
  return { listeners, precached };
}

async function navigateOffline(path: string, cached: Record<string, string>) {
  const { listeners } = loadWorker(cached);
  let answer: Promise<Response> | undefined;
  listeners.fetch({
    request: {
      url: `https://grimoire.test${path}`,
      method: "GET",
      mode: "navigate",
    },
    respondWith: (p: Promise<Response>) => (answer = p),
  });
  return answer ? (await answer).text() : undefined;
}

describe("the service worker and the napplet shield", () => {
  it("precaches the shield", async () => {
    const { listeners, precached } = loadWorker({});
    let done: Promise<unknown> | undefined;
    listeners.install({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(precached).toContain("/napplet-shield.html");
  });

  it("never serves index.html in place of the shield", async () => {
    const body = await navigateOffline("/napplet-shield.html", {
      "/index.html": "<html>grimoire</html>",
    });
    expect(body).not.toContain("grimoire");
  });

  it("still serves index.html for an app route offline", async () => {
    const body = await navigateOffline("/some/route", {
      "/index.html": "<html>grimoire</html>",
    });
    expect(body).toContain("grimoire");
  });
});
