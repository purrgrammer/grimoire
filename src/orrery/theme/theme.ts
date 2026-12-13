/**
 * `tokens.ts` handed to Astryx.
 *
 * Nothing visual is decided in this file. It maps our tokens onto the names
 * Astryx components read (`tokens`), and republishes them as `--tal-*` custom
 * properties (`localTokens`) for our own CSS. It extends the stock Neutral
 * theme only for what a theme has to carry that is not a look: the icon
 * registry and the status-role defaults.
 */
import { defineTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral";
import { tokens as t, type Modal } from "./tokens";

type Pair = [string, string];
const pair = (value: Modal): Pair => [value[0], value[1]];
const ms = (value: number) => `${value}ms`;

const c = t.color;

export const theme = defineTheme({
  name: "talisman",
  extends: neutralTheme,

  typography: {
    scale: { base: t.type.scale.base, ratio: t.type.scale.ratio },
    body: { family: t.type.body.family, fallbacks: t.type.body.fallbacks },
    heading: {
      family: t.type.display.family,
      fallbacks: t.type.display.fallbacks,
    },
    code: { family: t.type.body.family, fallbacks: t.type.body.fallbacks },
  },

  motion: {
    fast: t.motion.fast,
    medium: t.motion.medium,
    slow: t.motion.slow,
    ratio: 0.75,
  },

  tokens: {
    "--color-background-body": pair(c.page),
    "--color-background-surface": pair(c.surface),
    "--color-background-card": pair(c.raised),
    "--color-background-popover": pair(c.raised),
    "--color-background-muted": pair(c.sunken),
    "--color-background-inverted": pair(c.text),
    "--color-neutral": pair(c.actionQuiet),
    "--color-track": pair(c.sunken),
    "--color-skeleton": pair(c.sunken),

    "--color-text-primary": pair(c.text),
    "--color-text-secondary": pair(c.textQuiet),
    "--color-text-disabled": pair(c.textFaint),
    "--color-text-accent": pair(c.action),
    "--color-icon-primary": pair(c.text),
    "--color-icon-secondary": pair(c.textQuiet),
    "--color-icon-disabled": pair(c.textFaint),
    "--color-icon-accent": pair(c.action),
    "--color-on-dark": c.text[1],
    "--color-on-light": c.text[0],

    "--color-accent": pair(c.action),
    "--color-on-accent": pair(c.onAction),
    "--color-accent-muted": pair(c.actionQuiet),

    "--color-border": pair(c.line),
    "--color-border-emphasized": pair(c.lineStrong),
    "--color-border-control": pair(c.lineControl),

    "--color-overlay": pair(c.scrim),
    "--color-overlay-hover": pair(c.hover),
    "--color-overlay-pressed": pair(c.pressed),
    "--color-shadow": pair(c.shadow),

    "--color-success": pair(c.success),
    "--color-text-success": pair(c.success),
    "--color-icon-success": pair(c.success),
    "--color-error": pair(c.trouble),
    "--color-on-error": pair(c.onTrouble),
    "--color-error-muted": pair(c.troubleQuiet),
    "--color-text-error": pair(c.trouble),
    "--color-icon-error": pair(c.trouble),
    "--color-border-error": pair(c.trouble),
    "--color-on-error-muted": pair(c.trouble),

    "--radius-inner": t.radius.inner,
    "--radius-element": t.radius.element,
    "--radius-container": t.radius.container,
    "--radius-page": t.radius.page,

    "--shadow-low": t.shadow.none,
    "--shadow-med": t.shadow.none,
    "--shadow-high": t.shadow.sheet,

    "--ease-standard": t.motion.easeStandard,
    "--ease-entrance": t.motion.easeStandard,
    "--ease-move": t.motion.easeStandard,
    "--ease-exit": t.motion.easeExit,

    "--size-element-sm": "32px",
    "--size-element-md": "40px",
    "--size-element-lg": t.space.target,
  },

  localTokens: {
    "--tal-shadow-color": pair(c.shadow),
    "--tal-text-faint": pair(c.textFaint),
    "--tal-fresh": pair(c.fresh),
    "--tal-on-fresh": pair(c.onFresh),
    "--tal-seal-system": pair(c.sealSystem),
    "--tal-on-seal-system": pair(c.onSealSystem),
    "--tal-seal": pair(c.seal),
    "--tal-on-seal": pair(c.onSeal),

    "--tal-display-weight": t.type.display.weight,
    "--tal-display-tracking": t.type.display.tracking,
    "--tal-reading-size": t.type.reading.size,
    "--tal-reading-weight": t.type.reading.weight,
    "--tal-reading-tracking": t.type.reading.tracking,
    "--tal-caption-size": t.type.caption.size,
    "--tal-caption-weight": t.type.caption.weight,
    "--tal-caption-tracking": t.type.caption.tracking,
    "--tal-seal-label-size": t.type.sealLabelSize,

    "--tal-radius-panel": t.radius.panel,
    "--tal-radius-sheet": t.radius.sheet,
    "--tal-radius-device": t.radius.device,

    "--tal-seal-size": t.seal.size,
    "--tal-seal-radius": t.seal.radius,
    "--tal-seal-glyph": t.seal.glyphSize,
    "--tal-seal-letter": t.seal.letterSize,
    "--tal-seal-letter-weight": t.seal.letterWeight,
    "--tal-ring-gap": t.seal.ringGap,
    "--tal-ring-width": t.seal.ringWidth,
    "--tal-dot-size": t.seal.dotSize,
    "--tal-remove-size": t.seal.removeSize,

    "--tal-shadow-lift": t.shadow.lift,
    "--tal-shadow-sheet": t.shadow.sheet,

    "--tal-press-scale": String(t.motion.pressScale),
    "--tal-lift-scale": String(t.motion.liftScale),
    "--tal-hold": ms(t.motion.holdMs),

    "--tal-grid-gap": t.space.grid,
    "--tal-panel-pad": t.space.panel,
    "--tal-lip-width": t.space.lipWidth,
    "--tal-lip-height": t.space.lipHeight,
    "--tal-stroke-width": t.space.strokeWidth,
    "--tal-stroke-length": t.space.strokeLength,
    "--tal-stroke-length-current": t.space.strokeLengthCurrent,
    "--tal-target": t.space.target,
  },

  components: {
    button: { base: { borderRadius: "var(--radius-full)" } },
  },
});

/** The modes the specimen's switcher offers. Jade (dark) is the default. */
export const MODES = [
  { id: "dark", label: "Jade" },
  { id: "light", label: "Soapstone" },
] as const;

export type Mode = (typeof MODES)[number]["id"];
