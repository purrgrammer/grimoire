import { describe, it, expect, vi } from "vitest";
import { resolveFilterIdentities } from "./resolve-filter-identities";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

function resolvers(
  nip05: Record<string, string> = {},
  domains: Record<string, string[]> = {},
) {
  return {
    nip05: vi.fn(async (ids: string[]) => {
      const out = new Map<string, string>();
      for (const id of ids) if (nip05[id]) out.set(id, nip05[id]);
      return out;
    }),
    domains: vi.fn(async (names: string[]) => {
      const out = new Map<string, string[]>();
      for (const d of names) if (domains[d]?.length) out.set(d, domains[d]);
      return out;
    }),
  };
}

describe("resolveFilterIdentities", () => {
  it("adds resolved NIP-05 authors and tags to the filter", async () => {
    const parsed = {
      filter: { kinds: [1], authors: [C] },
      nip05Authors: ["alice@example.com"],
      nip05PTags: ["bob.example"],
      nip05PTagsUppercase: ["alice@example.com"],
    };
    await resolveFilterIdentities(
      parsed,
      resolvers({ "alice@example.com": A, "bob.example": B }),
    );
    expect(parsed.filter).toEqual({
      kinds: [1],
      authors: [C, A],
      "#p": [B],
      "#P": [A],
    });
  });

  it("adds every pubkey of a resolved @domain directory", async () => {
    const parsed = { filter: {}, domainAuthors: ["example.com"] };
    await resolveFilterIdentities(
      parsed,
      resolvers({}, { "example.com": [A, B] }),
    );
    expect(parsed.filter).toEqual({ authors: [A, B] });
  });

  // The bug: the unresolved identifier was skipped, the filter went out with
  // no `authors`, and `req -k 1 -a typo.example` returned everyone's notes.
  it("throws when the only author does not resolve, leaving the filter untouched", async () => {
    const parsed = { filter: { kinds: [1] }, nip05Authors: ["typo.example"] };
    await expect(resolveFilterIdentities(parsed, resolvers())).rejects.toThrow(
      /Could not resolve "typo.example" via NIP-05/,
    );
    expect(parsed.filter).toEqual({ kinds: [1] });
  });

  it("throws when one of several identifiers fails — a partial author list is still a different query", async () => {
    const parsed = {
      filter: {},
      nip05Authors: ["alice@example.com", "typo.example"],
    };
    await expect(
      resolveFilterIdentities(parsed, resolvers({ "alice@example.com": A })),
    ).rejects.toThrow(/"typo.example"/);
    expect(parsed.filter).toEqual({});
  });

  it("throws for unresolved #p / #P identifiers and empty @domain directories, naming each once", async () => {
    const parsed = {
      filter: {},
      nip05PTags: ["gone.example"],
      nip05PTagsUppercase: ["gone.example"],
      domainAuthors: ["empty.example"],
    };
    await expect(resolveFilterIdentities(parsed, resolvers())).rejects.toThrow(
      'Could not resolve "gone.example", "@empty.example" via NIP-05. Nothing was queried',
    );
  });

  it("does not touch the network when there is nothing to resolve", async () => {
    const r = resolvers();
    const parsed = { filter: { kinds: [1] } };
    await resolveFilterIdentities(parsed, r);
    expect(r.nip05).not.toHaveBeenCalled();
    expect(r.domains).not.toHaveBeenCalled();
    expect(parsed.filter).toEqual({ kinds: [1] });
  });
});
