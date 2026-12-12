import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withAppCsp } from "./src/lib/app-csp.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/*
 * WebMCP (`document.modelContext`) refuses to register a tool unless the
 * document sits in an origin-keyed agent cluster, and that is decided by a
 * response header — there is no `<meta>` equivalent and no way to opt in from
 * script. Without it every `registerTool()` rejects with `SecurityError` and
 * the browser's agent sees a page with no tools at all. Set here for `dev` and
 * `preview`; the deployed origin sets it in `vercel.json`.
 *
 * Origin-keying only narrows what may reach this document synchronously
 * (same-site `document.domain` access, which nothing here uses).
 */
const ORIGIN_KEYED = { "Origin-Agent-Cluster": "?1" };

/*
 * Vercel serves Web Analytics' beacon at `/_vercel/insights/script.js` on its
 * own deployments only. Everywhere else the bundle runs — the nsite, `vite
 * preview`, any static host with an SPA fallback — that path answers with
 * index.html, and a page that mounts `<Analytics />` there loads HTML as a
 * script: `SyntaxError: Unexpected token '<'` (or a 404) on every page load.
 * Vercel sets `VERCEL=1` while it builds, and no other build of ours runs
 * there. `scripts/check-analytics-beacon.mjs` (postbuild) holds the bundle to
 * it.
 */
const VERCEL_BUILD = process.env.VERCEL === "1";

/*
 * The Content-Security-Policy, as a <meta> in the built index.html — the one
 * form Vercel, the nsite and the Android app all honour. Build only: Vite's
 * dev server injects an inline HMR client that a policy would refuse. The
 * policy and why it says what it says live in src/lib/app-csp.ts.
 * Exported for vite.orrery.config.ts, whose `orrery.html` gets the same one.
 */
export function appCsp(): Plugin {
  let nsiteOrigin: string | undefined;
  return {
    name: "grimoire-app-csp",
    apply: "build",
    configResolved(config) {
      nsiteOrigin = config.env.VITE_NSITE_ORIGIN as string | undefined;
    },
    transformIndexHtml: {
      // After every other transform, so the hashes cover the final scripts.
      order: "post",
      handler: (html) =>
        withAppCsp(html, {
          nsiteOrigin,
          vercelPreview: process.env.VERCEL_ENV === "preview",
        }),
    },
  };
}

/*
 * Orrery (src/orrery/) is a second page, `orrery.html`, with `/orrery/*` as
 * its route space. Vercel rewrites that in `vercel.json`; this does the same
 * for `dev` and `preview`, whose SPA fallback would otherwise answer with
 * Grimoire's index.html. Server hooks only: the page itself is built by
 * vite.orrery.config.ts, so this config's output is what it was without it.
 */
function orreryRoutes(): Plugin {
  const rewrite = (
    req: { url?: string },
    _res: unknown,
    next: () => void,
  ): void => {
    if (req.url && /^\/orrery(\/|\?|$)/.test(req.url)) {
      req.url = "/orrery.html";
    }
    next();
  };
  return {
    name: "grimoire-orrery-routes",
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), appCsp(), orreryRoutes()],
  define: {
    __VERCEL_BUILD__: JSON.stringify(VERCEL_BUILD),
  },
  resolve: {
    // Force a single React copy; a nested React 18 fails at runtime only.
    dedupe: ["react", "react-dom"],
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // Resolve workspace package source directly (bypasses dist/)
      "relay-auth-manager": path.resolve(
        __dirname,
        "./packages/relay-auth-manager/src/index.ts",
      ),
    },
  },
  server: {
    hmr: {
      overlay: true,
    },
    /*
     * Every nsite runs on `<aggregate>.localhost`, its own origin, so that it
     * cannot reach grimoire's localStorage, database or service worker. No DNS
     * or certificate is needed — browsers resolve every `.localhost` label to
     * loopback and treat it as a secure context — but Vite rejects host headers
     * it was not told about, as protection against DNS rebinding. Loopback
     * names cannot be rebound to somewhere else, so allowing them costs nothing
     * that protection was defending.
     */
    allowedHosts: [".localhost"],
    headers: ORIGIN_KEYED,
  },
  preview: {
    headers: ORIGIN_KEYED,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          // React foundation - most stable, everything depends on it
          if (
            id.includes("node_modules/react/") ||
            id.includes("node_modules/react-dom/") ||
            id.includes("node_modules/scheduler/")
          ) {
            return "react-vendor";
          }

          // UI libraries - only depend on React, safe to separate
          if (
            id.includes("node_modules/@radix-ui/") ||
            id.includes("node_modules/react-mosaic-component")
          ) {
            return "ui";
          }

          // Nostr ecosystem - keep tightly coupled libraries together
          // This prevents "rxjs functions not found" errors by keeping
          // applesauce + rxjs + nostr-tools + dexie in one chunk
          if (
            id.includes("node_modules/applesauce-") ||
            id.includes("node_modules/nostr-tools") ||
            id.includes("node_modules/rxjs") ||
            id.includes("node_modules/dexie")
          ) {
            return "nostr";
          }

          // Markdown rendering - lazy loaded, can be separate
          if (
            id.includes("node_modules/react-markdown") ||
            id.includes("node_modules/remark-") ||
            id.includes("node_modules/unified") ||
            id.includes("node_modules/micromark")
          ) {
            return "markdown";
          }

          // three.js - lazy loaded by the SNO canvas, keep it out of everything else
          if (id.includes("node_modules/three/")) {
            return "three";
          }

          // Let Vite handle everything else automatically
        },
      },
    },
  },
});
