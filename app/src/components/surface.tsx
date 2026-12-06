/**
 * Depth: the raised surface, the gradient fill, the pastel hero field and the
 * drifting wave. The design's "Flat colour" rule became "allow depth" on
 * 5 Dec 2026; these keep depth to a few named levels and gradients from the
 * palette (theme/tokens: elevation, gradient), so it reads as one system.
 *
 * - Surface / Card: a solid fill, a radius and one elevation level. The
 *   shadow sits on the view with the solid fill, so iOS draws it from the
 *   shape and rasterizes it cheaply.
 * - GradientFill: a linear or radial gradient drawn with react-native-svg,
 *   absolutely filling its parent (clipped to the parent's radius).
 * - WaveDrift: parallel true sines (brand/wave) that travel at constant
 *   speed, one period per `period` ms, on the UI thread. Still with reduced
 *   motion and while the screen is not focused.
 * - HeroField: the pastel blue gradient with the drifting wave behind its content.
 */
import { useEffect, useId, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import { useIsFocused } from "expo-router";
import { parallelWaves } from "../brand/wave";
import { PressableScale, sine } from "../lib/motion";
import { color as C, duration, elevation, gradient as G, line, onHero, radius, space, tinted, type ElevationLevel, type GradientSpec } from "../theme/tokens";

/** The web focus ring (as primitives' `ring`; kept here so primitives can import this file). */
const ring = (focused?: boolean): ViewStyle =>
  Platform.OS === "web" && focused ? ({ outlineStyle: "solid", outlineWidth: 3, outlineColor: C.hero, outlineOffset: 3 } as ViewStyle) : {};

/* ------------------------------------------------------------------ gradient */

/**
 * A gradient that fills its parent. Linear: top to bottom ("down") or top
 * left to bottom right ("diagonal"). `radial` draws a soft light from a point
 * instead (from colour at the centre to `to` at the rim). Clipped to `radius`.
 */
export function GradientFill({ spec, radial, radius: r = 0 }: { spec: GradientSpec; radial?: { cx: number; cy: number; r: number }; radius?: number }) {
  // one id per instance: on web a duplicate id can resolve to a hidden screen's copy
  const id = `g${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const diag = spec.angle === "diagonal";
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: r, overflow: "hidden" }]}>
      <Svg width="100%" height="100%">
        <Defs>
          {radial ? (
            <RadialGradient id={id} cx={radial.cx} cy={radial.cy} rx={radial.r} ry={radial.r} fx={radial.cx} fy={radial.cy} gradientUnits="objectBoundingBox">
              <Stop offset="0" stopColor={spec.from} stopOpacity={spec.fromOpacity ?? 1} />
              <Stop offset="1" stopColor={spec.to} stopOpacity={spec.toOpacity ?? 1} />
            </RadialGradient>
          ) : (
            <LinearGradient id={id} x1="0" y1="0" x2={diag ? "1" : "0"} y2="1">
              <Stop offset="0" stopColor={spec.from} stopOpacity={spec.fromOpacity ?? 1} />
              <Stop offset="1" stopColor={spec.to} stopOpacity={spec.toOpacity ?? 1} />
            </LinearGradient>
          )}
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/* ------------------------------------------------------------------ surfaces */

/**
 * A surface that lifts off the page: a solid fill (shell by default), a
 * radius (20) and one elevation level (raised). `gradient` lays a gradient
 * over the fill; `level={null}` keeps it flat.
 */
export function Surface({
  level = "raised",
  fill = C.shell,
  gradient,
  radius: r = radius.lg,
  style,
  children,
  testID,
  accessibilityLabel,
}: {
  level?: ElevationLevel | null;
  fill?: string;
  gradient?: GradientSpec;
  radius?: number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  testID?: string;
  accessibilityLabel?: string;
}) {
  return (
    <View testID={testID} accessibilityLabel={accessibilityLabel} style={[{ backgroundColor: fill, borderRadius: r }, level ? elevation[level] : null, style]}>
      {gradient && <GradientFill spec={gradient} radius={r} />}
      {children}
    </View>
  );
}

/**
 * A raised shell card that groups the trader's own rows (positions, history,
 * figures). Rows inside keep their sand hairline, inset by the card's padding,
 * so the card does the grouping and no rule runs edge to edge.
 */
export function Card({ children, style, testID, level = "raised" }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string; level?: ElevationLevel | null }) {
  return (
    <Surface testID={testID} level={level} style={[{ paddingHorizontal: space[4] }, style]}>
      {children}
    </Surface>
  );
}

/* ------------------------------------------------------------------ the drifting wave */

/**
 * Parallel true sines that travel left at constant speed, one wavelength per
 * `period` ms (the brand's 4000ms by default), linear. The drawing is one
 * period wider than the box and slides by exactly one period, so the loop has
 * no seam. Runs on the UI thread; holds still with reduced motion and while
 * its screen is not focused (it picks up where it stopped).
 */
export function WaveDrift({
  width,
  height,
  lines = 3,
  amplitude,
  wavelength,
  gap = 14,
  phaseStep = Math.PI / 6,
  stroke = C.ink,
  opacity = 1,
  strokeWidth = line.waveFine,
  period = duration.period,
  centre = 0.5,
  style,
}: {
  width: number;
  height: number;
  lines?: number;
  amplitude: number;
  wavelength: number;
  gap?: number;
  phaseStep?: number;
  stroke?: string;
  opacity?: number;
  strokeWidth?: number;
  period?: number;
  /** where the middle line sits, as a fraction of the height */
  centre?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  const focused = useIsFocused();
  const x = useSharedValue(0);
  const run = !reduced && focused && width > 0 && wavelength > 0;
  useEffect(() => {
    if (!run) {
      cancelAnimation(x);
      return;
    }
    // finish the period it was in, then loop whole periods (0 and -wavelength draw the same)
    const left = Math.max(0, Math.min(1, 1 + x.value / wavelength));
    x.value = withSequence(
      withTiming(-wavelength, { duration: Math.max(1, left * period), easing: sine.linear }),
      withRepeat(withSequence(withTiming(0, { duration: 0 }), withTiming(-wavelength, { duration: period, easing: sine.linear })), -1, false),
    );
    return () => cancelAnimation(x);
  }, [run, wavelength, period, x]);
  const anim = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  if (width <= 0 || height <= 0) return null;
  const w = width + wavelength;
  const paths = parallelWaves({ x0: 0, x1: w, y: height * centre, amplitude, wavelength, count: lines, gap, phaseStep });
  return (
    <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" style={[{ position: "absolute", left: 0, top: 0, width, height, overflow: "hidden" }, style]}>
      <Animated.View style={[{ width: w, height }, anim]}>
        <Svg width={w} height={height}>
          {paths.map((d, i) => (
            <Path key={i} d={d} fill="none" stroke={stroke} strokeOpacity={opacity} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </Svg>
      </Animated.View>
    </View>
  );
}

/* ------------------------------------------------------------------ the hero */

/**
 * The one hero moment on a screen: the pastel gradient (mist to periwinkle), a soft light in the
 * top right, and three faint indigo sines drifting along the lower third,
 * clear of the figure. Radius 24. Lifts with a light periwinkle-tinted shadow held close to the card; with `onPress` the whole field
 * is a button and the shadow sinks as it is pressed. Text on it uses
 * `onHero` (ink, or a quieter violet ink for labels).
 */
export function HeroField({
  children,
  onPress,
  accessibilityHint,
  accessibilityLabel,
  testID,
  style,
}: {
  children: ReactNode;
  onPress?: () => void;
  accessibilityHint?: string;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const [box, setBox] = useState({ w: 0, h: 0 });
  const lift = tinted(onHero.shadow, "hero");
  const shape: ViewStyle = { borderRadius: radius.hero, backgroundColor: C.periwinkle, padding: space[5] };
  const back = (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { borderRadius: radius.hero, overflow: "hidden" }]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setBox((b) => (b.w === width && b.h === height ? b : { w: width, h: height }));
      }}
    >
      <GradientFill spec={G.hero} />
      <GradientFill spec={{ from: C.shell, to: C.mist, fromOpacity: 0.55, toOpacity: 0 }} radial={{ cx: 0.92, cy: 0.05, r: 0.75 }} />
      {/* the waves keep to the lower third, faint, so they never run behind the figure */}
      <WaveDrift
        width={box.w}
        height={box.h}
        lines={3}
        amplitude={6}
        wavelength={Math.max(160, box.w * 0.6)}
        gap={Math.min(10, box.h * 0.06)}
        stroke={onHero.wave}
        opacity={0.09}
        centre={0.86}
      />
    </View>
  );
  if (!onPress) {
    return (
      <View testID={testID} style={[shape, lift, style]}>
        {back}
        {children}
      </View>
    );
  }
  return (
    <PressableScale
      testID={testID}
      onPress={onPress}
      scaleTo={0.985}
      lift={lift}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      style={(st) => [shape, ring(st.focused), style]}
    >
      {back}
      {children}
    </PressableScale>
  );
}
