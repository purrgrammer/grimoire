/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_NOSTR_RELAY: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** True only in a build Vercel runs (`VERCEL=1`); see `vite.config.ts`. */
declare const __VERCEL_BUILD__: boolean;
