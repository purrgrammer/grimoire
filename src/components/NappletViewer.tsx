import { getNappletCatalogId } from "@/services/kehto";
import {
  setWindowCatalogId,
  clearWindowCatalogId,
} from "@/services/napplet-library";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AlertCircle, Loader2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NappletMessageDrawer } from "@/components/NappletMessageDrawer";
import { useTheme } from "@/lib/themes";
import { getMissingRequiredNaps } from "@/lib/napplet-parser";
import type { AddressPointer, EventPointer } from "@/lib/open-parser";
import type { NostrEvent } from "@/types/nostr";
import {
  registerNappletIdentity,
  unregisterNappletIdentity,
  startNappletConsent,
  subscribeNappletReload,
  requestLaunchConsent,
  grantLaunchCapabilities,
} from "@/services/napplet-consent";
import { recordNappletRun } from "@/services/napplet-library";
import {
  getNappletDecisions,
  subscribeNappletDecisions,
  isRemoteMediaGranted,
} from "@/services/napplet-acl";
import { getGrantedOrigins } from "@/services/napplet-origins";
import {
  buildShieldDocument,
  assertFramePolicy,
  FramePolicyError,
} from "@/lib/napplet-frame-shield";
import {
  capabilitiesForDomains,
  unenforceableDomains,
  setDeclaredDomains,
  REMOTE_MEDIA_CAPABILITY,
} from "@/services/napplet-capabilities";
import {
  fetchManifestEvent,
  getNappletBridge,
  getNappletEnvironment,
  injectCspMeta,
  injectNappletNamespacePrelude,
  denyNappletReferrer,
  destroyNappletWindow,
  attachNappletHelloListener,
  observeNappletFrame,
  subscribeNappletRevocation,
  originRegistry,
  publishNappletTheme,
  toNapTheme,
  resolveNappletFromEvent,
  NappletLookupError,
  NappletResolutionError,
  type ResolvedNappletView,
  type ShellEnvironment,
} from "@/services/napplet-host";

export interface NappletViewerProps {
  /**
   * The manifest pointer, and the only thing persisted. Resolved bytes and the
   * aggregate hash must never be stored — window props are written to
   * localStorage and published inside kind-30777 spellbooks, and identity has
   * to be recomputed from freshly verified bytes on every mount.
   */
  pointer: EventPointer | AddressPointer;
  windowId: string;
  /**
   * `app --debug`. The host↔napplet traffic drawer is for the person writing
   * the napplet, not the person running one, so it is off unless asked for —
   * its own tap costs nothing, but a control nobody understands in the chrome
   * of every napplet window is not free.
   */
  debug?: boolean;
}

type Stage = "fetching-manifest" | "resolving" | "ready" | "error";

interface NappletError {
  code: string;
  message: string;
  /** Integrity failures are a security signal, not a transient fault. */
  integrity: boolean;
}

const INTEGRITY_CODES = new Set([
  "invalid-signature",
  "aggregate-mismatch",
  "blob-hash-mismatch",
  "pointer-mismatch",
]);

/**
 * Why the shell revoked a running napplet, in the user's terms. Every reason is
 * evidence that the verified document was replaced or misbehaved at the
 * protocol level, so all of them are integrity failures and none offers Retry.
 */
function explainRevocation(reason: string, detail: string): string {
  switch (reason) {
    case "second-load":
      return "The napplet replaced its own document after it was verified, so it was stopped.";
    case "window-message":
    case "second-hello":
    case "invalid-hello":
      return "The napplet broke the NIP-5D handshake, so it was stopped.";
    case "port-closed":
      return "The napplet's connection to grimoire closed, so it was stopped.";
    default:
      return detail || "The napplet's sandbox binding was revoked.";
  }
}

/**
 * Say whose problem a manifest error is.
 *
 * `invalid-manifest` reads like the reader did something wrong, and it is
 * always the publisher: a tag in the signed event does not match what NIP-5D
 * says it must be. Grimoire cannot be lenient about it either — the offending
 * tag is *inside the signature*, so dropping or repairing it would invalidate
 * the very thing that makes the napplet trustworthy. Naming the author is the
 * whole of what this side can usefully do.
 */
function explainManifest(message: string): string {
  return `${message}. This is a fault in the manifest the author published, not in the copy you fetched — it cannot be worked around here, because the tag is covered by the signature.`;
}

function toNappletError(error: unknown): NappletError {
  if (error instanceof NappletResolutionError) {
    return {
      code: error.code,
      message:
        error.code === "invalid-manifest"
          ? explainManifest(error.message)
          : error.message,
      integrity: INTEGRITY_CODES.has(error.code),
    };
  }
  if (error instanceof NappletLookupError) {
    return {
      code: error.code,
      message: error.message,
      integrity: INTEGRITY_CODES.has(error.code),
    };
  }
  return {
    code: "unknown",
    message: error instanceof Error ? error.message : String(error),
    integrity: false,
  };
}

function pointerKey(pointer: EventPointer | AddressPointer): string {
  return "id" in pointer
    ? pointer.id
    : `${pointer.kind}:${pointer.pubkey}:${pointer.identifier}`;
}

/**
 * The full `srcdoc` for a verified napplet.
 *
 * The CSP is injected **last**, and that ordering is a security property, not a
 * style: Kehto's prelude injector places itself by string-matching a policy
 * meta, so a decoy meta hidden in an attribute on `<html>` — which survives a
 * DOM pass, since attribute serialization does not escape `<` — would let the
 * napplet's own HTML displace the real policy out of `<head>` and ship with no
 * CSP. `injectCspMeta` reparses its output and throws if the policy did not
 * land, which is why this is built before any frame exists.
 *
 * The prelude is inline, which `script-src 'unsafe-inline'` allows. It opens
 * the NIP-5D `MessageChannel` and posts the one `napplet.hello` before any
 * napplet code runs; there is no longer a traffic tap in the document, because
 * the host logs both directions itself (see napplet-messages).
 */
function buildNappletDocument(
  view: ResolvedNappletView,
  environment: ShellEnvironment,
): string {
  // `getGrantedOrigins` is empty for every napplet today: nothing grants an
  // origin, so `connect-src` is `'none'` in practice. Threaded through anyway,
  // because the alternative is a hardcoded policy that quietly diverges from the
  // store the moment a grant surface exists.
  const { dTag, aggregateHash } = view.identity;
  return injectCspMeta(
    injectNappletNamespacePrelude(view.indexHtml, environment.capabilities),
    getGrantedOrigins(dTag, aggregateHash),
    { remoteMedia: isRemoteMediaGranted(dTag, aggregateHash) },
  );
}

/**
 * Remounts the loader whenever the pointer or the reload nonce changes, so the
 * reset back to "fetching-manifest" is a fresh mount rather than a setState in
 * an effect body.
 */
export function NappletViewer({
  pointer,
  windowId,
  debug,
}: NappletViewerProps) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const reload = useCallback(() => setReloadNonce((n) => n + 1), []);
  const key = useMemo(() => pointerKey(pointer), [pointer]);

  // Deliberately above the remount key: a reload is the most useful moment to be
  // watching the wire, so the drawer has to survive one. Keeping it open across
  // the reload is also what lets it record the `shell.ready` handshake, which
  // happens before a drawer opened afterwards could have started. With no
  // chrome left to toggle it from, `--debug` opens it and its own close button
  // is the way out.
  const [showMessages, setShowMessages] = useState(Boolean(debug));

  // Granting a capability only takes effect on a fresh run — the ACL is
  // consulted synchronously and the napplet has already been refused once.
  useEffect(() => {
    return subscribeNappletReload((reloadedWindowId) => {
      if (reloadedWindowId === windowId) reload();
    });
  }, [windowId, reload]);

  return (
    <NappletFrame
      key={`${key}:${reloadNonce}`}
      pointer={pointer}
      windowId={windowId}
      debug={debug}
      onReload={reload}
      showMessages={showMessages}
      onToggleMessages={() => setShowMessages((open) => !open)}
    />
  );
}

function NappletFrame({
  pointer,
  windowId,
  debug,
  onReload,
  showMessages,
  onToggleMessages,
}: NappletViewerProps & {
  onReload: () => void;
  showMessages: boolean;
  onToggleMessages: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Stage>("fetching-manifest");
  const [error, setError] = useState<NappletError | null>(null);
  const [missingCapabilities, setMissingCapabilities] = useState<string[]>([]);
  const [resolved, setResolved] = useState<ResolvedNappletView | null>(null);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const { theme } = useTheme();

  // Grants are listed in the permissions popover; a refusal is worth surfacing
  // without one, because it is why the napplet is misbehaving.
  //
  // Subscribed rather than snapshotted: a refusal is *recorded while the napplet
  // runs*, with no reload, so a value memoized on `resolved` went stale on
  // exactly the path this badge exists for.
  const decisions = useSyncExternalStore(
    subscribeNappletDecisions,
    getNappletDecisions,
  );
  const refused = useMemo(() => {
    if (!resolved) return [];
    return decisions
      .filter(
        (d) =>
          !d.allowed &&
          d.dTag === resolved.identity.dTag &&
          d.aggregateHash === resolved.identity.aggregateHash,
      )
      .map((d) => d.capability);
  }, [resolved, decisions]);

  useEffect(() => {
    const cancelled = { current: false };
    let shield: HTMLIFrameElement | null = null;
    let detachHello: (() => void) | null = null;
    let stopObserving: (() => void) | null = null;
    let unsubscribeRevocation: (() => void) | null = null;

    const teardownFrames = () => {
      stopObserving?.();
      stopObserving = null;
      detachHello?.();
      detachHello = null;
      if (shield) {
        shield.srcdoc = "";
        shield.remove();
        shield = null;
      }
    };

    (async () => {
      let manifest: NostrEvent;
      let view: ResolvedNappletView;
      try {
        // Create the bridge before any frame exists so the message listener is
        // installed by the time a napplet posts napplet.hello.
        getNappletBridge();
        startNappletConsent();
        manifest = await fetchManifestEvent(pointer);
        if (cancelled.current) return;
        setStage("resolving");
        view = await resolveNappletFromEvent(manifest, (p) => {
          if (!cancelled.current) setProgress(p);
        });
      } catch (caught) {
        if (cancelled.current) return;
        const failure = toNappletError(caught);
        if (failure.integrity) {
          console.warn("[napplet] integrity check failed", caught);
          toast.error("Napplet failed verification", {
            description: failure.message,
          });
        }
        setError(failure);
        setStage("error");
        return;
      }

      if (cancelled.current) return;

      // Record the declaration before resolving the environment: the adapter's
      // resolveEnvironment narrows this napplet's domains to what it declared.
      setDeclaredDomains(
        view.identity.dTag,
        view.identity.aggregateHash,
        view.requires,
      );

      // Ask once, up front, for everything the manifest declared — and grant it
      // before srcdoc, so a well-behaved napplet never has to be re-run.
      // Remote media rides along: no manifest can declare it, and the CSP that
      // enforces it is written at frame creation, so it has to be answered here.
      const declaredCapabilities = [
        ...capabilitiesForDomains(view.requires),
        REMOTE_MEDIA_CAPABILITY,
      ];
      const decision = await requestLaunchConsent({
        dTag: view.identity.dTag,
        aggregateHash: view.identity.aggregateHash,
        title: view.title || view.identity.dTag || "Napplet",
        pubkey: view.manifestEvent.pubkey,
        capabilities: declaredCapabilities,
        unenforceable: unenforceableDomains(view.requires),
      });
      if (cancelled.current) return;
      if (decision.cancelled) {
        setResolved(view);
        setError({
          code: "declined",
          message: "You chose not to run this napplet.",
          integrity: false,
        });
        setStage("error");
        return;
      }
      grantLaunchCapabilities(
        view.identity.dTag,
        view.identity.aggregateHash,
        decision.granted,
      );

      const environment = getNappletEnvironment(view.identity);
      // Requirements describe compatibility, not permission to launch. Keep
      // the advertised environment unchanged so the napplet can detect missing
      // domains and gracefully degrade its own features.
      setMissingCapabilities(
        getMissingRequiredNaps(view.requires, environment.capabilities.domains),
      );

      // Built before the frame exists, so a document whose policy could not be
      // placed fails closed with no napplet running — see `injectCspMeta`.
      let srcdoc: string;
      try {
        srcdoc = buildNappletDocument(view, environment);
      } catch (caught) {
        console.warn("[napplet] refusing to render without a CSP", caught);
        toast.error("Napplet refused", {
          description: "Its HTML displaced the sandbox policy.",
        });
        setResolved(view);
        setError({
          code: "csp-displaced",
          message:
            "This napplet's HTML displaces the sandbox security policy, so it was not run.",
          integrity: true,
        });
        setStage("error");
        return;
      }

      const container = containerRef.current;
      if (!container) return;

      setResolved(view);
      setStage("ready");

      const title = view.title ?? view.identity.dTag ?? "Napplet";

      // Only after verification and consent, so the launcher can never list a
      // napplet that failed its checks.
      void recordNappletRun({
        pointer,
        kind: view.manifestEvent.kind,
        pubkey: view.manifestEvent.pubkey,
        identifier: view.identity.dTag,
        title: view.title || view.identity.dTag || "Napplet",
        description: view.description,
        manifest: view.manifestEvent,
      });

      registerNappletIdentity(windowId, {
        dTag: view.identity.dTag,
        aggregateHash: view.identity.aggregateHash,
        title: view.title || view.identity.dTag || "Napplet",
        pubkey: view.manifestEvent.pubkey,
      });

      // The shell revokes a binding on any evidence that the verified document
      // was replaced (second load, second hello, a window-level message, the
      // port closing). NIP-5D then requires the host to remove the iframe and
      // never reuse it — so the frames go, and the panel says why.
      unsubscribeRevocation = subscribeNappletRevocation((revocation) => {
        if (revocation.windowId !== windowId || cancelled.current) return;
        console.warn("[napplet] revoked", revocation);
        teardownFrames();
        setError({
          code: `revoked:${revocation.reason}`,
          message: explainRevocation(revocation.reason, revocation.detail),
          integrity: true,
        });
        setStage("error");
      });

      // The shield: a same-origin, script-free document carrying the
      // `frame-src 'none'` policy that stops the napplet navigating its own
      // frame out of its CSP. It cannot go on grimoire's page, which embeds real
      // cross-origin frames (nsites) on purpose — see napplet-frame-shield.
      shield = document.createElement("iframe");
      shield.className = "w-full h-full border-0 bg-background";
      // Permissions policy has to be delegated through both frames. Exactly
      // one feature: `clipboard-write` requires a user gesture, so a napplet
      // cannot write unprompted, and without it every copy button inside a
      // napplet fails. The residual hazard is clipboard hijacking, which any
      // web page carries.
      shield.setAttribute("allow", "clipboard-write");
      shield.title = title;
      shield.srcdoc = buildShieldDocument();

      shield.addEventListener(
        "load",
        () => {
          if (cancelled.current || !shield) return;
          const doc = shield.contentDocument;
          const shieldWindow = shield.contentWindow;

          // Fail closed: a shield that lost its policy must not hold a napplet.
          try {
            assertFramePolicy(doc);
            if (!doc || !shieldWindow) {
              throw new FramePolicyError("the napplet shield did not load");
            }
          } catch (caught) {
            console.warn(
              "[napplet] refusing to run without frame policy",
              caught,
            );
            teardownFrames();
            setError({
              code: "frame-policy-missing",
              message:
                "Grimoire could not establish the frame policy that keeps this napplet in its sandbox, so it was not run.",
              integrity: true,
            });
            setStage("error");
            return;
          }

          // The napplet's `napplet.hello` is posted to `window.parent`, which
          // is the shield window, so that is where the host has to listen.
          detachHello = attachNappletHelloListener(shieldWindow);

          // Steps below are synchronous and uninterrupted: the Window must be in
          // originRegistry before srcdoc runs any napplet code, or the hello
          // arrives from an unregistered source and is dropped. This is also
          // why the iframe cannot be JSX with a srcDoc prop.
          const frame = doc.createElement("iframe");
          frame.sandbox.add("allow-scripts");
          // `allow-scripts` alone, always — never `allow-same-origin`, which
          // would hand the napplet grimoire's origin and every credential in it.
          frame.setAttribute("allow", "clipboard-write");
          // `about:srcdoc` would otherwise tell the napplet where it is running.
          denyNappletReferrer(frame);
          frame.title = title;
          doc.body.appendChild(frame);

          const target = frame.contentWindow;
          if (!target) {
            teardownFrames();
            setError({
              code: "frame-unavailable",
              message: "The napplet frame could not be created.",
              integrity: false,
            });
            setStage("error");
            return;
          }

          // NIP-5D: one identity, one Window, one port. The registration below
          // is the only time this frame's identity is written; the shell binds
          // it to the port the hello carries and revokes on any replacement.
          // A reload is a fresh mount and so a fresh frame — never a re-bind.
          setWindowCatalogId(windowId, getNappletCatalogId(view.manifestEvent));
          originRegistry.register(target, windowId, view.identity);
          originRegistry.setEnvironment(target, environment);
          stopObserving = observeNappletFrame(frame, windowId);

          frame.srcdoc = srcdoc;
        },
        { once: true },
      );

      container.appendChild(shield);
    })();

    return () => {
      cancelled.current = true;
      unsubscribeRevocation?.();
      unregisterNappletIdentity(windowId);
      clearWindowCatalogId(windowId);
      destroyNappletWindow(windowId);
      teardownFrames();
    };
    // Runs once per mount; the parent remounts on pointer or reload change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow grimoire's theme. Only reaches napplets that were granted `theme`.
  useEffect(() => {
    if (stage !== "ready") return;
    publishNappletTheme(toNapTheme(theme));
  }, [theme, stage]);

  return (
    <div className="flex h-full w-full flex-col">
      {stage !== "ready" && (
        <div className="flex flex-1 items-center justify-center p-6">
          {stage === "error" && error ? (
            <NappletErrorPanel error={error} onRetry={onReload} />
          ) : (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span>
                {stage === "fetching-manifest"
                  ? "Fetching manifest…"
                  : progress
                    ? `Verifying files… ${progress.done}/${progress.total}`
                    : "Verifying files…"}
              </span>
            </div>
          )}
        </div>
      )}

      {stage === "ready" && missingCapabilities.length > 0 && (
        <div
          role="status"
          className="flex shrink-0 items-start gap-2 border-b border-warning/40 bg-card px-3 py-2 text-xs text-card-foreground"
        >
          <AlertCircle
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-warning"
          />
          <div className="space-y-1">
            <p>
              This napplet may not work correctly because grimoire does not
              support some required capabilities.
            </p>
            <div className="flex flex-wrap gap-1">
              {missingCapabilities.map((capability) => (
                <Label key={capability}>{capability}</Label>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* No chrome, like an nsite: the author and the name are in the window
          title, and permissions are listed per app in `apps`. What had nowhere
          else to go rides on the frame's own tooltip. */}
      <div
        ref={containerRef}
        title={[
          resolved
            ? `Verified content address ${resolved.identity.aggregateHash}`
            : "",
          refused.length ? `Refused: ${refused.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join(" — ")}
        className={stage === "ready" ? "relative min-h-0 flex-1" : "hidden"}
      />

      {debug && showMessages && (
        <NappletMessageDrawer windowId={windowId} onClose={onToggleMessages} />
      )}
    </div>
  );
}

function NappletErrorPanel({
  error,
  onRetry,
}: {
  error: NappletError;
  onRetry: () => void;
}) {
  // Body text stays on the card surface rather than on a saturated fill, so
  // contrast holds in every theme. The tone only colors the border and icon,
  // and it comes from the theme's semantic tokens, not a fixed Tailwind scale.
  const accent = error.integrity ? "border-l-destructive" : "border-l-warning";
  const iconTone = error.integrity ? "text-destructive" : "text-warning";

  return (
    <div
      className={`max-w-md rounded-md border border-l-4 bg-card p-4 text-card-foreground ${accent}`}
    >
      <div className="flex items-start gap-3">
        {error.integrity ? (
          <ShieldAlert className={`mt-0.5 size-5 shrink-0 ${iconTone}`} />
        ) : (
          <AlertCircle className={`mt-0.5 size-5 shrink-0 ${iconTone}`} />
        )}
        <div className="flex-1 space-y-2">
          <h3 className="text-sm font-semibold text-foreground">
            {error.integrity
              ? "Verification failed — nothing was rendered"
              : "Could not open this napplet"}
          </h3>
          <p className="text-xs text-muted-foreground">{error.message}</p>
          <div className="flex items-center gap-2 pt-1">
            <Label>{error.code}</Label>
            {!error.integrity && (
              <Button variant="outline" size="sm" onClick={onRetry}>
                Retry
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default NappletViewer;
