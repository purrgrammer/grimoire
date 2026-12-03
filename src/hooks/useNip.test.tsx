// @vitest-environment jsdom
/**
 * The fetch effect used to depend on its own `isFetching` flag: setting it
 * re-ran the effect, whose cleanup marked the in-flight fetch unmounted, so
 * the fetch's outcome was dropped. A failed fetch therefore never surfaced its
 * error and the NIP viewer spun forever.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import db from "@/services/db";
import { useNip } from "./useNip";

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.nips.clear();
});

describe("useNip", () => {
  it("surfaces a failed fetch instead of loading forever", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404, statusText: "Nope" })),
    );
    const { result } = renderHook(() => useNip("01"));

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error?.message).toContain("NIP-01");
    expect(result.current.loading).toBe(false);
    expect(result.current.content).toBeNull();
  });

  it("caches a fetched NIP and serves it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("# NIP-02", { status: 200 })),
    );
    const { result } = renderHook(() => useNip("02"));

    await waitFor(() => expect(result.current.content).toBe("# NIP-02"));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("does not fetch a NIP that is already cached", async () => {
    await db.nips.put({ id: "03", content: "cached", fetchedAt: 1 });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useNip("03"));

    await waitFor(() => expect(result.current.content).toBe("cached"));
    expect(fetch).not.toHaveBeenCalled();
  });
});
