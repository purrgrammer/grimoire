/**
 * NAP-RESOURCE.
 *
 * Kehto documents this one most heavily: its own policy requires
 * post-DNS private-IP blocking per redirect hop (including
 * 169.254.169.254), byte-sniffed MIME, SVG rasterisation in a worker, redirect
 * and size caps, and a scheme allowlist. A browser cannot resolve DNS or see
 * the peer address, so the private-IP rule is *unimplementable here*. What we can
 * offer is graded by how much trust each path needs — see `resourceAllowance` in
 * `napplet-origins.ts`, which is the whole policy in one function:
 *
 *  - `data:` and `blossom:sha256:` and any https URL whose path *is* a sha256:
 *    the digest decides, the serving host is never trusted, nothing is granted.
 *  - an explicitly granted origin.
 *  - any https origin, once the napplet holds `media:remote` — because the CSP
 *    already lets that frame load remote images directly, so refusing the
 *    shell-mediated path for the same image broke napplets rather than
 *    protecting anyone.
 *
 * `serial`, `ble` and `webrtc` are deliberately not registered. Their browser
 * APIs require transient user activation, which a `postMessage` handler does
 * not have, so every call would reject no matter what we wrote. Leaving the
 * domains unadvertised is the spec's own signal for "unavailable" and lets a
 * napplet degrade; advertising them would be the lie. WebRTC additionally
 * bypasses `connect-src` entirely and carries no capability the ACL can check.
 */

import { createResourceService, ResourceServiceError } from "./kehto";
import type { ResourceFetchInit } from "./kehto";
import { getActiveAccountServers, getBlobUrl } from "./blossom";
import {
  getGrantedOrigins,
  isOriginGranted,
  canonicalOrigin,
  contentAddressedSha256,
  resourceAllowance,
} from "./napplet-origins";
import { isRemoteMediaGranted } from "./napplet-acl";

/** Matches the artifact cache ceiling; a napplet cannot pull more in one go. */
const MAX_RESOURCE_BYTES = 10 * 1024 * 1024;

const ALLOWED_SCHEMES = ["data:", "blossom:"];

/** What the requesting napplet version may reach, resolved per request. */
export interface ResourcePolicy {
  grants: readonly string[];
  remoteMedia: boolean;
}

/**
 * Where a byte request came from, and whether it may be answered at all.
 *
 * `@kehto/services` 0.31 removed `resolveIdentity`, `isOriginGranted` and
 * `getConnectGrants` from the resource service — the runtime now owns the policy
 * decisions through its approval coordinator — and instead names the
 * authenticated source window on every `fetch` as `init.windowId`. This host does
 * not run that coordinator (see docs/napplets.md), so the gate is rebuilt here
 * from the window: the host maps it to the verified identity it registered for
 * that frame, and the identity to its grants. Nothing in the request can name
 * the identity — a napplet cannot claim another's grants — and a request with
 * no authenticated window is refused outright rather than answered with a
 * default policy.
 */
export function resolveResourcePolicy(
  windowId: string | undefined,
  resolveIdentity: (
    windowId: string,
  ) => { dTag: string; aggregateHash: string } | null,
): ResourcePolicy {
  const identity = windowId ? resolveIdentity(windowId) : null;
  if (!identity) {
    throw new ResourceServiceError(
      "blocked-by-policy",
      "resource request from an unauthenticated window",
    );
  }
  return {
    grants: getGrantedOrigins(identity.dTag, identity.aggregateHash),
    remoteMedia: isRemoteMediaGranted(identity.dTag, identity.aggregateHash),
  };
}

type NetworkFetch = (signal: AbortSignal) => Promise<Response>;

/**
 * Run a network fetch under the runtime's destination approval when it offers
 * one. `authorizeNetwork` is how a permission-enabled runtime approves each
 * actual destination before the resolver contacts it; without `permissions` it
 * is a pass-through, and our own gate above is what decides. Honouring it costs
 * nothing today and means adopting the coordinator later adds a check rather
 * than moving one.
 */
function throughNetworkApproval(
  init: ResourceFetchInit,
  url: string,
  run: NetworkFetch,
): Promise<Response> {
  return init.authorizeNetwork
    ? init.authorizeNetwork(url, run)
    : run(init.signal);
}

export async function fetchAllowedResource(
  url: string,
  init: ResourceFetchInit,
  policy: ResourcePolicy,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const { grants, remoteMedia } = policy;

  if (url.startsWith("data:")) {
    return fetcher(url, { signal: init.signal });
  }

  // blossom:sha256:<hex> — content-addressed, so the response is verifiable
  // and no napplet-chosen host is ever contacted.
  const blossom = /^blossom:sha256:([0-9a-f]{64})$/i.exec(url);
  if (blossom) {
    const sha256 = blossom[1].toLowerCase();
    const servers = await getActiveAccountServers();
    for (const server of servers) {
      try {
        const blobUrl = getBlobUrl(server, sha256);
        const res = await throughNetworkApproval(init, blobUrl, (signal) =>
          fetcher(blobUrl, { signal, cache: "no-store" }),
        );
        if (!res.ok) continue;
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength > MAX_RESOURCE_BYTES) break;
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        const hex = [...new Uint8Array(digest)]
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        // The server is untrusted; only the hash decides.
        if (hex !== sha256) continue;
        return new Response(bytes);
      } catch {
        continue;
      }
    }
    throw new ResourceServiceError(
      "not-found",
      "blob unavailable or failed verification",
    );
  }

  const allowance = resourceAllowance(url, { remoteMedia, grants });
  if (!allowance) {
    const origin = canonicalOrigin(url);
    throw new ResourceServiceError(
      origin ? "blocked-by-policy" : "unsupported-scheme",
      origin
        ? `${origin} is not granted to this napplet`
        : "only data:, blossom:sha256: and https resources can be fetched",
    );
  }

  const res = await throughNetworkApproval(init, url, (signal) =>
    fetcher(url, {
      method: init.method ?? "GET",
      // Napplet-supplied headers are never forwarded — they could carry
      // credentials the napplet should not be able to make the host send.
      signal,
      credentials: "omit",
      redirect: "follow",
      cache: "no-store",
    }),
  );
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_RESOURCE_BYTES) {
    throw new ResourceServiceError(
      "too-large",
      "resource exceeds the size limit",
    );
  }

  if (allowance === "content-addressed") {
    // Only the digest decides, so a redirect needs no separate check — where the
    // bytes came from is irrelevant once they hash to the name that was asked for.
    const sha256 = contentAddressedSha256(url);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hex = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    if (hex !== sha256) {
      throw new ResourceServiceError(
        "blocked-by-policy",
        "content-addressed fetch failed verification",
      );
    }
  } else if (allowance === "granted-origin" && res.redirected) {
    // A redirect can leave the granted origin; the final URL decides. Not needed
    // on the remote-media path, where every https origin is already permitted.
    if (!isOriginGranted(res.url, grants)) {
      throw new ResourceServiceError(
        "blocked-by-policy",
        "redirected outside the granted origins",
      );
    }
  }

  return new Response(bytes, {
    status: res.status,
    headers: { "content-type": res.headers.get("content-type") ?? "" },
  });
}

export function createNappletResourceService(
  resolveIdentity: (
    windowId: string,
  ) => { dTag: string; aggregateHash: string } | null,
) {
  return createResourceService({
    // The policy belongs to the requesting napplet, so it is resolved per call
    // from the authenticated window the service names — never from the request.
    fetch: (url, init) =>
      fetchAllowedResource(
        url,
        init,
        resolveResourcePolicy(init.windowId, resolveIdentity),
      ),
    resourceInfo: {
      schemes: [...ALLOWED_SCHEMES, "https:"].map((scheme) => ({
        scheme,
        enabled: true,
      })),
      maxBytes: MAX_RESOURCE_BYTES,
    },
  });
}
