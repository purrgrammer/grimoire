import { describe, expect, it } from "vitest";
import db from "./db";
import { blossomServerCache } from "./blossom-server-cache";

/**
 * Entries written before getServersFromEvent dropped non-http(s) servers can
 * still hold them for a day; a read must re-derive from the stored event.
 */
describe("blossomServerCache", () => {
  it("drops non-http(s) servers from an entry cached by an older build", async () => {
    const pubkey = "ab".repeat(32);
    const tags = [
      ["server", "javascript:void(0)"],
      ["server", "https://cdn.example"],
    ];
    await db.blossomServers.put({
      pubkey,
      event: {
        id: "cd".repeat(32),
        pubkey,
        created_at: 1_700_000_000,
        kind: 10063,
        tags,
        content: "",
        sig: "ef".repeat(64),
      },
      servers: ["javascript:void(0)", "https://cdn.example/"],
      updatedAt: Date.now(),
    });

    expect(await blossomServerCache.getServers(pubkey)).toEqual([
      "https://cdn.example/",
    ]);
  });
});
