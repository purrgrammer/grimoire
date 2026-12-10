/**
 * Grimoire's own Content-Security-Policy.
 *
 * Shipped as a `<meta http-equiv>` injected into `index.html` at build time
 * (see `vite.config.ts`), not as a response header, because the same `dist/`
 * runs on three hosts and only one of them can set headers: Vercel, the nsite
 * (static files on Blossom) and the Android app (Capacitor serving the APK's
 * assets). A meta policy ignores `frame-ancestors`, `report-uri` and
 * `sandbox`; nothing below relies on them. Development gets no policy, so
 * Vite's inline HMR client keeps working.
 *
 * What it is for: script. An injected `<script>`, an inline event handler, a
 * `javascript:` URL and `eval` are all refused; scripts load from grimoire's
 * own origin only. Inline scripts in `index.html` are allowed by hash,
 * computed from the built file, so editing one needs no policy change.
 *
 * What it deliberately leaves open, because grimoire is a client for
 * arbitrary relays and media hosts:
 * - `connect-src`: any relay (`wss:`/`ws:`), Blossom server, NIP-05/LNURL
 *   endpoint, LiveKit, NWC relay — all chosen at runtime from event data.
 * - `img-src`/`media-src`: any http(s) host, plus `data:`/`blob:` for
 *   decrypted and uploaded media.
 * - `style-src 'unsafe-inline'`: React `style` props, Radix positioning and
 *   shiki's token colours are inline styles. Styles cannot run script.
 *
 * Child documents: a `srcdoc`, `blob:` or `about:blank` frame inherits this
 * policy, so a napplet frame must not be one of grimoire's own — it lives in
 * `/napplet-shield.html`, a fetched document with a policy of its own (see
 * `napplet-frame-shield.ts`). An nsite runs on its own origin and is allowed
 * by `frame-src`.
 */

export interface AppCspOptions {
  /** `'sha256-…'` sources for the inline scripts the page ships. */
  scriptHashes?: readonly string[];
  /**
   * `VITE_NSITE_ORIGIN`: nsites run on `<label>.<host>` of it, so frames from
   * any subdomain of its host are allowed. Unset means nsites do not run.
   */
  nsiteOrigin?: string;
  /**
   * A Vercel *preview* build (`VERCEL_ENV=preview`): Vercel injects its
   * comment toolbar from `https://vercel.live` into previews, never into
   * production, so only a preview's policy names it.
   */
  vercelPreview?: boolean;
}

const VERCEL_TOOLBAR = "https://vercel.live";
const EXTENSION_SCHEMES = [
  "chrome-extension:",
  "moz-extension:",
  "safari-web-extension:",
];

/** The nsite frame source for `frame-src`, or nothing if it is unusable. */
function nsiteFrameSource(origin: string | undefined): string[] {
  if (!origin) return [];
  try {
    const { protocol, host } = new URL(origin);
    if (protocol !== "https:" && protocol !== "http:") return [];
    return [`${protocol}//*.${host}`];
  } catch {
    return [];
  }
}

export function buildAppCsp(options: AppCspOptions = {}): string {
  const hashes = [...(options.scriptHashes ?? [])].map((h) => `'${h}'`);
  const toolbar = options.vercelPreview ? [VERCEL_TOOLBAR] : [];
  return [
    "default-src 'self'",
    // WebAssembly: scroll programs and RNNoise. Not 'unsafe-eval'.
    // NIP-07 signers inject their provider as a <script> whose src is the
    // extension's own resource. Chrome exempts extensions from page CSP;
    // Firefox and Safari are not guaranteed to, and a refused provider is a
    // login that silently never appears. These schemes reach only resources
    // an installed extension exposes, never anything a page or relay hosts.
    [
      "script-src 'self' 'wasm-unsafe-eval'",
      ...EXTENSION_SCHEMES,
      ...toolbar,
      ...hashes,
    ].join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: http: data: blob:",
    "media-src 'self' https: http: data: blob:",
    "font-src 'self' https: data:",
    "connect-src 'self' https: http: wss: ws: data: blob:",
    // The LiveKit E2EE worker is a bundled file; blob: for libraries that
    // build theirs at runtime.
    "worker-src 'self' blob:",
    [
      "frame-src 'self'",
      ...nsiteFrameSource(options.nsiteOrigin),
      ...toolbar,
    ].join(" "),
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

const INLINE_SCRIPT = /<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi;

/** The text of every `<script>` without a `src`, as the browser hashes it. */
export function inlineScripts(html: string): string[] {
  const scripts: string[] = [];
  for (const match of html.matchAll(INLINE_SCRIPT)) {
    const attrs = match[1] ?? "";
    if (/\bsrc\s*=/i.test(attrs)) continue;
    scripts.push(match[2]);
  }
  return scripts;
}

async function sha256Source(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  let binary = "";
  for (const byte of new Uint8Array(digest))
    binary += String.fromCharCode(byte);
  return `sha256-${btoa(binary)}`;
}

/**
 * `html` with the policy as the first thing after `<meta charset>`: a meta
 * policy only governs what the parser meets after it, so it has to precede
 * every script.
 */
export async function withAppCsp(
  html: string,
  options: Omit<AppCspOptions, "scriptHashes"> = {},
): Promise<string> {
  if (/http-equiv=["']?content-security-policy/i.test(html)) {
    throw new Error("index.html already carries a Content-Security-Policy");
  }
  const scriptHashes = await Promise.all(inlineScripts(html).map(sha256Source));
  const policy = buildAppCsp({ ...options, scriptHashes });
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}" />`;
  const charset = /<meta\s+charset=[^>]*>/i.exec(html);
  if (!charset) throw new Error("index.html has no <meta charset>");
  const at = charset.index + charset[0].length;
  return `${html.slice(0, at)}\n    ${meta}${html.slice(at)}`;
}
