// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const asked = vi.hoisted(() => [] as string[]);
vi.mock("@/services/loaders", async () => {
  const { EMPTY } = await import("rxjs");
  return {
    addressLoader: (pointer: { pubkey: string }) => {
      asked.push(pointer.pubkey);
      return EMPTY;
    },
  };
});

import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import db from "@/services/db";
import eventStore from "@/services/event-store";
import { rememberGroupAdmins } from "@/services/nip29-admins";
import { useGroupRelocation } from "./useGroupRelocation";
import type { Conversation } from "@/types/chat";
import type { NostrEvent } from "@/types/nostr";

const OLD = "wss://old.example.com";
const NEW = "wss://new.example.com/";
let counter = 0;

/** An admin whose group list names `group` on `relay`. */
function adminListing(group: string, relay: string): string {
  const key = generateSecretKey();
  eventStore.add(
    finalizeEvent(
      {
        kind: 10009,
        content: "",
        created_at: Math.floor(Date.now() / 1000),
        tags: [["group", group, relay]],
      },
      key,
    ) as NostrEvent,
  );
  return getPublicKey(key);
}

function conversation(
  group: string,
  admins: string[],
  protocol = "nip-29",
): Conversation {
  return {
    id: `${protocol}:${OLD}'${group}`,
    protocol,
    participants: admins.map((pubkey) => ({ pubkey, role: "admin" })),
    metadata: { groupId: group, relayUrl: OLD },
  } as Conversation;
}

beforeEach(async () => {
  asked.length = 0;
  await db.groupAdmins.clear();
});

describe("useGroupRelocation", () => {
  it("reports an admin who now lists the group elsewhere", async () => {
    const group = `reloc-${Date.now()}-${counter++}`;
    const admin = adminListing(group, NEW);
    const subject = conversation(group, [admin]);

    const { result } = renderHook(() => useGroupRelocation(subject));

    await waitFor(() =>
      expect(result.current).toEqual([{ relayUrl: NEW, by: [admin] }]),
    );
    expect(asked).toContain(admin);
  });

  it("falls back to the cached admins when the relay named none", async () => {
    // The relay is down: the conversation resolved with nobody in it.
    const group = `reloc-${Date.now()}-${counter++}`;
    const admin = adminListing(group, NEW);
    await rememberGroupAdmins(OLD, group, [admin]);
    const subject = conversation(group, []);

    const { result } = renderHook(() => useGroupRelocation(subject));

    await waitFor(() =>
      expect(result.current).toEqual([{ relayUrl: NEW, by: [admin] }]),
    );
  });

  it("is quiet while the admins still list the current relay", async () => {
    const group = `reloc-${Date.now()}-${counter++}`;
    const admin = adminListing(group, OLD);
    const subject = conversation(group, [admin]);

    const { result } = renderHook(() => useGroupRelocation(subject));

    await waitFor(() => expect(asked).toContain(admin));
    expect(result.current).toEqual([]);
  });

  it("asks nobody for a conversation that is not a relay group", async () => {
    const group = `reloc-${Date.now()}-${counter++}`;
    const admin = adminListing(group, NEW);
    const subject = conversation(group, [admin], "nip-53");

    const { result } = renderHook(() => useGroupRelocation(subject));

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result.current).toEqual([]);
    expect(asked).toEqual([]);
  });
});
