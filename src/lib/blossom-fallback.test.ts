import { describe, it, expect, vi } from "vitest";
import {
  MAX_CANDIDATES,
  MAX_CONCURRENT_PROBES,
  NEGATIVE_TTL_MS,
  SERVER_BACKOFF_MS,
  buildFallbackCandidates,
  createBlobFallbackResolver,
  parseBlobUrl,
} from "./blossom-fallback";

const SHA = "b1674191a88ec5cdd733e4240a81803105dc412d6c6708d53ab94fc248f4f553";
const OTHER =
  "ec4425ff5e9446080d2f70440188e3ca5d6da8713db7bdeef73d0ed54d9093f0";
const AUTHOR = "a".repeat(64);
const ME = "c".repeat(64);

function response(status: number, type = "image/png"): Response {
  return new Response(null, { status, headers: { "content-type": type } });
}

/** A fetch that answers 200 for the given URLs and 404 for the rest. */
function fetchServing(...alive: string[]) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
    response(alive.includes(String(input)) ? 200 : 404),
  );
}

describe("parseBlobUrl", () => {
  it("reads hash, extension and origin from a Blossom URL", () => {
    expect(parseBlobUrl(`https://cdn.example.com/${SHA}.png`)).toEqual({
      sha256: SHA,
      extension: "png",
      origin: "https://cdn.example.com",
    });
    expect(parseBlobUrl(`https://cdn.example.com/${SHA}`)).toEqual({
      sha256: SHA,
      origin: "https://cdn.example.com",
    });
  });

  it("uses the last 64-hex run in the path (BUD-03)", () => {
    expect(
      parseBlobUrl(`https://cdn.example.com/user/${OTHER}/media/${SHA}.pdf`)
        ?.sha256,
    ).toBe(SHA);
  });

  it("lowercases the hash", () => {
    expect(
      parseBlobUrl(`https://cdn.example.com/${SHA.toUpperCase()}.png`)?.sha256,
    ).toBe(SHA);
  });

  it("rejects URLs that do not address a blob", () => {
    expect(parseBlobUrl("https://example.com/cat.png")).toBeNull();
    expect(parseBlobUrl(`https://example.com/${SHA.slice(1)}.png`)).toBeNull();
    // A hash in the query string names nothing.
    expect(parseBlobUrl(`https://example.com/i.png?x=${SHA}`)).toBeNull();
    expect(parseBlobUrl("not a url")).toBeNull();
  });

  it("rejects anything that is not http(s)", () => {
    expect(parseBlobUrl(`blob:https://grimoire.example/${SHA}`)).toBeNull();
    expect(parseBlobUrl(`ftp://example.com/${SHA}.png`)).toBeNull();
    expect(parseBlobUrl(`javascript:alert("${SHA}")`)).toBeNull();
  });
});

describe("buildFallbackCandidates", () => {
  const address = parseBlobUrl(`https://dead.example/${SHA}.png`)!;

  it("builds <server>/<sha256>.<ext> in list order", () => {
    expect(
      buildFallbackCandidates(address, [
        "https://one.example/",
        "https://two.example",
      ]),
    ).toEqual([
      `https://one.example/${SHA}.png`,
      `https://two.example/${SHA}.png`,
    ]);
  });

  it("omits the extension when the original had none", () => {
    expect(
      buildFallbackCandidates(parseBlobUrl(`https://dead.example/${SHA}`)!, [
        "https://one.example",
      ]),
    ).toEqual([`https://one.example/${SHA}`]);
  });

  it("skips the origin that failed, duplicates and non-http(s) entries", () => {
    expect(
      buildFallbackCandidates(address, [
        "https://dead.example/",
        "https://one.example",
        "https://one.example/some/path",
        "javascript:alert(1)",
        "ws://relay.example",
        "https://user:pass@creds.example",
        "garbage",
        "",
      ]),
    ).toEqual([`https://one.example/${SHA}.png`]);
  });

  it("caps the number of candidates", () => {
    const servers = Array.from({ length: 50 }, (_, i) => `https://s${i}.test`);
    expect(buildFallbackCandidates(address, servers)).toHaveLength(
      MAX_CANDIDATES,
    );
    expect(buildFallbackCandidates(address, servers, 2)).toHaveLength(2);
  });
});

describe("createBlobFallbackResolver", () => {
  const broken = `https://dead.example/${SHA}.png`;

  it("returns the first server that has the blob, probing with HEAD", async () => {
    const fetch = fetchServing(`https://two.example/${SHA}.png`);
    const { resolve } = createBlobFallbackResolver({
      getServers: async () => ["https://one.example", "https://two.example"],
      fetch,
    });

    await expect(resolve(broken, [AUTHOR])).resolves.toBe(
      `https://two.example/${SHA}.png`,
    );
    expect(fetch.mock.calls.map((c) => String(c[0]))).toEqual([
      `https://one.example/${SHA}.png`,
      `https://two.example/${SHA}.png`,
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(init?.method).toBe("HEAD");
      expect(init?.credentials).toBe("omit");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("never probes or looks up servers for a non-blob URL", async () => {
    const fetch = fetchServing();
    const getServers = vi.fn(async () => ["https://one.example"]);
    const { resolve } = createBlobFallbackResolver({ getServers, fetch });

    await expect(
      resolve("https://example.com/cat.png", [AUTHOR]),
    ).resolves.toBeNull();
    await expect(
      resolve(`blob:https://x/${SHA}`, [AUTHOR]),
    ).resolves.toBeNull();
    expect(getServers).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does nothing without a pubkey to ask", async () => {
    const fetch = fetchServing();
    const getServers = vi.fn(async () => ["https://one.example"]);
    const { resolve } = createBlobFallbackResolver({ getServers, fetch });

    await expect(resolve(broken, [undefined])).resolves.toBeNull();
    expect(getServers).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("asks the author first and the next list only when that misses", async () => {
    const lists: Record<string, string[]> = {
      [AUTHOR]: ["https://author.example"],
      [ME]: ["https://mine.example"],
    };
    const getServers = vi.fn(async (pubkey: string) => lists[pubkey] ?? []);

    const hitOnAuthor = createBlobFallbackResolver({
      getServers,
      fetch: fetchServing(`https://author.example/${SHA}.png`),
    });
    await expect(hitOnAuthor.resolve(broken, [AUTHOR, ME])).resolves.toBe(
      `https://author.example/${SHA}.png`,
    );
    expect(getServers.mock.calls).toEqual([[AUTHOR]]);

    getServers.mockClear();
    const hitOnMine = createBlobFallbackResolver({
      getServers,
      fetch: fetchServing(`https://mine.example/${SHA}.png`),
    });
    await expect(hitOnMine.resolve(broken, [AUTHOR, ME])).resolves.toBe(
      `https://mine.example/${SHA}.png`,
    );
    expect(getServers.mock.calls).toEqual([[AUTHOR], [ME]]);
  });

  it("bounds the probes for one blob across every list", async () => {
    const fetch = fetchServing();
    const { resolve } = createBlobFallbackResolver({
      getServers: async (pubkey) =>
        Array.from({ length: 100 }, (_, i) => `https://${pubkey[0]}${i}.test`),
      fetch,
    });

    await expect(resolve(broken, [AUTHOR, ME])).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(MAX_CANDIDATES);
  });

  it("shares one probe set between concurrent callers", async () => {
    const fetch = fetchServing(`https://one.example/${SHA}.png`);
    const getServers = vi.fn(async () => ["https://one.example"]);
    const { resolve } = createBlobFallbackResolver({ getServers, fetch });

    const results = await Promise.all(
      Array.from({ length: 25 }, () => resolve(broken, [AUTHOR])),
    );
    expect(new Set(results)).toEqual(
      new Set([`https://one.example/${SHA}.png`]),
    );
    expect(getServers).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("remembers a hit", async () => {
    const fetch = fetchServing(`https://one.example/${SHA}.png`);
    const { resolve } = createBlobFallbackResolver({
      getServers: async () => ["https://one.example"],
      fetch,
    });
    await resolve(broken, [AUTHOR]);
    await resolve(broken, [AUTHOR]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("remembers a miss, then asks again once it expires", async () => {
    let time = 1_000;
    const fetch = fetchServing();
    const { resolve } = createBlobFallbackResolver({
      getServers: async () => ["https://one.example"],
      fetch,
      now: () => time,
    });

    await expect(resolve(broken, [AUTHOR])).resolves.toBeNull();
    await expect(resolve(broken, [AUTHOR])).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);

    time += NEGATIVE_TTL_MS + 1;
    await expect(resolve(broken, [AUTHOR])).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("limits concurrent HEAD requests across blobs", async () => {
    let inFlight = 0;
    let peak = 0;
    const fetch = vi.fn(async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return response(404);
    });
    const { resolve } = createBlobFallbackResolver({
      getServers: async () => ["https://one.example", "https://two.example"],
      fetch,
    });

    const urls = Array.from(
      { length: 20 },
      (_, i) => `https://dead.example/${i.toString(16).padStart(64, "0")}.png`,
    );
    await Promise.all(urls.map((url) => resolve(url, [AUTHOR])));

    expect(fetch).toHaveBeenCalledTimes(40);
    expect(peak).toBeLessThanOrEqual(MAX_CONCURRENT_PROBES);
  });

  it("backs off a server that fails at the network level", async () => {
    let time = 1_000;
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith("https://down.example")) {
        throw new TypeError("Failed to fetch");
      }
      return response(404);
    });
    const { resolve } = createBlobFallbackResolver({
      getServers: async () => ["https://down.example", "https://up.example"],
      fetch,
      now: () => time,
    });
    const calls = (host: string) =>
      fetch.mock.calls.filter((c) => String(c[0]).startsWith(host)).length;

    await resolve(broken, [AUTHOR]);
    await resolve(`https://dead.example/${OTHER}.png`, [AUTHOR]);
    expect(calls("https://down.example")).toBe(1);
    expect(calls("https://up.example")).toBe(2);

    time += SERVER_BACKOFF_MS + 1;
    await resolve(`https://dead.example/${"1".repeat(64)}.png`, [AUTHOR]);
    expect(calls("https://down.example")).toBe(2);
  });

  it("does not take an HTML page for the blob", async () => {
    const fetch = vi.fn(async () => response(200, "text/html; charset=utf-8"));
    const { resolve } = createBlobFallbackResolver({
      getServers: async () => ["https://parked.example"],
      fetch,
    });
    await expect(resolve(broken, [AUTHOR])).resolves.toBeNull();
  });

  it("survives a server-list lookup that throws", async () => {
    const fetch = fetchServing(`https://mine.example/${SHA}.png`);
    const { resolve } = createBlobFallbackResolver({
      getServers: async (pubkey) => {
        if (pubkey === AUTHOR) throw new Error("relay exploded");
        return ["https://mine.example"];
      },
      fetch,
    });
    await expect(resolve(broken, [AUTHOR, ME])).resolves.toBe(
      `https://mine.example/${SHA}.png`,
    );
  });
});
