import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What the entry chunk must not reach.
 *
 * Everything a module imports statically is in the eager graph: downloaded,
 * parsed and preloaded by `index.html` for every visitor before the dashboard
 * can render. A single static import of the wrong thing from a module the
 * shell mounts at startup put the ~435 kB emoji table, the whole kind-renderer
 * registry (via the NIP-19 preview pages) and ~170 kB of Kehto (via the
 * napplet consent and intent dialogs) in that graph — 3.6 MB of JavaScript
 * for a first paint, measured on the production build before this split.
 *
 * This walks the static import graph from `main.tsx` the same way the bundler
 * does, over source, and names the chains it finds so a regression says which
 * import to make lazy. Type-only imports are erased and skipped; an inline
 * `type` specifier is not, so one of those on a heavy module shows up here as
 * eager and should become `import type`.
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)));

/** Heavy or rarely-needed modules that every window loads lazily, or not at all. */
const MUST_STAY_LAZY = [
  // Kehto napplet runtime: the shell's consent and intent dialogs subscribe
  // to tiny queue modules; napplet-host is for the napplet windows only.
  "@kehto/",
  "services/napplet-host",
  // The Unicode emoji table (unicode-emoji-json + emojilib), loaded by
  // emoji-search on demand.
  "unicode-emoji-json",
  "emojilib",
  "lib/unicode-emojis",
  // Windows and the kind-renderer registry: WindowRenderer lazy-loads them,
  // and the NIP-19 preview route must too.
  'components/nostr/kinds"',
  '/ProfileViewer"',
  'EventDetailViewer"',
  "EmojiPickerDialog",
  "react-virtuoso",
  "shiki",
  // Media and calls.
  "livekit-client",
  "hls.js",
  "hls-video-element",
  "three",
  "@tiptap",
  // The Concord protocol library: Concord windows only.
  "@applesauce/concord",
  // Grimoire's own Concord stack, which imports that library statically: the
  // shell reaches it only through loader thunks (logout, a call's window
  // title, the `chat`/`call` argument parser).
  "services/concord-",
  "lib/concord/derive",
  "lib/concord/stream",
];

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx"];

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null; // a package: the edge is recorded, not walked
  for (const ext of ["", ...EXTENSIONS]) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// `import x from "y"`, `import { a, type B } from "y"`, `export { a } from "y"`,
// `import "y"` — but not `import type { … } from "y"`.
const IMPORT_RE =
  /(?:^|\n)\s*(?:import|export)\s+(?!type\s)[^;]*?\bfrom\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']/g;

function eagerGraph(entry: string) {
  const parent = new Map<string, string | null>([[entry, null]]);
  const edges: { from: string; spec: string }[] = [];
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift()!;
    const code = readFileSync(file, "utf8");
    for (const match of code.matchAll(IMPORT_RE)) {
      const spec = match[1] ?? match[2];
      edges.push({ from: file, spec });
      const target = resolveImport(file, spec);
      if (target && !parent.has(target)) {
        parent.set(target, file);
        queue.push(target);
      }
    }
  }
  return { parent, edges };
}

function chain(parent: Map<string, string | null>, file: string): string[] {
  const out: string[] = [];
  for (let f: string | null | undefined = file; f; f = parent.get(f)) {
    out.push(f.slice(SRC.length + 1));
  }
  return out;
}

describe("the eager import graph from main.tsx", () => {
  const { parent, edges } = eagerGraph(join(SRC, "main.tsx"));

  it("walks a real graph", () => {
    expect(parent.size).toBeGreaterThan(100);
    expect(parent.has(join(SRC, "components/layouts/AppShell.tsx"))).toBe(true);
  });

  for (const heavy of MUST_STAY_LAZY) {
    it(`does not reach ${heavy}`, () => {
      const hits = edges
        .filter((e) => e.spec.includes(heavy))
        .map((e) => `${e.spec}  <- ${chain(parent, e.from).join("  <- ")}`);
      expect(hits, `eager import chain(s) to ${heavy}`).toEqual([]);
    });
  }
});
