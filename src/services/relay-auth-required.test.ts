/**
 * applesauce v7 removed the per-relay `authRequiredForRead$` /
 * `authRequiredForPublish$` flags; relay-auth-required.ts rebuilds them, and
 * BlockingRelayPool keeps v6's live-subscription policy. Both are only
 * observable against a relay that actually refuses, hence the mock.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { firstValueFrom } from "rxjs";
import { filter, timeout } from "rxjs/operators";
import { BlockingRelayPool } from "./blocking-relay-pool";
import { authRequiredForRead$ } from "./relay-auth-required";
import type { AuthRequiredRelay } from "./relay-auth-required";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";

const relays: MockRelay[] = [];
const pools: BlockingRelayPool[] = [];

function pool() {
  const p = new BlockingRelayPool();
  pools.push(p);
  return p;
}

async function relay(...args: Parameters<typeof startMockRelay>) {
  const r = await startMockRelay(...args);
  relays.push(r);
  return r;
}

afterEach(async () => {
  for (const p of pools.splice(0)) p.close();
  await Promise.all(relays.splice(0).map((r) => r.close()));
});

describe("auth-required flags", () => {
  it("raises the read flag when a REQ is refused, and clears it on disconnect", async () => {
    const r = await relay({ kind: "auth-required" });
    const p = pool();
    const sub = p
      .subscription([r.url], [{ kinds: [1] }], { eventStore: null })
      .subscribe();
    try {
      const rel = p.relays.get(`${r.url}/`)!;
      await firstValueFrom(
        authRequiredForRead$(rel).pipe(filter(Boolean), timeout(2000)),
      );

      // Attached under v6's name, which is where relay-auth-manager looks.
      const legacy = (rel as typeof rel & AuthRequiredRelay)
        .authRequiredForRead$;
      expect(legacy).toBeDefined();
      expect(await firstValueFrom(legacy!)).toBe(true);

      r.drop();
      await firstValueFrom(
        authRequiredForRead$(rel).pipe(
          filter((v) => !v),
          timeout(2000),
        ),
      );
    } finally {
      sub.unsubscribe();
    }
  });
});

describe("BlockingRelayPool subscription policy", () => {
  it("stays open (no error) when every relay in a subscription fails", async () => {
    const r = await relay({ kind: "normal" });
    r.setRefusing(true);
    await r.close();
    const p = pool();
    const error = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sub = p
      .subscription([r.url], [{ kinds: [1] }], {
        eventStore: null,
        reconnect: false,
      })
      .subscribe({ error });
    try {
      await vi.waitFor(() => expect(warn).toHaveBeenCalled(), {
        timeout: 3000,
      });
      expect(error).not.toHaveBeenCalled();
      expect(sub.closed).toBe(false);
    } finally {
      sub.unsubscribe();
      warn.mockRestore();
    }
  });
});
