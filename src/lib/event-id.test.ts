import { describe, expect, it } from "vitest";
import { nip19 } from "nostr-tools";
import type { NostrEvent } from "@/types/nostr";
import { encodeEventId } from "./event-id";

const event = (overrides: Partial<NostrEvent>): NostrEvent => ({
  id: "a".repeat(64),
  pubkey: "b".repeat(64),
  created_at: 1,
  kind: 1,
  tags: [],
  content: "",
  sig: "c".repeat(128),
  ...overrides,
});

describe("encodeEventId", () => {
  it("encodes a regular event as an nevent with its kind and author", () => {
    const decoded = nip19.decode(encodeEventId(event({ kind: 1 })));
    expect(decoded.type).toBe("nevent");
    expect(decoded.data).toMatchObject({
      id: "a".repeat(64),
      author: "b".repeat(64),
      kind: 1,
    });
  });

  it("encodes an addressable event as an naddr with its d tag", () => {
    const decoded = nip19.decode(
      encodeEventId(event({ kind: 30023, tags: [["d", "my-article"]] })),
    );
    expect(decoded.type).toBe("naddr");
    expect(decoded.data).toMatchObject({
      kind: 30023,
      pubkey: "b".repeat(64),
      identifier: "my-article",
    });
  });

  it("uses an empty identifier when an addressable event has no d tag", () => {
    const decoded = nip19.decode(encodeEventId(event({ kind: 30023 })));
    expect(decoded.data).toMatchObject({ identifier: "" });
  });
});
