import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildAppCsp, inlineScripts, withAppCsp } from "./app-csp";

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

function metaPolicy(html: string): string {
  const m =
    /<meta http-equiv="Content-Security-Policy" content="([^"]*)" \/>/.exec(
      html,
    );
  if (!m) throw new Error("no CSP meta");
  return m[1];
}

const indexHtml = readFileSync(resolve(process.cwd(), "index.html"), "utf8");

describe("buildAppCsp", () => {
  const d = directives(buildAppCsp());

  it("runs script from grimoire's own origin only", () => {
    expect(d.get("script-src")).toEqual([
      "'self'",
      "'wasm-unsafe-eval'",
      "chrome-extension:",
      "moz-extension:",
      "safari-web-extension:",
    ]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'self'"]);
    expect(d.get("default-src")).toEqual(["'self'"]);
  });

  it("never allows inline script, eval or a script host", () => {
    const script = buildAppCsp({ scriptHashes: ["sha256-x"] });
    const src = directives(script).get("script-src")!;
    expect(src).not.toContain("'unsafe-inline'");
    expect(src).not.toContain("'unsafe-eval'");
    // No web host: only grimoire's origin and installed extensions' files.
    expect(
      src.filter((s) => !s.startsWith("'") && !s.endsWith("-extension:")),
    ).toEqual([]);
    expect(src).not.toContain("https:");
  });

  it("keeps relays, media hosts and uploads reachable", () => {
    expect(d.get("connect-src")).toEqual(
      expect.arrayContaining(["'self'", "https:", "wss:", "ws:", "http:"]),
    );
    expect(d.get("img-src")).toEqual(
      expect.arrayContaining(["https:", "data:", "blob:"]),
    );
    expect(d.get("media-src")).toEqual(
      expect.arrayContaining(["https:", "blob:"]),
    );
  });

  it("allows nsite frames on subdomains of VITE_NSITE_ORIGIN only", () => {
    expect(directives(buildAppCsp()).get("frame-src")).toEqual(["'self'"]);
    expect(
      directives(buildAppCsp({ nsiteOrigin: "https://nsite.example" })).get(
        "frame-src",
      ),
    ).toEqual(["'self'", "https://*.nsite.example"]);
    for (const bad of ["javascript:alert(1)", "not a url", "data:,x"]) {
      expect(
        directives(buildAppCsp({ nsiteOrigin: bad })).get("frame-src"),
      ).toEqual(["'self'"]);
    }
  });
});

describe("the Vercel preview toolbar", () => {
  it("is allowed on a preview build only", () => {
    const prod = directives(buildAppCsp());
    const preview = directives(buildAppCsp({ vercelPreview: true }));
    expect(prod.get("script-src")).not.toContain("https://vercel.live");
    expect(prod.get("frame-src")).not.toContain("https://vercel.live");
    expect(preview.get("script-src")).toContain("https://vercel.live");
    expect(preview.get("frame-src")).toContain("https://vercel.live");
    expect(preview.get("script-src")).not.toContain("'unsafe-inline'");
  });
});

describe("withAppCsp on index.html", () => {
  it("hashes every inline script exactly as the browser will", async () => {
    const html = await withAppCsp(indexHtml);
    const scripts = inlineScripts(indexHtml);
    expect(scripts.length).toBeGreaterThan(0);
    const src = directives(metaPolicy(html)).get("script-src")!;
    for (const script of scripts) {
      const hash = createHash("sha256").update(script, "utf8").digest("base64");
      expect(src).toContain(`'sha256-${hash}'`);
    }
  });

  it("skips scripts loaded by src", () => {
    expect(
      inlineScripts(
        '<script type="module" src="/a.js"></script><script>x</script>',
      ),
    ).toEqual(["x"]);
  });

  it("puts the policy before every script", async () => {
    const html = await withAppCsp(indexHtml);
    const meta = html.indexOf('http-equiv="Content-Security-Policy"');
    expect(meta).toBeGreaterThan(html.indexOf("<meta charset"));
    expect(meta).toBeLessThan(html.indexOf("<script"));
  });

  it("refuses a second policy and a page without a charset", async () => {
    await expect(withAppCsp(await withAppCsp(indexHtml))).rejects.toThrow();
    await expect(withAppCsp("<html><head></head></html>")).rejects.toThrow();
  });
});
