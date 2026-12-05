#!/usr/bin/env node
/**
 * Postbuild check: the bundle asks for Vercel's analytics beacon exactly when
 * Vercel built it.
 *
 * `/_vercel/insights/script.js` exists only on a Vercel deployment. On the
 * nsite, under `vite preview`, or behind any SPA fallback, the path returns
 * index.html, and `<Analytics />` then loads HTML as a script, which logs
 * `SyntaxError: Unexpected token '<'` (or a 404) on every page load.
 * `vite.config.ts` gates it on `VERCEL=1`, and this script checks that the
 * gate held in the emitted chunks, in both directions: a Vercel build that
 * lost the beacon fails here too, on the PR preview before production.
 *
 * Usage: node scripts/check-analytics-beacon.mjs [distDir]   (default: dist)
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const BEACON = "/_vercel/insights";
const dist = process.argv[2] ?? "dist";
const vercelBuild = process.env.VERCEL === "1";

/** Every .js file under `dir`, recursively. */
function jsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return jsFiles(path);
    return entry.name.endsWith(".js") ? [path] : [];
  });
}

const offenders = jsFiles(join(dist, "assets")).filter((file) =>
  readFileSync(file, "utf8").includes(BEACON),
);

if (vercelBuild && offenders.length === 0) {
  console.error(
    `check-analytics-beacon: VERCEL=1 but no chunk references ${BEACON}; ` +
      "Vercel Web Analytics would stop reporting.",
  );
  process.exit(1);
}

if (!vercelBuild && offenders.length > 0) {
  console.error(
    `check-analytics-beacon: a non-Vercel build references ${BEACON}, which ` +
      "only Vercel serves; elsewhere it loads index.html as a script.\n" +
      offenders.map((file) => `  ${file}`).join("\n"),
  );
  process.exit(1);
}

console.log(
  `check-analytics-beacon: ok (${vercelBuild ? "Vercel build, beacon present" : "no beacon"})`,
);
