# Napplets (NIP-5D)

Content-addressed, sandboxed mini-applications published to Nostr and run inside
a grimoire window. A manifest names its files; grimoire verifies the signature,
fetches the signed HTML artifact from Blossom (or legacy path-tagged files),
checks the artifact hash (or each file hash and the NIP-5A aggregate),
and only then renders the bytes in a sandboxed iframe that can reach nothing
except what the user grants it.

The runtime is **Kehto** (`@kehto/*`) and **`@napplet/*`** — external packages,
all pre-1.0, against a draft NIP. That fact shapes most of the decisions below.

| Kind    | What                        |
| ------- | --------------------------- |
| `5129`  | Napplet Snapshot            |
| `15129` | Root Napplet Manifest       |
| `35129` | Named Napplet (addressable) |

Two commands: **`app [--debug] <identifier\|archetype> [target]`** runs one and
**`apps`** is the launcher, which is also where remembered grants are reviewed
and revoked — a running napplet's own chrome has the same list behind its
shield, and both render `NappletDecisions` so they cannot drift.

`--debug` opens the host↔napplet traffic drawer. It is for the person *writing*
a napplet, so it is off unless asked for.

Current npm integration: `@kehto/nip` 0.8.1, `@kehto/services` 0.36.0,
`@kehto/shell` 0.36.0, `@kehto/rate-limit` 0.2.0 (the `legacy` subpath), and
`@napplet/core` / `@napplet/nap` 0.45.0. Transitive runtime 0.31.1, ACL 0.20.7
and firewall 0.11.0. The 0.24 → 0.36 shell move was a migration, not a bump —
see "Port-bound identity" and "The firewall is ours to construct" below for what
it changed.

Current manifests use `R` for required domains and independent `z` / `i` tags
for roles and queryless intent contracts, including ordered parameter names.
Legacy `requires` / `archetype` tags remain supported.

## Where it lives

| Concern | File |
| --- | --- |
| **The only place `@kehto/*` / `@napplet/*` values may be imported** | `src/services/kehto.ts` |
| Adapter, bridge, manifest resolution | `src/services/napplet-host.ts` |
| The iframe, and its lifecycle | `src/components/NappletViewer.tsx` |
| The shield frame that carries `frame-src 'none'` | `src/lib/napplet-frame-shield.ts` |
| Manifest kinds and parsing, off the startup path | `src/lib/napplet-parser.ts` |
| The srcdoc CSP | `src/lib/napplet-csp.ts` |
| Manifest `requires` → ACL capabilities | `src/services/napplet-capabilities.ts` |
| ACL policy and remembered decisions | `src/services/napplet-acl.ts` |
| The remembered-decision list, shared by both surfaces | `src/components/NappletDecisions.tsx` |
| Per-use consent prompts | `src/services/napplet-consent.ts` |
| Per-origin network grants (NAP-RESOURCE) | `src/services/napplet-origins.ts`, `napplet-devices.ts` |
| Archetype dispatch (NAP-INTENT) | `src/services/napplet-intent.ts`, `napplet-intent-defaults.ts` |
| Grimoire's own commands as intent handlers | `src/services/napplet-builtins.ts` |
| `app <archetype>` resolution | `src/services/napplet-archetype.ts` |
| Opening the target and waiting for it | `src/services/napplet-targets.ts`, `napplet-readiness.ts` |
| Which napplet is asking the signer to sign | `src/services/napplet-attribution.ts` |
| The napplets a user has run | `src/services/napplet-library.ts` |
| Host↔napplet traffic log (`app --debug`) | `src/services/napplet-messages.ts` |
| The sandbox guarantees, run against the real bridge | `src/services/napplet-sandbox.test.ts` |

`kehto.ts` is a re-export module — no logic, no state, nothing importing back
into `src/services/` — and `no-restricted-imports` in `eslint.config.js` blocks
those packages everywhere else. Type-only imports are exempt: they are erased at
build and a breaking type change fails `tsc` loudly. Before that rule existed
the same claim was a comment in `napplet-host.ts`, and it was false for five
files, one of them written in the same change as the comment.

Required domains are a compatibility declaration, not a launch gate. If a
verified napplet requires domains grimoire does not expose, it still loads with
a warning listing the missing capabilities. The environment stays unchanged;
the napplet is responsible for detecting unsupported features and degrading
gracefully. Verification, sandboxing and user consent still apply.

## Load-bearing decisions

**`inc` is a privilege escalation if you map it naively.** `incMap()` in
`@kehto/acl` resolves `inc.emit` to `relay:write` and the rest of `inc.*` to
`relay:read` — there are no `inc:*` capabilities. A napplet declaring only `inc`
therefore needs the same bits that authorize `relay.publish`. What stops the
escalation is `narrowEnvironment`, which removes `relay` from the napplet's
advertised domains when it was not declared. **Both halves are required. Neither
is sufficient alone.**

**Port-bound identity (NIP-5D, `@kehto/shell` ≥ 0.27).** A napplet's identity
is bound to the `MessagePort` it hands over in its single window-level
`napplet.hello`, not to its iframe `Window` — a Window survives same-frame
navigation, so the old scheme let a napplet replace itself with unverified
content that kept its grants. Consequences the host has to honour, each pinned
by `napplet-sandbox.test.ts` against the real bridge:

- The identity comes from `originRegistry.register(contentWindow, …)`, written
  by the viewer from verified bytes before `srcdoc`. Nothing in any envelope
  names it, so one frame cannot claim another's grants, and a hello from an
  unregistered Window is dropped.
- Every other window-level message from a registered frame — a second hello, a
  NAP envelope posted the pre-0.27 way, a hello without exactly one port — is a
  bootstrap fault that **revokes** the frame: port closed, sessions and grants
  gone. The shell then requires the host to remove the iframe and never reuse
  it. `NappletViewer` subscribes to the revocation, tears the frames down and
  shows an integrity error with no Retry. A reload is a fresh mount and so a
  fresh iframe; `originRegistry.register` throws on a spent Window.
- `bridge.observeFrame(frame, windowId)` watches for a second `load` — the
  verified document being replaced — and revokes on it. Call it after
  registering and before assigning `srcdoc`.
- All shell → napplet traffic goes over the port (`originRegistry.postToNapplet`).
  Intent delivery in `napplet-targets.ts` uses it and fails loudly when no port
  is bound; a `contentWindow.postMessage` would not reach the napplet.
- Inbound envelopes are observed through `ShellAdapter.onNappletMessage`, which
  is where readiness tracking and the inbound half of the traffic log live now.

**The shield frame carries `frame-src 'none'`.** NIP-5D's replacement evidence
cannot see a napplet that navigates its own frame *before* its first `load`, and
such a navigation sheds the srcdoc CSP — `location = "data:…"` with the stolen
data in the URL is an exfiltration past `connect-src 'none'`. What stops it is
the *embedding* page's `frame-src`, which browsers check for every child-frame
navigation (including self-initiated ones) while an unfetched `srcdoc` still
loads. That policy cannot go on grimoire's page: `NsiteViewer` embeds real
cross-origin frames on purpose, and an allowlist for the nsite origin would let
a napplet navigate to a confederate nsite instead. So the napplet frame is
created *inside* a same-origin, script-free shield whose `<meta>` CSP is
exactly `frame-src 'none'` (`napplet-frame-shield.ts`). The shield is the
fetched file `public/napplet-shield.html` (`buildShieldDocument()` written out,
held to it by a test), never a `srcdoc`: a `srcdoc` inherits its parent's CSP,
and grimoire's own policy (`src/lib/app-csp.ts`) refuses the inline script a
napplet is made of. The hello lands on
the shield window, which is where the host listens. The viewer asserts the
loaded shield carries the policy and refuses to create the napplet frame
otherwise; `hasNappletFramePolicy` is Kehto's own check, so its once-per-page
warning and our refusal agree.

**Kehto's ACL store is never the source of truth.** Two of its behaviours are
worked around rather than accepted, and each is load-bearing:

- The policy for unknown identities is stated as `aclDefaultPolicy:
  "restrictive"` on the adapter (available since shell 0.32) *and* the
  persisted store is seeded restrictive before the bridge is built, *and* the
  live container is probed afterwards. `deserialize` fails open to permissive on
  any parse error, so a stated policy that did not take must be loud, not
  silent; the probe is what makes it loud.
- `aclState.persist()` serializes the whole live state, and `runtime.destroy()`
  calls it unconditionally — so a grant made for one operation would land on
  disk and outlive the session, making "Remember my choice" decorative. We keep
  our own record, wipe Kehto's blob every boot, and replay only what was
  actually remembered.

**The firewall is ours to construct.** `@kehto/runtime` 0.30 removed
`runtime.firewallState`: a host either adopts the `permissions` approval
coordinator or builds the legacy container from `@kehto/rate-limit/legacy` and
passes it as `ShellAdapter.legacyFirewall`. Grimoire does the latter. The
coordinator is a per-operation, per-destination prompt model with its own
grant store and UI (`createBrowserApprovalUi`); adopting it means redesigning
the consent surface this host already runs, not swapping an import. What the
choice costs today, all logged once by the runtime as `FW-*-LEGACY-*`:

- Napplet-supplied relay hints (`relay.subscribe` with `options.relay`,
  `relay.query` with `relay`) are refused — the runtime says "relay hints require
  RuntimeAdapter.permissions" and closes the subscription. Host-selected relays
  work as before.
- `createResourceService` lost `isOriginGranted` / `getConnectGrants` /
  `resolveIdentity` and names the authenticated window on each `fetch` instead.
  `napplet-devices.ts` rebuilds the gate from that window: unknown or missing
  window → refused; otherwise that version's origin grants and `media:remote`
  decision. `init.authorizeNetwork` is honoured when present so adopting the
  coordinator later adds a check rather than moving one.
- Rate limits still apply through the legacy container; `setBurstGuard` is now
  a real setter, so `relaxInitBurst` no longer mutates the config object.

**Consent cannot suspend the call it is about.** `aclState.check()` is
synchronous and `onAclCheck` is observe-only, so unlike a relay AUTH challenge
there is nothing to await. The flow is: napplet calls → runtime denies → we
observe → prompt → on allow, grant and **reload the frame**. Coarse, but it
re-runs the verified bytes with the capability actually in place instead of
letting a napplet believe a refused call succeeded. Every
`(dTag, aggregateHash, capability)` is asked at most once per session unless
remembered, so a napplet polling a denied capability cannot spam prompts.

**Grants are keyed per `(dTag, aggregateHash)`.** An update re-asks rather than
inheriting the previous version's reach.

**The CSP travels inside the document.** A `srcdoc` frame has an opaque origin
and no HTTP response, so there is no header to carry a policy. The exact
directive string is asserted in `napplet-csp.test.ts` — treat a diff there as a
security review, not a formatting change.

**Remote media is a capability, not a default.** `remoteMedia` widens
`img-src`/`media-src`/`font-src` to `https:`, and a media load is an outbound
GET — a napplet holding it can signal out with no network grant at all. So it is
a per-version grant the user can revoke, not baseline. Withholding it entirely
would leave every feed and profile napplet with broken images, which is not a
defensible default either.

**NAP-RESOURCE cannot be met in full by a browser.** The policy requires the
private-IP block to run *after DNS resolution and before TCP*, per redirect hop;
a page can neither resolve DNS nor see the peer address. So "fetch any https
URL" is never offered — pretending otherwise would be the same class of lie as
`notify` fabricating delivery. What is offered instead: the user grants specific
origins, nothing wildcarded, gated twice — by the CSP baked into the srcdoc
before any napplet code runs, and again by `napplet-origins` on every
shell-mediated fetch, because the CSP governs the frame's own requests and not
what the host does on its behalf.

**Signing is gated here, not by the runtime.** `ConsentRequest` documents a
`'destructive-signing'` type and its JSDoc claims kinds 0, 3, 5 and 10002 are
gated, but that string does not appear in the runtime's dist. The only consent
the runtime fires is `'firewall-policy'`; both `relay.publish` and
`relay.publishEncrypted` reach `signEvent` with no prompt at all. What the
runtime does gate is the ACL: without `relay:write` for that exact
`(dTag, aggregateHash)` a publish is answered `ok: false` and the signer is
never called — `napplet-sandbox.test.ts` proves it against the real bridge.

**Attribution is exact, not a heuristic.** `auth.getSigner(windowId)` receives
the requesting window (shell ≥ 0.27), so the host hands each frame a signer
bound to the identity it registered for that Window; the prompt names the right
napplet by construction. The older slot — written synchronously at the
`relay:write` ACL check, read before the first `await` — remains for the outbox
router, whose `signEvent` carries no window.

## NAP-INTENT

An archetype names a *role* ("show a profile"), not an app; the user owns the
mapping. `napplet-intent.ts` annotates each of the spec's MUSTs at the code that
satisfies it. Two consequences worth knowing:

**Grimoire is itself a handler.** An archetype nothing installed handles falls
back to the built-in command that already fills the role. The mapping produces a
**command string**, not props, so the built-in's own parser stays the only
definition of "how to open a profile" — NIP-05 resolution and relay hints
included.

**Intent acceptance retains delivery work.** `IntentTargetController.accept()`
returns a completion promise immediately; the successful source result means the
host accepted responsibility, not that the target has finished receiving it.
The target controller waits for a live shell session, then sends the protected
`intent.deliver` envelope with the selected convention and runtime-attested sender.
Kehto queues delivery until `intent.onDelivery` or a compatible legacy INC
listener is installed. The old `inc.subscribe` / `<role>:ready` observer is no
longer used to gate intent delivery.

**Catalog identities include publisher and kind.** Routing uses
`nip5d:35129:<pubkey>:<identifier>` (or the root/snapshot equivalent), never a
bare d-tag. The host maps each verified iframe to that ID and supplies it through
`resolveSender`; caller message fields cannot supply the sender. Old bare d-tag
defaults and explicit-target permissions no longer match; users must select them
again rather than inheriting authority across publishers. Only cached verified
manifests enter the catalog; an EventStore replacement is not an installed update.

`app <archetype>` reads only the launcher's cached (already-verified) manifests,
so it touches no relay and cannot be steered by one. Resolution is narrow — the
user's default, or a sole candidate — and anything ambiguous errors with the
candidate list rather than guessing, because a silent wrong pick is
indistinguishable from a right one until the wrong napplet has your data.

## Before you change any of it

The library of run napplets is deliberately **local** (`napplet-library.ts`):
neither NIP-51 nor NIP-5D defines a kind for a napplet list, so publishing one
would be inventing a wire format. Everything goes through that module rather
than touching Dexie, so adopting a specced kind later is a migration, not a
rewrite.

`napplet-parser.ts` inlines the manifest kind numbers rather than importing them
from `@kehto/nip/5d`, so the eager command registry does not drag the
verification runtime and its hash libraries into startup. `napplet-parser.test.ts`
asserts they stay in sync.

Both halves of the traffic log are recorded in the host realm: inbound from
`onNappletMessage`, outbound by wrapping `originRegistry.postToNapplet`, the one
function every shell → napplet post now goes through. The wrap is verified by a
read-back and degrades to inbound-only with a warning; it is a debugging aid and
must never decide whether a napplet runs. There is no tap inside the napplet
document any more — its echo was a window-level message, which now revokes the
frame.
