/**
 * `UserName` and Concord Nicknames (CORD-04 §10): opt-in, scoped, and unable
 * to hide who someone is.
 *
 * The guard that matters most is the first case: with no provider above it,
 * `UserName` renders exactly as before, so no window outside a Concord
 * community's own view can ever show a nickname.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EventStoreProvider } from "applesauce-react/providers";

import { UserName } from "./UserName";
import { NicknameProvider } from "./NicknameProvider";
import eventStore from "@/services/event-store";

vi.mock("@/core/state", () => ({
  useGrimoire: () => ({ locale: { locale: "en-US" }, state: {} }),
  useAddWindow: () => vi.fn(),
}));

const ALICE = "a1".repeat(32);
const BOB = "b2".repeat(32);

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <EventStoreProvider eventStore={eventStore}>{node}</EventStoreProvider>,
  );
}

describe("UserName with Concord Nicknames", () => {
  it("renders exactly as before when no community provides nicknames", () => {
    const bare = render(<UserName pubkey={ALICE} />);
    const empty = render(
      <NicknameProvider nicknames={undefined}>
        <UserName pubkey={ALICE} />
      </NicknameProvider>,
    );
    expect(empty).toBe(bare);
    expect(bare).not.toContain("Nickname in this community");
  });

  it("shows the nickname inside the community, profile name and key on hover", () => {
    const html = render(
      <NicknameProvider nicknames={{ [ALICE]: "Lamplighter" }}>
        <UserName pubkey={ALICE} />
        <UserName pubkey={BOB} />
      </NicknameProvider>,
    );
    expect(html).toContain("Lamplighter");
    // The key tag rides beside the name as its own element.
    expect(html).toContain(`aria-label="key ${ALICE.slice(0, 8)}"`);
    expect(html).toContain(`title="Nickname in this community · profile: `);
    expect(html).toContain(`(${ALICE.slice(0, 8)}…)`);
    // Bob has no nickname: his name renders as it would anywhere else.
    expect(html.match(/Nickname in this community/g)).toHaveLength(1);
  });

  it("renders a nickname as text, never markup", () => {
    const html = render(
      <NicknameProvider nicknames={{ [ALICE]: "<b>Admin</b>" }}>
        <UserName pubkey={ALICE} />
      </NicknameProvider>,
    );
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;Admin&lt;/b&gt;");
  });
});
