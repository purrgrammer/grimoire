import { describe, it, expect } from "vitest";
import { nip19 } from "nostr-tools";
import { parseNostrMentionHref } from "./nostr-mention-href";

const PUBKEY = "a".repeat(64);
const ID = "b".repeat(64);

describe("parseNostrMentionHref", () => {
  it("passes through hrefs that are not NIP-19 identifiers", () => {
    expect(parseNostrMentionHref("https://example.com")).toEqual({
      type: "link",
    });
    expect(parseNostrMentionHref("nostr:nsec1xyz")).toEqual({ type: "link" });
  });

  it("decodes npub and nprofile to a profile", () => {
    expect(parseNostrMentionHref(`nostr:${nip19.npubEncode(PUBKEY)}`)).toEqual({
      type: "profile",
      pubkey: PUBKEY,
    });
    expect(
      parseNostrMentionHref(
        `nostr:${nip19.nprofileEncode({ pubkey: PUBKEY, relays: ["wss://r.example"] })}`,
      ),
    ).toEqual({ type: "profile", pubkey: PUBKEY });
  });

  it("decodes note to an id-only event pointer", () => {
    expect(parseNostrMentionHref(`nostr:${nip19.noteEncode(ID)}`)).toEqual({
      type: "event",
      pointer: { id: ID },
    });
  });

  it("decodes nevent to its full event pointer", () => {
    const pointer = { id: ID, kind: 1, author: PUBKEY, relays: [] };
    const result = parseNostrMentionHref(
      `nostr:${nip19.neventEncode(pointer)}`,
    );
    expect(result.type).toBe("event");
    if (result.type === "event") {
      expect(result.pointer.id).toBe(ID);
      expect(result.pointer.kind).toBe(1);
      expect(result.pointer.author).toBe(PUBKEY);
    }
  });

  it("decodes naddr to an address pointer", () => {
    const pointer = { kind: 30023, pubkey: PUBKEY, identifier: "my-article" };
    const result = parseNostrMentionHref(`nostr:${nip19.naddrEncode(pointer)}`);
    expect(result.type).toBe("address");
    if (result.type === "address") {
      expect(result.pointer).toMatchObject(pointer);
    }
  });

  it("reports an identifier that fails to decode as invalid", () => {
    const result = parseNostrMentionHref("nostr:npub1notvalid");
    expect(result.type).toBe("invalid");
  });

  it("trims whitespace around the identifier", () => {
    expect(
      parseNostrMentionHref(`nostr:${nip19.npubEncode(PUBKEY)}  `),
    ).toEqual({ type: "profile", pubkey: PUBKEY });
  });
});
