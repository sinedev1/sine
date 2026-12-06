/**
 * sine design tokens, typed. Ported from the brand's tokens.json (3 Dec 2026).
 * tokens.json stays the source of truth: if it changes, change this file to match.
 */
import { Easing, Platform, type TextStyle } from "react-native";

export const color = {
  paper: "#F2ECE1",
  sand: "#E7DFD0",
  shell: "#FAF7F1",
  stone: "#C9BFAD",
  ink: "#1D1B2A",
  inkSoft: "#5B5664",
  hero: "#2E3891",
  heroDeep: "#232B73",
  /** the pastel hero field: a soft sky at the top left easing into periwinkle */
  mist: "#DCE6F8",
  periwinkle: "#C3CDF2",
  crest: "#13647D",
  crestSoft: "#CFE2E3",
  trough: "#A5392A",
  troughSoft: "#F1D5CB",
  saffron: "#E8A33A",
  lilac: "#ABA3E6",
  rose: "#EBA8B8",
  sky: "#9CC7E5",
  plum: "#6C3F6E",
  clay: "#D49A6A",
  /** the dialog scrim: ink at 40 percent */
  scrim: "rgba(29, 27, 42, 0.4)",
} as const;

export type ColorName = keyof typeof color;

/** Font family per weight. Static Bricolage Grotesque instances loaded by expo-font. */
export const font = {
  regular: "BricolageGrotesque_400Regular",
  medium: "BricolageGrotesque_500Medium",
  semibold: "BricolageGrotesque_600SemiBold",
  bold: "BricolageGrotesque_700Bold",
} as const;

export const weight = { regular: 400, medium: 500, semibold: 600, bold: 700 } as const;
type Weight = keyof typeof weight;

/** size px, line height (unitless), tracking em, weight. From tokens.json `type`. */
export const typeScale = {
  poster: { size: 240, line: 0.86, tracking: -0.045, weight: "medium" },
  displayXl: { size: 160, line: 0.88, tracking: -0.04, weight: "medium" },
  display: { size: 96, line: 0.92, tracking: -0.035, weight: "medium" },
  headline: { size: 56, line: 1.0, tracking: -0.03, weight: "medium" },
  title: { size: 36, line: 1.08, tracking: -0.02, weight: "medium" },
  subtitle: { size: 24, line: 1.2, tracking: -0.01, weight: "medium" },
  bodyL: { size: 19, line: 1.45, tracking: -0.005, weight: "regular" },
  body: { size: 16, line: 1.5, tracking: 0, weight: "regular" },
  small: { size: 14, line: 1.45, tracking: 0.005, weight: "regular" },
  label: { size: 12, line: 1.3, tracking: 0.02, weight: "medium" },
} as const satisfies Record<string, { size: number; line: number; tracking: number; weight: Weight }>;

export type TypeStep = keyof typeof typeScale;

/**
 * A text style for a step. React Native has no variable weight on static fonts,
 * so weight picks the font file. Tracking is converted from em to px.
 * `size` overrides the size (as the CSS clamps did) and keeps line and tracking ratios.
 */
export function text(step: TypeStep, o: { weight?: Weight; size?: number; tracking?: number; line?: number } = {}): TextStyle {
  const s = typeScale[step];
  const size = o.size ?? s.size;
  const w = o.weight ?? s.weight;
  return {
    fontFamily: font[w],
    fontSize: size,
    lineHeight: Math.round(size * (o.line ?? s.line)),
    letterSpacing: size * (o.tracking ?? s.tracking),
    color: color.ink,
  };
}

/** Every figure: tabular numerals so live digits do not jitter sideways. */
export const num: TextStyle = { fontVariant: ["tabular-nums"] };

/** Space, 4px base. `space[4]` is 16. */
export const space = [0, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192] as const;

export const radius = { none: 0, sm: 6, md: 12, lg: 20, xl: 28, round: 9999 } as const;

/* ------------------------------------------------------------------ depth */
/*
 * The "Flat colour" rule was changed on 5 Dec 2026: surfaces may now lift.
 * Depth is warm and soft: ink-tinted shadows at low opacity with a generous
 * radius and a slight drop, never a grey-black edge. It marks hierarchy (the
 * trader's own things, what floats over the page), not decoration.
 *
 * Performance: put a level on a view with a solid backgroundColor (iOS then
 * draws the shadow from the shape and can rasterize it) and never animate
 * shadowRadius per frame.
 */

/** The shadow colour: ink, warmed a little toward the paper so shadows read as paper shade, not grey. */
const SHADE = "#2A2230";

export type Elevation = {
  shadowColor: string;
  shadowOpacity: number;
  shadowRadius: number;
  shadowOffset: { width: number; height: number };
  /** Android */
  elevation: number;
};

/** Three levels. raised: cards on the page. floating: bars, the hero, toasts, things over content. overlay: sheets and dialogs. */
export const elevation = {
  raised: { shadowColor: SHADE, shadowOpacity: 0.07, shadowRadius: 14, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
  floating: { shadowColor: SHADE, shadowOpacity: 0.11, shadowRadius: 24, shadowOffset: { width: 0, height: 10 }, elevation: 6 },
  overlay: { shadowColor: SHADE, shadowOpacity: 0.2, shadowRadius: 40, shadowOffset: { width: 0, height: 18 }, elevation: 16 },
} as const satisfies Record<string, Elevation>;

export type ElevationLevel = keyof typeof elevation;

/** A soft shadow in a fill's own colour: under a primary button or the pastel hero, so it reads as coloured light, not a dark edge. */
export function tinted(fill: string, level: "button" | "hero" = "button"): Elevation {
  return level === "hero"
    ? { shadowColor: fill, shadowOpacity: 0.32, shadowRadius: 26, shadowOffset: { width: 0, height: 12 }, elevation: 8 }
    : { shadowColor: fill, shadowOpacity: 0.3, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 4 };
}

/** A bar docked to the bottom edge (tab bar, composer): the shadow falls upward onto the content. */
export const dockShadow: Elevation = { shadowColor: SHADE, shadowOpacity: 0.07, shadowRadius: 18, shadowOffset: { width: 0, height: -4 }, elevation: 8 };

/**
 * Named surface gradients, from the palette only. `from` is the top (or the
 * start of the angle), `to` the bottom. Button tops are the fill lifted a
 * few percent toward the light, so text contrast stays as it was.
 */
export type GradientSpec = { from: string; to: string; fromOpacity?: number; toOpacity?: number; angle?: "down" | "diagonal" };

export const gradient = {
  /** the pastel hero field (account value): mist to periwinkle, ink text on it */
  hero: { from: color.mist, to: color.periwinkle, angle: "diagonal" },
  /** a page that deepens from shell at the top to paper */
  paper: { from: color.shell, to: color.paper, angle: "down" },
  /** soft tints for a crest or trough moment */
  crestSoft: { from: color.crestSoft, to: color.shell, angle: "diagonal" },
  troughSoft: { from: color.troughSoft, to: color.shell, angle: "diagonal" },
  /** primary buttons */
  buttonHero: { from: "#3A45A0", to: color.hero, angle: "down" },
  buttonCrest: { from: "#1A6F89", to: color.crest, angle: "down" },
  buttonTrough: { from: "#B04232", to: color.trough, angle: "down" },
  /** the user's chat bubble */
  ink: { from: "#2C2A3B", to: color.ink, angle: "down" },
} as const satisfies Record<string, GradientSpec>;

/**
 * Text on the pastel hero: ink, and a quieter violet ink for labels. Ink is
 * 13.5:1 on mist and 10.7:1 on periwinkle; soft is 7.2:1 and 5.8:1. The
 * drifting wave is indigo at low opacity. `shadow` tints the hero's lift.
 */
export const onHero = { text: color.ink, soft: "#4A4560", wave: color.hero, shadow: "#7D89CF" } as const;

export const line = { hairline: 1, rule: 2, icon: 2.25, waveFine: 1.5, wave: 3, waveBold: 8 } as const;

export const duration = { instant: 120, quick: 200, base: 320, slow: 640, tide: 1200, period: 4000 } as const;

/** Sine eases only. No bounce, no spring. */
export const ease = {
  /** easeInOutSine. Anything that moves and stops. */
  swell: Easing.bezier(0.37, 0, 0.63, 1),
  /** easeOutSine. Things arriving. */
  rise: Easing.bezier(0.61, 1, 0.88, 1),
  /** easeInSine. Things leaving. */
  fall: Easing.bezier(0.12, 0, 0.39, 0),
  /** Only a wave travelling at constant speed. */
  linear: Easing.linear,
} as const;

/** Minimum touch target, points. */
export const TOUCH = 44;

/** Native driver is unavailable on web for some props; Animated falls back quietly. */
export const nativeDriver = Platform.OS !== "web";

/** Tabular numerals for react-native-svg text: a prop on native, CSS on web. */
export const svgTnum: object =
  Platform.OS === "web" ? { style: { fontVariantNumeric: "tabular-nums" } } : { fontFeatureSettings: "'tnum'" };
