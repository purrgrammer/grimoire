/**
 * The design system's decisions. All of them, and nowhere else.
 *
 * Color, type, radius, elevation, motion and the shape of a seal are decided
 * here and read from here: `theme.ts` hands this object to Astryx (so Astryx
 * components take the look) and republishes it as `--tal-*` custom properties
 * (so our own CSS takes it), and the gesture hooks read the motion numbers
 * directly. Changing the look is an edit to this file. The one thing it
 * cannot hold is a font file: the family named here is loaded in
 * `styles/index.css`.
 *
 * THE IDEA. Stone and paste. A seal is carved in stone and pressed in
 * cinnabar paste, and what a seal says is who made this. That is the fact
 * that matters about a Nostr app, so every app here is a seal: one disc,
 * pressed with its mark. The surfaces are stone (soapstone by day, jade by
 * night), flat and quiet. Cinnabar is the one loud thing, and it is never
 * decoration: it only ever means fresh.
 *
 * THE GRAMMAR. What a shape promises, the same everywhere:
 * - A whole disc is an app, sealed by its publisher.
 * - A disc standing inside its own ring is a site: it runs on its own
 *   address, apart from everything else.
 * - A broken disc (an open, dashed outline) couldn't be verified.
 * - A cinnabar dot beside something means it is fresh.
 * - Only a held thing casts a shadow. A shadow means: this can be moved.
 * - A lip (the short pill) is an edge you can grab: sheets, cards, the Home
 *   bar. It follows the finger and lets go on distance or speed.
 * - Something that runs off the edge continues that way. No arrows.
 * - Strokes count pages; the long stroke is where you are.
 */

/** A value per color mode: `[light, dark]`. */
export type Modal = readonly [light: string, dark: string];

const SOAPSTONE = "#E7EBE4";
const JADE = "#103C32";
const INK = "#12322A";
const CINNABAR = "#D9381E";
const CINNABAR_LIT = "#F4573A";

const SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const BRICOLAGE = { family: "Bricolage Grotesque Variable", fallbacks: SANS };

export const tokens = {
  color: {
    /** The stone everything sits on. */
    page: [SOAPSTONE, JADE],
    /** Sheets and bars: the same stone, one cut lighter. */
    surface: ["#F1F4EE", "#17493D"],
    /** Widgets: a panel of stone, told from the page by tone alone. */
    raised: ["#F7F9F5", "#1B5446"],
    /** Wells: the dock, empty slots, tracks. */
    sunken: ["#D7DED3", "#0B3029"],

    text: [INK, SOAPSTONE],
    textQuiet: ["#46635A", "#A9C2B8"],
    textFaint: ["#84998F", "#5F8A7C"],

    line: ["#12322A1F", "#E7EBE424"],
    lineStrong: ["#12322A66", "#E7EBE470"],
    lineControl: ["#58756B", "#8FB0A4"],

    /** The primary action is ink on stone, not a color. */
    action: [INK, SOAPSTONE],
    onAction: [SOAPSTONE, JADE],
    actionQuiet: ["#12322A14", "#E7EBE41F"],

    /** Cinnabar. Fresh, and nothing else. */
    fresh: [CINNABAR, CINNABAR_LIT],
    onFresh: ["#FFFFFF", "#200904"],

    /** A seal: built-in views are solid ink, published apps are stone. */
    sealSystem: [INK, SOAPSTONE],
    onSealSystem: [SOAPSTONE, JADE],
    seal: ["#CBD5C8", "#24624F"],
    onSeal: [INK, SOAPSTONE],

    success: ["#1F6B4A", "#8FD9B4"],
    /** Trouble is said in words and shape; this only tints them. */
    trouble: ["#8A3B12", "#F0B48A"],
    onTrouble: ["#FFFFFF", "#2A1204"],
    troubleQuiet: ["#8A3B121A", "#F0B48A26"],

    scrim: ["#12322A59", "#051813B3"],
    hover: ["#12322A0D", "#E7EBE412"],
    pressed: ["#12322A1A", "#E7EBE424"],
    shadow: ["#12322A38", "#03120EA6"],
  },

  type: {
    /** One family for everything; size and weight do the work. */
    body: BRICOLAGE,
    display: { ...BRICOLAGE, weight: "600", tracking: "-0.02em" },
    /** The big number on a widget: large and light. */
    reading: { size: "5rem", weight: "300", tracking: "-0.05em" },
    /** Captions: kind, state. Sentence case, never capitals. */
    caption: { size: "0.8125rem", weight: "450", tracking: "0" },
    /** Body size in px and the ratio between steps of the scale. */
    scale: { base: 15, ratio: 1.22 },
    /** The name under a seal. */
    sealLabelSize: "0.75rem",
  },

  radius: {
    inner: "8px",
    element: "14px",
    container: "26px",
    page: "34px",
    /** A widget panel, and the top of a sheet. */
    panel: "30px",
    sheet: "34px",
    /** The phone frame the specimen draws scenes in. */
    device: "50px",
  },

  /** The shape of a seal and of the marks around it. */
  seal: {
    size: "58px",
    /** 50% is the disc. The system has one shape; this is it. */
    radius: "50%",
    glyphSize: "24px",
    glyphStroke: 1.6,
    letterSize: "1.375rem",
    letterWeight: "600",
    /** A site's ring: how far it stands off the disc, and its weight. */
    ringGap: "4px",
    ringWidth: "1.5px",
    /** The fresh dot. */
    dotSize: "20px",
    /** The remove control shown while editing. */
    removeSize: "24px",
  },

  /**
   * Elevation. The stone is flat: `none` everywhere except the one thing in
   * your hand (`lift`) and the sheet above the page (`sheet`).
   */
  shadow: {
    none: "none",
    lift: "0 18px 28px -6px var(--tal-shadow-color)",
    sheet: "0 -14px 44px var(--tal-shadow-color)",
  },

  motion: {
    /** Durations in ms. `fast` is a press, `medium` a settle. */
    fast: 130,
    medium: 340,
    slow: 760,
    /** Arriving and settling: quick off the mark, soft at rest. */
    easeStandard: "cubic-bezier(0.2, 0.9, 0.25, 1)",
    /** Leaving. */
    easeExit: "cubic-bezier(0.4, 0, 1, 1)",
    /** A seal under a finger is pressed into the stone; held, it lifts. */
    pressScale: 0.92,
    liftScale: 1.14,
    /** How long a hold takes to lift, in ms. */
    holdMs: 400,
    /** A hold is cancelled once the finger moves this far, in px. */
    holdSlopPx: 8,
    /** A flick dismisses past this share of the thing's height… */
    dismissDistance: 0.4,
    /** …or faster than this, in px per ms. */
    dismissVelocity: 0.5,
    /** The spring a released thing settles with (seeded by its velocity). */
    springStiffness: 260,
    springDamping: 28,
  },

  space: {
    /** Gap between seals on Home. */
    grid: "18px",
    /** Padding inside a panel. */
    panel: "20px",
    /** The lip: the short pill on every edge you can grab. */
    lipWidth: "40px",
    lipHeight: "5px",
    /** Page strokes. */
    strokeWidth: "2px",
    strokeLength: "8px",
    strokeLengthCurrent: "18px",
    /** The smallest thing a finger is asked to hit. */
    target: "44px",
  },
} as const;

export type Tokens = typeof tokens;
