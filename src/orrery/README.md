# Orrery (working name) — "Talisman"

An experiment: a consumer, touch-first home for Nostr apps, built from
Grimoire's core. Grimoire's own views, napplets (NIP-5D) and nsites (NIP-5A)
sit on one Home as icons and widgets; spells feed widgets and store shelves;
spellbooks become setups. Read-only, no new NIPs.

`orrery` in the folder, the entry (`orrery.html`) and the route (`/orrery/*`)
is the experiment's working name. The product's display name is one constant,
`name.ts`.

So far this is the design system and its specimen, on fixture data:
`npm run dev`, then <http://localhost:5173/orrery/specimen>.

## The design system

- **Tokens**: `theme/tokens.ts` holds every visual decision (color, type,
  radius, elevation, motion, the shape of a seal) and the reasoning. Nothing
  else decides a look. `theme/theme.ts` hands them to Astryx and republishes
  them as `--tal-*` custom properties; `styles/talisman.css` reads only tokens.
- **Astryx** (`@astryxdesign/core`) is used for behaviour and accessibility:
  sheets, snap paging, focus, form controls. Its precompiled CSS is imported
  in cascade layers; there is no StyleX compiler in the build.
- **The grammar** (what a shape promises) is written at the top of
  `theme/tokens.ts` and shown live in the specimen.

## Boundaries

- Built by `vite.orrery.config.ts` into `dist/assets/orrery/` after Grimoire's
  own build, so it cannot change Grimoire's bundle.
- eslint (`no-restricted-imports`): `@astryxdesign/*` and `@stylexjs/*` are
  importable only here, and nothing outside this folder may import from it.
  This folder may import Grimoire's core. `boundary.test.ts` checks the rule
  fires.
