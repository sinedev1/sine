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

export const radius = { none: 0, sm: 6, md: 12, lg: 20, round: 9999 } as const;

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
