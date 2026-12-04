/**
 * The shield frame: a same-origin document whose only job is to be the page
 * that embeds a napplet, so that it can carry the `frame-src 'none'` policy
 * NIP-5D needs without putting that policy on grimoire itself.
 *
 * Why the policy is needed. The napplet's CSP travels inside its `srcdoc`, so a
 * napplet that navigates its own frame — `location = "data:text/html,…"` —
 * sheds it: the replacement document has no `connect-src 'none'`, and whatever
 * the napplet put in that URL has left the sandbox. NIP-5D's replacement
 * evidence (a second `load`, a second `napplet.hello`, the port closing) cannot
 * see a navigation that happens before the first `load`. What can is the
 * *embedding* page's `frame-src`: browsers check every navigation of a child
 * frame against it, including one the frame starts itself, while an unfetched
 * `srcdoc` still loads. `@kehto/shell` exports the directive as
 * `NAPPLET_FRAME_POLICY` and warns when the frame's owner document lacks it.
 *
 * Why not on grimoire's page. `frame-src` governs every child frame of the
 * document that carries it, and grimoire embeds real cross-origin frames on
 * purpose — an nsite runs at its own origin, which is the whole isolation story
 * for `NsiteViewer`. `frame-src 'none'` on `index.html` would break that, and
 * an allowlist for the nsite origin would let a napplet navigate to a
 * confederate nsite instead, which is the same exfiltration with one more step.
 *
 * So the policy goes on an intermediate document. The shield is a `srcdoc`
 * frame with no `sandbox`, so it is same-origin with grimoire and the host can
 * reach inside it; it has no script and nothing but a `<meta>` CSP, a referrer
 * policy and a stylesheet. The napplet frame is created *inside* the shield,
 * registered against its `contentWindow`, and its `napplet.hello` arrives at
 * the shield window (`window.parent` from the napplet's point of view), where
 * the host listens. A `srcdoc` document inherits its parent's policies, so the
 * shield also inherits anything grimoire's page says — it can only add.
 */

import {
  hasNappletFramePolicy,
  renderNappletFramePolicyMeta,
  renderNappletReferrerPolicyMeta,
  NAPPLET_FRAME_POLICY,
} from "@/services/kehto";

/** A shield document that does not carry the policy it exists to carry. */
export class FramePolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FramePolicyError";
  }
}

export { NAPPLET_FRAME_POLICY };

/**
 * The shield's HTML. Static and script-free; the napplet frame is appended by
 * the host after the shield has loaded, never written into this markup.
 *
 * The referrer meta is the one `WebKit` honours for `srcdoc` descendants, so it
 * belongs here rather than on the napplet frame alone; it also keeps the
 * shield's own (nonexistent) requests referrer-free.
 */
export function buildShieldDocument(): string {
  return [
    "<!doctype html>",
    "<html><head>",
    '<meta charset="utf-8">',
    renderNappletFramePolicyMeta(),
    renderNappletReferrerPolicyMeta(),
    "<style>",
    "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}",
    "iframe{display:block;border:0;width:100%;height:100%}",
    "</style>",
    "</head><body></body></html>",
  ].join("");
}

/**
 * Refuse to proceed unless the document really carries `frame-src 'none'`.
 *
 * Checked against the *loaded* shield document rather than the string above:
 * the claim that matters is what the browser parsed, and a policy that ended up
 * outside `<head>` or lost its directive is ignored silently by the browser and
 * must not be ignored by us. Kehto's own `hasNappletFramePolicy` does the
 * check, so this and its warning agree on what counts.
 */
export function assertFramePolicy(
  doc: Pick<Document, "querySelectorAll"> | null | undefined,
): void {
  if (!doc || !hasNappletFramePolicy(doc)) {
    throw new FramePolicyError(
      `the napplet shield does not carry "${NAPPLET_FRAME_POLICY}", so a napplet could navigate its frame out of its sandbox policy; refusing to run it`,
    );
  }
}
