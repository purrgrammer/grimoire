/**
 * The single seam onto Kehto.
 *
 * Every `@kehto/*` and `@napplet/*` **value** the app uses is named here, and
 * `no-restricted-imports` in `eslint.config.js` blocks those packages everywhere
 * else. Type-only imports are exempt: they are erased at build time and a
 * breaking type change fails `tsc` loudly rather than at runtime.
 *
 * The point is blast radius. Every package is pre-1.0 (`@kehto/shell` 0.36,
 * `@kehto/runtime` 0.31, `@napplet/core` 0.45) and NIP-5D is a draft, so minor
 * bumps will break — the 0.24 → 0.36 shell move rewrote frame identity, removed
 * the runtime firewall and added a host-page CSP requirement in one go. Before this file the claim "all Kehto imports live in one
 * place" was a comment in `napplet-host.ts`, and it was false for five files —
 * including one written in the same change as the comment. A re-export module
 * plus a lint rule is the version of that claim the compiler can hold up.
 *
 * This is a re-export only: no logic, no state, nothing that imports back into
 * `src/services/`. That keeps it free of the import cycles that a seam living
 * inside `napplet-host.ts` would create, since the service modules Kehto needs
 * are themselves imported by the host.
 */

export {
  createShellBridge,
  originRegistry,
  resolveShellEnvironment,
  injectNappletNamespacePrelude,
  denyNappletReferrer,
  hasNappletFramePolicy,
  renderNappletFramePolicyMeta,
  renderNappletReferrerPolicyMeta,
  NAPPLET_FRAME_POLICY,
  NAPPLET_HELLO,
} from "@kehto/shell";

export type {
  ShellAdapter,
  ShellBridge,
  ShellEnvironment,
  OriginIdentity,
  RelayPoolLike,
  NappletRevocation,
  NappletRevocationReason,
  NappletMessage,
} from "@kehto/shell";

import type { ShellBridge } from "@kehto/shell";

/**
 * The runtime's ACL container, as the bridge exposes it. `@kehto/runtime` is a
 * transitive dependency, so its types are reached through the bridge rather than
 * imported: a clean install has no guarantee of hoisting it to the top level.
 */
export type AclStateContainer = ShellBridge["runtime"]["aclState"];

/*
 * The legacy behavioural firewall. `@kehto/runtime` 0.30 stopped constructing
 * one; a host that still wants rate limits builds the container itself and
 * hands it over as `ShellAdapter.legacyFirewall`. Kehto's successor is the
 * `permissions` approval coordinator, which is a redesign of the consent
 * surface and not a drop-in — see docs/napplets.md.
 */
export { createFirewallState } from "@kehto/rate-limit/legacy";
export type { FirewallStateContainer } from "@kehto/rate-limit/legacy";

export {
  createThemeService,
  createConfigService,
  createIdentityService,
  createNotifyService,
  createKeysService,
  createOutboxService,
  createRelayPoolOutboxRouter,
  createUploadService,
  createIntentService,
  createResourceService,
  createCommonService,
  createListsService,
  createLinkService,
  createCatalogIntentResolver,
  manifestToIntentCatalogEntry,
  ResourceServiceError,
} from "@kehto/services";

export type {
  IntentCandidate,
  IntentCatalogEntry,
  IntentTargetController,
  IntentDispatchParams,
  ResourceFetchInit,
} from "@kehto/services";

export {
  resolveNapplet,
  parseNappletManifest,
  fetchBlob,
  openNappletArtifactCache,
  NappletResolutionError,
  NAPPLET_KINDS,
  getNappletCatalogId,
} from "@kehto/nip/5d";

export type { NappletArtifactCache } from "@kehto/nip/5d";

export { verifyManifestSignature, verifyBlobHash } from "@kehto/nip/5d";

/*
 * NIP-5A. An nsite manifest carries the same `path`/`x`/`server` tags a napplet
 * manifest does — a napplet IS an nsite with capability tags — so running one
 * reuses the same verification, and only the serving differs.
 */
export {
  verifyAggregate,
  pathEntriesFromTags,
  aggregateTagValue,
  computeAggregateHash,
} from "@kehto/nip/5a";

export type { PathEntry } from "@kehto/nip/5a";

export type { Theme as NapTheme } from "@napplet/nap/theme/types";
