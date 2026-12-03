import type { NostrFilter } from "@/types/nostr";
import { resolveNip05Batch, resolveDomainDirectoryBatch } from "./nip05";

/** The identities a `req`/`count` parse leaves for async resolution. */
export interface UnresolvedFilterIdentities {
  filter: NostrFilter;
  nip05Authors?: string[];
  nip05PTags?: string[];
  nip05PTagsUppercase?: string[];
  domainAuthors?: string[];
  domainPTags?: string[];
  domainPTagsUppercase?: string[];
}

interface Resolvers {
  nip05: (identifiers: string[]) => Promise<Map<string, string>>;
  domains: (domains: string[]) => Promise<Map<string, string[]>>;
}

const defaultResolvers: Resolvers = {
  nip05: resolveNip05Batch,
  domains: resolveDomainDirectoryBatch,
};

/**
 * Resolve the NIP-05 identifiers and `@domain` directories of a parsed command
 * into its filter, in place.
 *
 * Throws if any of them does not resolve. An identifier that failed used to be
 * skipped, and if it was the only author the filter went out with no `authors`
 * at all: `req -k 1 -a typo.example` became a query for everyone's notes that
 * looked like it had worked. A constraint that cannot be built must stop the
 * query, never be dropped from it.
 */
export async function resolveFilterIdentities(
  parsed: UnresolvedFilterIdentities,
  resolvers: Resolvers = defaultResolvers,
): Promise<void> {
  const targets: Array<{
    key: "authors" | "#p" | "#P";
    nip05?: string[];
    domains?: string[];
  }> = [
    {
      key: "authors",
      nip05: parsed.nip05Authors,
      domains: parsed.domainAuthors,
    },
    { key: "#p", nip05: parsed.nip05PTags, domains: parsed.domainPTags },
    {
      key: "#P",
      nip05: parsed.nip05PTagsUppercase,
      domains: parsed.domainPTagsUppercase,
    },
  ];

  const allNip05 = targets.flatMap((t) => t.nip05 ?? []);
  const allDomains = targets.flatMap((t) => t.domains ?? []);
  if (allNip05.length === 0 && allDomains.length === 0) return;

  const [nip05, domains] = await Promise.all([
    allNip05.length > 0 ? resolvers.nip05(allNip05) : new Map<string, string>(),
    allDomains.length > 0
      ? resolvers.domains(allDomains)
      : new Map<string, string[]>(),
  ]);

  const failed = [
    ...allNip05.filter((id) => !nip05.get(id)),
    ...allDomains.filter((d) => !domains.get(d)?.length).map((d) => `@${d}`),
  ];
  if (failed.length > 0) {
    const unique = [...new Set(failed)];
    throw new Error(
      `Could not resolve ${unique.map((id) => `"${id}"`).join(", ")} via NIP-05. Nothing was queried: check the spelling, or use an npub or hex pubkey instead.`,
    );
  }

  for (const { key, nip05: ids, domains: doms } of targets) {
    const pubkeys = [
      ...(ids ?? []).map((id) => nip05.get(id)!),
      ...(doms ?? []).flatMap((d) => domains.get(d)!),
    ];
    if (pubkeys.length === 0) continue;
    parsed.filter[key] = [
      ...new Set([...(parsed.filter[key] ?? []), ...pubkeys]),
    ];
  }
}
