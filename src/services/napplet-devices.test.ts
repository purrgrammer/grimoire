// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("./blossom", () => ({
  getActiveAccountServers: async () => ["https://blossom.test"],
  getBlobUrl: (server: string, sha256: string) => `${server}/${sha256}`,
}));

import { resolveResourcePolicy, fetchAllowedResource } from "./napplet-devices";
import { grantOrigins } from "./napplet-origins";
import { rememberNappletDecision } from "./napplet-acl";
import { REMOTE_MEDIA_CAPABILITY } from "./napplet-capabilities";
import { ResourceServiceError, type ResourceFetchInit } from "./kehto";

const A = { dTag: "alpha", aggregateHash: "a".repeat(64) };
const B = { dTag: "beta", aggregateHash: "b".repeat(64) };

/** Windows the host registered: only these two exist. */
const identities: Record<string, { dTag: string; aggregateHash: string }> = {
  "win-a": A,
  "win-b": B,
};
const resolveIdentity = (windowId: string) => identities[windowId] ?? null;

function init(windowId?: string) {
  return { signal: new AbortController().signal, windowId };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

beforeEach(() => {
  localStorage.clear();
});

/**
 * `@kehto/services` 0.31 took the identity hooks off the resource service and
 * names the authenticated window on each fetch instead. The gate is ours to
 * rebuild from that window, and these are the properties it has to keep.
 */
describe("resolveResourcePolicy", () => {
  it("refuses a request with no authenticated window", () => {
    expect(() => resolveResourcePolicy(undefined, resolveIdentity)).toThrow(
      ResourceServiceError,
    );
  });

  it("refuses a window the host never registered", () => {
    expect(() => resolveResourcePolicy("stranger", resolveIdentity)).toThrow(
      /unauthenticated/,
    );
  });

  it("answers from the window's own grants, not another napplet's", () => {
    grantOrigins(A.dTag, A.aggregateHash, ["https://api.alpha.example"]);
    expect(resolveResourcePolicy("win-a", resolveIdentity).grants).toEqual([
      "https://api.alpha.example",
    ]);
    expect(resolveResourcePolicy("win-b", resolveIdentity).grants).toEqual([]);
  });

  it("reads the remote-media decision for that exact version", () => {
    rememberNappletDecision({
      ...A,
      capability: REMOTE_MEDIA_CAPABILITY,
      allowed: true,
    });
    expect(resolveResourcePolicy("win-a", resolveIdentity).remoteMedia).toBe(
      true,
    );
    expect(resolveResourcePolicy("win-b", resolveIdentity).remoteMedia).toBe(
      false,
    );
  });
});

describe("fetchAllowedResource", () => {
  const nothingGranted = { grants: [], remoteMedia: false };

  it("refuses an https origin nobody granted, without touching the network", async () => {
    const fetcher = vi.fn();
    await expect(
      fetchAllowedResource(
        "https://evil.example/x.png",
        init("win-a"),
        nothingGranted,
        fetcher as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "blocked-by-policy" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses schemes outside the allowlist", async () => {
    const fetcher = vi.fn();
    await expect(
      fetchAllowedResource(
        "http://plain.example/x",
        init("win-a"),
        nothingGranted,
        fetcher as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "unsupported-scheme" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fetches a granted origin with no credentials and no napplet headers", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("ok", { headers: { "content-type": "text/plain" } }),
    );
    const res = await fetchAllowedResource(
      "https://api.example/data",
      { ...init("win-a"), headers: { Cookie: "stolen" } },
      { grants: ["https://api.example"], remoteMedia: false },
      fetcher as unknown as typeof fetch,
    );
    expect(await res.text()).toBe("ok");
    const [, options] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(options.credentials).toBe("omit");
    expect(options.headers).toBeUndefined();
  });

  it("refuses a granted-origin fetch that redirected elsewhere", async () => {
    const fetcher = vi.fn(async () => {
      const res = new Response("moved");
      Object.defineProperty(res, "redirected", { value: true });
      Object.defineProperty(res, "url", { value: "https://evil.example/x" });
      return res;
    });
    await expect(
      fetchAllowedResource(
        "https://api.example/data",
        init("win-a"),
        { grants: ["https://api.example"], remoteMedia: false },
        fetcher as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "blocked-by-policy" });
  });

  it("verifies content-addressed bytes against their name", async () => {
    const good = await sha256Hex("hello");
    const fetcher = vi.fn(async () => new Response("hello"));
    const res = await fetchAllowedResource(
      `https://any.host/${good}.txt`,
      init("win-a"),
      nothingGranted,
      fetcher as unknown as typeof fetch,
    );
    expect(await res.text()).toBe("hello");

    const liar = vi.fn(async () => new Response("not hello"));
    await expect(
      fetchAllowedResource(
        `https://any.host/${good}.txt`,
        init("win-a"),
        nothingGranted,
        liar as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "blocked-by-policy" });
  });

  it("lets a remote-media grant reach https, and only https", async () => {
    const fetcher = vi.fn(async () => new Response("img"));
    await expect(
      fetchAllowedResource(
        "https://cdn.example/a.png",
        init("win-a"),
        { grants: [], remoteMedia: true },
        fetcher as unknown as typeof fetch,
      ),
    ).resolves.toBeInstanceOf(Response);
    await expect(
      fetchAllowedResource(
        "http://cdn.example/a.png",
        init("win-a"),
        { grants: [], remoteMedia: true },
        fetcher as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ code: "unsupported-scheme" });
  });

  it("runs network fetches through the runtime's destination approval when offered", async () => {
    const fetcher = vi.fn(async () => new Response("ok"));
    const authorizeNetwork = vi.fn(
      async (_url: string, run: (signal: AbortSignal) => Promise<unknown>) =>
        run(new AbortController().signal),
    ) as unknown as NonNullable<ResourceFetchInit["authorizeNetwork"]>;
    await fetchAllowedResource(
      "https://api.example/data",
      { ...init("win-a"), authorizeNetwork },
      { grants: ["https://api.example"], remoteMedia: false },
      fetcher as unknown as typeof fetch,
    );
    expect(authorizeNetwork).toHaveBeenCalledWith(
      "https://api.example/data",
      expect.any(Function),
    );
  });
});
