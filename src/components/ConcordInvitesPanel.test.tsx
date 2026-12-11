/**
 * CORD-05 §6: "Nothing — no relay connection, no icon fetch, no Join —
 * happens before the user decides." A pending invite's row renders from the
 * bundle alone; the community's encrypted icon is fetched only once it is a
 * membership (the sidebar's own icon), never from an invite row.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EventStoreProvider } from "applesauce-react/providers";

import eventStore from "@/services/event-store";
import type { PendingInvite } from "@/services/concord-invites";

const imageHook = vi.hoisted(() => vi.fn((_pointer: unknown) => undefined));
vi.mock("@/hooks/useConcordImage", () => ({ useConcordImage: imageHook }));
vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" }, state: {} }),
  useAddWindow: () => vi.fn(),
}));

import { ConcordInvitesPanel } from "./ConcordInvitesPanel";

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <EventStoreProvider eventStore={eventStore}>{node}</EventStoreProvider>,
  );
}

const invite = (source: "direct" | "link"): PendingInvite => ({
  id: `${source}-1`,
  source,
  ...(source === "direct" ? { sender: "a1".repeat(32) } : {}),
  createdAt: 1_700_000_000,
  expired: false,
  alreadyJoined: false,
  standing: "new",
  bundle: {
    community_id: "c0".repeat(32),
    owner: "a1".repeat(32),
    owner_salt: "5a".repeat(32),
    community_root: "77".repeat(32),
    root_epoch: 0,
    name: "Lantern Club",
    icon: {
      url: "https://images.invalid/icon.bin",
      hash: "ab".repeat(32),
      key: "cd".repeat(32),
      nonce: "ef".repeat(12),
    },
  } as PendingInvite["bundle"],
});

describe("invite rows (CORD-05 §6)", () => {
  it("never asks for the community icon before the user decides", () => {
    const html = render(
      <ConcordInvitesPanel
        invites={[invite("direct"), invite("link")]}
        loading={false}
        onJoin={() => {}}
        onOpenLink={async () => {}}
      />,
    );
    expect(html).toContain("Lantern Club");
    expect(html).not.toContain("<img");
    expect(imageHook.mock.calls.filter(([p]) => p !== undefined)).toEqual([]);
  });
});

describe("an invite whose keys were refused (CORD-03 §5)", () => {
  it("stops offering Take keys once accepting it kept none of its keys", () => {
    const refused = {
      ...invite("direct"),
      standing: "catch-up" as const,
      alreadyJoined: true,
      keysRefused: true,
    };
    const html = render(
      <ConcordInvitesPanel
        invites={[refused]}
        loading={false}
        joinError="One private channel key in this invite was not kept: the community's records do not show the sender may hand it to you."
        onJoin={() => {}}
        onOpenLink={async () => {}}
      />,
    );
    // The rejection notice stays.
    expect(html).toContain("was not kept");
    expect(html).not.toContain(">Take keys<");
    expect(html).toContain("keys refused");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*keys refused/);
  });

  it("still offers Take keys for a catch-up nobody has refused", () => {
    const html = render(
      <ConcordInvitesPanel
        invites={[
          { ...invite("direct"), standing: "catch-up", alreadyJoined: true },
        ]}
        loading={false}
        onJoin={() => {}}
        onOpenLink={async () => {}}
      />,
    );
    expect(html).toContain("Take keys");
  });
});
