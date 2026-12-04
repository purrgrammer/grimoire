import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WalletConnect } from "applesauce-wallet-connect";
import { isResumablePool } from "./resumable-pool";
import concordPool from "./concord-relay-pool";
import dmPublishPool from "./dm-publish-pool";
// Imported for its side effect: `WalletConnect.pool` is assigned at load.
import "./nwc";

/**
 * Every pool in the tree gets resume-after-sleep, not just the singleton.
 *
 * Separate from the behavioural tests on purpose: importing these modules
 * builds the application's actual pools, which outlive the test.
 */
describe("every pool is resumable", () => {
  it("Concord plane pool", () => {
    expect(isResumablePool(concordPool)).toBe(true);
  });

  it("NIP-17 gift-wrap publish pool", () => {
    expect(isResumablePool(dmPublishPool)).toBe(true);
  });

  it("NWC pool", () => {
    expect(isResumablePool(WalletConnect.pool)).toBe(true);
  });

  it("a scroll run's private pool", () => {
    // Asserted at the source: importing `scroll-runtime` pulls in the WASM
    // host, the loaders and the event-store singleton, and the pool is a
    // local of `runScroll`, which needs a compiled scroll to reach.
    const source = readFileSync(
      fileURLToPath(new URL("../lib/scroll-runtime.ts", import.meta.url)),
      "utf8",
    );
    expect(source).toMatch(/const privatePool = createResumablePool\(\)/);
    expect(source).not.toMatch(/new BlockingRelayPool\(/);
  });
});
