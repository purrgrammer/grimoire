import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appCsp } from "./vite.config.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/*
 * Orrery's page, built after Grimoire's into the same dist/ (`npm run build`
 * runs both). A separate build rather than a second Rollup input on purpose:
 * as one graph, the modules both pages share (React, lucide) were re-chunked
 * and Grimoire's entry changed size and hash. Built on its own, Orrery cannot
 * move a byte of Grimoire's bundle, and its files sit apart in
 * dist/assets/orrery/. It pays for that with its own copy of React.
 *
 * `emptyOutDir: false` keeps Grimoire's output; `publicDir: false` because
 * that build already copied public/. The policy is the app's own
 * (src/lib/app-csp.ts), hashed for orrery.html.
 */
export default defineConfig({
  plugins: [react(), appCsp()],
  publicDir: false,
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    assetsDir: "assets/orrery",
    rollupOptions: {
      input: path.resolve(__dirname, "orrery.html"),
    },
  },
});
