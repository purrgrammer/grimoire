import { describe, it, expect } from "vitest";
import { firstValueFrom } from "rxjs";
import type { Filter } from "nostr-tools";
import {
  createResumeCursor,
  resumeFilters,
  RESUME_OVERLAP_SECONDS,
} from "./resume-cursor";

const NOW = 1_800_000_000;

describe("resumeFilters", () => {
  it("replays the filter untouched when nothing was delivered", () => {
    const filters: Filter[] = [{ kinds: [1], limit: 50 }];
    expect(resumeFilters(filters, undefined, NOW)).toBe(filters);
  });

  it("moves since to the newest event, minus the overlap, and keeps limit", () => {
    expect(resumeFilters([{ kinds: [1], limit: 50 }], NOW - 100, NOW)).toEqual([
      { kinds: [1], limit: 50, since: NOW - 100 - RESUME_OVERLAP_SECONDS },
    ]);
  });

  it("never moves since backwards", () => {
    const filters: Filter[] = [{ kinds: [1], since: NOW - 10 }];
    expect(resumeFilters(filters, NOW - 100, NOW)).toEqual(filters);
  });

  it("does not resume from an event stamped in the future", () => {
    // Relay content is untrusted: one event dated next year must not hide
    // everything published until then.
    expect(resumeFilters([{ kinds: [1] }], NOW + 31_536_000, NOW)).toEqual([
      { kinds: [1], since: NOW - RESUME_OVERLAP_SECONDS },
    ]);
  });

  it("leaves a closed window alone", () => {
    const filters: Filter[] = [{ kinds: [9], until: NOW - 500, limit: 50 }];
    expect(resumeFilters(filters, NOW - 600, NOW)).toEqual(filters);
  });

  it("leaves gift wraps alone: their created_at is randomized into the past", () => {
    const wraps: Filter[] = [{ kinds: [1059], "#p": ["a".repeat(64)] }];
    expect(resumeFilters(wraps, NOW, NOW)).toEqual(wraps);
    const ephemeral: Filter[] = [{ kinds: [21059] }];
    expect(resumeFilters(ephemeral, NOW, NOW)).toEqual(ephemeral);
  });

  it("leaves a filter without kinds alone, since it can match wraps", () => {
    const filters: Filter[] = [{ authors: ["a".repeat(64)] }];
    expect(resumeFilters(filters, NOW, NOW)).toEqual(filters);
  });

  it("decides per filter", () => {
    expect(
      resumeFilters([{ kinds: [1] }, { kinds: [1059] }], NOW - 100, NOW),
    ).toEqual([
      { kinds: [1], since: NOW - 100 - RESUME_OVERLAP_SECONDS },
      { kinds: [1059] },
    ]);
  });
});

describe("createResumeCursor", () => {
  const filters: Filter[] = [{ kinds: [1], limit: 50 }];
  const read = (cursor: ReturnType<typeof createResumeCursor>) =>
    firstValueFrom(cursor.filters);

  it("sends the original filters on the first REQ", async () => {
    expect(await read(createResumeCursor(filters, () => NOW * 1000))).toBe(
      filters,
    );
  });

  it("does not resume before the relay reached EOSE", async () => {
    // Stored events arrive in the relay's order; resuming from the newest of
    // a half-delivered page would drop the rest of it.
    const cursor = createResumeCursor(filters, () => NOW * 1000);
    cursor.seen({ created_at: NOW - 50 });
    expect(await read(cursor)).toBe(filters);
  });

  it("resumes from the newest event once EOSE was seen, on each re-issue", async () => {
    const cursor = createResumeCursor(filters, () => NOW * 1000);
    cursor.seen({ created_at: NOW - 500 });
    cursor.seen({ created_at: NOW - 900 });
    cursor.eose();
    expect(await read(cursor)).toEqual([
      { kinds: [1], limit: 50, since: NOW - 500 - RESUME_OVERLAP_SECONDS },
    ]);

    cursor.seen({ created_at: NOW - 20 });
    expect(await read(cursor)).toEqual([
      { kinds: [1], limit: 50, since: NOW - 20 - RESUME_OVERLAP_SECONDS },
    ]);
  });

  it("never completes, so applesauce keeps the REQ open", () => {
    let completed = false;
    const sub = createResumeCursor(filters).filters.subscribe({
      complete: () => (completed = true),
    });
    expect(completed).toBe(false);
    sub.unsubscribe();
  });
});
