/**
 * Opening an invite link against a relay that holds more than one event at the
 * coordinate (CORD-05 §2).
 */

import { afterEach, describe, expect, it } from "vitest";
import { RelayPool } from "applesauce-relay";
import { nip44 } from "nostr-tools";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import type { NostrEvent } from "nostr-tools";

import {
  bytesToHex,
  communityIdOf,
  hex32,
  inviteBundleKey,
  random32,
} from "@/lib/concord/derive";
import { bundleNaddr, type InviteBundle } from "@/lib/concord/invite";
import {
  KIND_INVITE_BUNDLE,
  VSK_INVITE_LIVE,
  VSK_INVITE_REVOKED,
} from "@/lib/concord/kinds";
import { openInviteLink } from "@/services/concord-invites";
import { startMockRelay, type MockRelay } from "@/test/mock-relay";

let relay: MockRelay | undefined;
let pool: RelayPool | undefined;

afterEach(async () => {
  pool?.close();
  pool = undefined;
  await relay?.close();
  relay = undefined;
});

const ownerSk = generateSecretKey();
const OWNER = getPublicKey(ownerSk);
const SALT = random32();
const linkSk = generateSecretKey();
const linkSigner = getPublicKey(linkSk);
const token = random32().slice(0, 16);

function bundleOf(over: Partial<InviteBundle> = {}): InviteBundle {
  return {
    community_id: bytesToHex(communityIdOf(hex32(OWNER), SALT)),
    owner: OWNER,
    owner_salt: bytesToHex(SALT),
    community_root: bytesToHex(random32()),
    root_epoch: 0,
    channels: [],
    relays: ["wss://community.example"],
    name: "Test",
    ...over,
  };
}

/** A live bundle at the coordinate, as the link signer posts it. */
function liveBundle(
  createdAt: number,
  over: { d?: string; sk?: Uint8Array; name?: string } = {},
): NostrEvent {
  return finalizeEvent(
    {
      kind: KIND_INVITE_BUNDLE,
      content: nip44.encrypt(
        JSON.stringify(bundleOf({ name: over.name ?? "Test" })),
        inviteBundleKey(token),
      ),
      tags: [
        ["d", over.d ?? ""],
        ["vsk", VSK_INVITE_LIVE],
      ],
      created_at: createdAt,
    },
    over.sk ?? linkSk,
  ) as NostrEvent;
}

/** The revocation tombstone: signer-signed, empty content, vsk 9. */
function tombstone(createdAt: number, sk: Uint8Array = linkSk): NostrEvent {
  return finalizeEvent(
    {
      kind: KIND_INVITE_BUNDLE,
      content: "",
      tags: [
        ["d", ""],
        ["vsk", VSK_INVITE_REVOKED],
      ],
      created_at: createdAt,
    },
    sk,
  ) as NostrEvent;
}

/**
 * A link whose fragment names the mock relay verbatim (lead byte 255 carries a
 * full URL, so `ws://` survives) and the token (CORD-05 §3).
 */
function linkTo(relayUrl: string): string {
  const url = new TextEncoder().encode(relayUrl);
  const bytes = [4, 0x00, 1, 255, url.length, ...url, ...token];
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const fragment = btoa(bin)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `https://grimoire.example/invite/${bundleNaddr(linkSigner)}#${fragment}`;
}

async function serve(events: NostrEvent[]) {
  relay = await startMockRelay({ kind: "paged", events });
  pool = new RelayPool();
  return linkTo(relay.url);
}

describe("openInviteLink", () => {
  it("opens the newest live bundle at the coordinate", async () => {
    const url = await serve([
      liveBundle(1_000, { name: "Old" }),
      liveBundle(2_000),
    ]);
    const invite = await openInviteLink(url, undefined, { pool });
    expect(invite.bundle.name).toBe("Test");
    expect(invite.source).toBe("link");
    expect(invite.createdAt).toBe(2_000);
  });

  it("filters by kinds and authors only, and checks the empty `d` itself", async () => {
    const url = await serve([liveBundle(1_000)]);
    await openInviteLink(url, undefined, { pool });

    // Relays index an empty `d` inconsistently, so it is never asked of them
    // (CORD-05 §2) — the filter names the kind and the signer, nothing else.
    const [filter] = relay!.reqFilters();
    expect(filter).toBeDefined();
    expect(filter).not.toHaveProperty("#d");
    expect(filter.kinds).toEqual([KIND_INVITE_BUNDLE]);
    expect(filter.authors).toEqual([linkSigner]);
    // More than the newest, so an older tombstone is seen.
    expect(filter.limit).toBeGreaterThan(1);
  });

  it("does not take the signer's event under another `d` as the bundle", async () => {
    // The mock serves without a tag index, as a relay with an odd empty-`d`
    // index might: the only thing keeping this out is the client's own check.
    const url = await serve([liveBundle(1_000, { d: "other" })]);
    await expect(
      openInviteLink(url, undefined, { pool }),
    ).rejects.toMatchObject({ code: "bad-bundle" });
  });

  it("treats an older tombstone beside a newer live bundle as terminal", async () => {
    // Revocation is terminal at ANY created_at (CORD-05 §2): a relay that kept
    // the grave and later accepted a fresher bundle still answers "revoked".
    const url = await serve([tombstone(1_000), liveBundle(2_000)]);
    await expect(
      openInviteLink(url, undefined, { pool }),
    ).rejects.toMatchObject({ code: "revoked" });
  });

  it("treats a newer tombstone as revoked", async () => {
    const url = await serve([liveBundle(1_000), tombstone(2_000)]);
    await expect(
      openInviteLink(url, undefined, { pool }),
    ).rejects.toMatchObject({ code: "revoked" });
  });

  it("reports an empty coordinate as no bundle", async () => {
    const url = await serve([]);
    await expect(
      openInviteLink(url, undefined, { pool }),
    ).rejects.toMatchObject({ code: "bad-bundle" });
  });
});
