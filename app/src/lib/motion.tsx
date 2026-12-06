/**
 * The one motion system. Everything that moves in the app goes through here,
 * so the whole app moves the same way. The rules are the design template's:
 *
 * - Sine eases only: swell for things that move and stop, rise for arrivals,
 *   fall for exits, linear only for continuous loops. Nothing bounces, springs,
 *   overshoots or snaps.
 * - Durations from the tokens: instant 120 (press in), quick 200 (press out,
 *   colour), base 320 (toggles, selection, scrim, swaps), slow 640 (arrivals:
 *   content, toasts, dialogs, sheets), settle 400 (figures).
 * - Arrivals rise 12px and fade; small things rise 4px.
 * - Reduced motion: nothing moves; fades and colour are instant.
 *
 * Built on react-native-reanimated shared values, so it all runs on the UI
 * thread with no re-render per frame. Entrances run once, on mount: data
 * polls re-render without replaying them.
 *
 * Haptics live here too, with one rule: a tick marks a choice or a commitment
 * (a pill, a key, a toggle, a button that does something), never plain
 * navigation (a row, a back arrow).
 */
import { forwardRef, useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import {
  Platform,
  Pressable,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PressableProps,
  type PressableStateCallbackType,
  type StyleProp,
  type TextProps,
  type TextStyle,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import * as Haptics from "expo-haptics";
import Animated, {
  Easing,
  interpolate,
  interpolateColor,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { color as C, duration, num, radius, space, type Elevation } from "../theme/tokens";

/* ------------------------------------------------------------------ the rules */

/** Reanimated copies of the sine eases (the tokens hold React Native's, for Animated and navigation). */
export const sine = {
  swell: Easing.bezier(0.37, 0, 0.63, 1),
  rise: Easing.bezier(0.61, 1, 0.88, 1),
  fall: Easing.bezier(0.12, 0, 0.39, 0),
  linear: Easing.linear,
} as const;

/** Figures settle over 400ms (the template's `--sine-duration-settle`). */
export const SETTLE = 400;
/** How far arrivals rise: 12px, small things 4px. */
export const LIFT = 12;
export const LIFT_SM = 4;
/** One step of a stagger, and the most steps that are waited for (so a long list never feels slow). */
export const STAGGER = 50;
export const STAGGER_MAX = 8;

/** Timing configs by role, so callers never write a raw duration. */
export const motion = {
  pressIn: { duration: duration.instant, easing: sine.swell },
  pressOut: { duration: duration.quick, easing: sine.swell },
  colour: { duration: duration.quick, easing: sine.swell },
  select: { duration: duration.base, easing: sine.swell },
  arrive: { duration: duration.slow, easing: sine.rise },
  arriveSm: { duration: duration.quick, easing: sine.rise },
  fade: { duration: duration.base, easing: sine.rise },
  leave: { duration: duration.base, easing: sine.fall },
  settle: { duration: SETTLE, easing: sine.rise },
} as const;

/* ------------------------------------------------------------------ haptics */

const native = Platform.OS === "ios" || Platform.OS === "android";
const quiet = () => {};

/** Fire-and-forget haptics. Silent on web. */
export const haptic = {
  /** a key, a pill, a tab: the lightest tick */
  selection: () => (native ? Haptics.selectionAsync().catch(quiet) : undefined),
  light: () => (native ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(quiet) : undefined),
  medium: () => (native ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(quiet) : undefined),
  success: () => (native ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(quiet) : undefined),
  warning: () => (native ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(quiet) : undefined),
  error: () => (native ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(quiet) : undefined),
};
export type HapticKind = keyof typeof haptic;

/* ------------------------------------------------------------------ press */

type PressState = PressableStateCallbackType & { hovered?: boolean; focused?: boolean };

const APressable = Animated.createAnimatedComponent(Pressable);
const web = Platform.OS === "web";

/** "#7D89CF" → "125, 137, 207" (also #rgb); anything else reads as black. */
function rgbOf(hex: string): string {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
  const v = parseInt(full, 16);
  return Number.isFinite(v) && full.length === 6 ? `${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}` : "0, 0, 0";
}

/**
 * A Pressable that dips a little while pressed: down over 120ms, back over
 * 200ms, both with the swell ease, never past 1. Same props as Pressable,
 * including the style and children functions. With reduced motion it only
 * dims (when `dim` is set) and does not scale.
 */
export const PressableScale = forwardRef<
  ComponentRef<typeof Pressable>,
  Omit<PressableProps, "style" | "children"> & {
    style?: StyleProp<ViewStyle> | ((s: PressState) => StyleProp<ViewStyle>);
    children?: ReactNode | ((s: PressState) => ReactNode);
    /** how far it dips; 1 turns the dip off */
    scaleTo?: number;
    /** also fade a little while pressed (rows) */
    dim?: boolean;
    haptic?: HapticKind;
    /**
     * A shadow that sinks while pressed: it tightens and fades a little with
     * the dip (opacity and offset only, never the blur radius), so the
     * surface reads as pressed into the page. Needs a solid backgroundColor.
     */
    lift?: Elevation;
  }
>(function PressableScale({ style, children, scaleTo = 0.97, dim, haptic: kind, lift, onPress, onPressIn, onPressOut, onHoverIn, onHoverOut, onFocus, onBlur, ...rest }, ref) {
  const reduced = useReducedMotion();
  const [st, setSt] = useState<PressState>({ pressed: false, hovered: false, focused: false });
  const p = useSharedValue(0);
  const to = reduced ? 1 : scaleTo;
  // on the web the whole shadow is one box-shadow string (react-native-web would turn an animated
  // shadowOpacity/shadowOffset alone into a black, unblurred slab); native animates opacity and offset only
  const webRgb = lift && web ? rgbOf(lift.shadowColor) : null;
  const anim = useAnimatedStyle(() => {
    const base = {
      transform: [{ scale: 1 - (1 - to) * p.value }],
      opacity: dim ? 1 - 0.3 * p.value : 1,
    };
    if (!lift) return base;
    const opacity = lift.shadowOpacity * (1 - 0.5 * p.value);
    const y = lift.shadowOffset.height * (1 - 0.6 * p.value);
    if (webRgb) return { ...base, boxShadow: `0px ${y.toFixed(2)}px ${lift.shadowRadius}px rgba(${webRgb}, ${opacity.toFixed(3)})` };
    return { ...base, shadowOpacity: opacity, shadowOffset: { width: 0, height: y } };
  });
  const set = (k: keyof PressState, v: boolean) => setSt((s) => (s[k] === v ? s : { ...s, [k]: v }));
  const resolved = typeof style === "function" ? style(st) : style;
  return (
    <APressable
      ref={ref}
      {...rest}
      onPress={(e: GestureResponderEvent) => {
        if (kind) haptic[kind]();
        onPress?.(e);
      }}
      onPressIn={(e) => {
        set("pressed", true);
        p.value = withTiming(1, motion.pressIn);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        set("pressed", false);
        p.value = withTiming(0, motion.pressOut);
        onPressOut?.(e);
      }}
      onHoverIn={(e) => {
        set("hovered", true);
        onHoverIn?.(e);
      }}
      onHoverOut={(e) => {
        set("hovered", false);
        onHoverOut?.(e);
      }}
      onFocus={(e) => {
        set("focused", true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        set("focused", false);
        onBlur?.(e);
      }}
      style={[lift && !web ? { shadowColor: lift.shadowColor, shadowRadius: lift.shadowRadius, elevation: lift.elevation } : null, resolved, anim]}
    >
      {typeof children === "function" ? children(st) : children}
    </APressable>
  );
});

/* ------------------------------------------------------------------ arrivals */

/**
 * An arrival on mount: fade in and rise `lift` px, after `index` stagger
 * steps (capped) plus `delay`. Runs once per mount, so a re-render with new
 * data does nothing. Hand-rolled on shared values rather than Reanimated's
 * layout animations, which on web leave the element absolutely positioned.
 */
export function useArrive({ index = 0, delay = 0, lift = LIFT, ms = duration.slow, enabled = true }: { index?: number; delay?: number; lift?: number; ms?: number; enabled?: boolean } = {}) {
  const reduced = useReducedMotion();
  const still = reduced || !enabled;
  const v = useSharedValue(still ? 1 : 0);
  const wait = Math.min(Math.max(0, index), STAGGER_MAX) * STAGGER + delay;
  useEffect(() => {
    if (still) return;
    v.value = withDelay(wait, withTiming(1, { duration: ms, easing: sine.rise }));
    // mount only: later changes of the wait or length must not replay it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return useAnimatedStyle(() => ({
    opacity: v.value,
    transform: [{ translateY: (1 - v.value) * lift }],
  }));
}

/**
 * Content arriving: a header, a hero figure, a section, a row. Fades in and
 * rises 12px over 640ms with the rise ease; `index` staggers siblings 50ms
 * apart (at most 8 steps). `small` is for chips and lines: 4px over 200ms.
 * `enabled={false}` renders it in place (a message that was already there).
 */
export function Arrive({
  index,
  delay,
  small,
  lift,
  ms,
  enabled,
  children,
  style,
  testID,
}: {
  index?: number;
  delay?: number;
  small?: boolean;
  lift?: number;
  ms?: number;
  enabled?: boolean;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const anim = useArrive({ index, delay, enabled, lift: lift ?? (small ? LIFT_SM : LIFT), ms: ms ?? (small ? duration.quick : duration.slow) });
  return (
    <Animated.View testID={testID} style={[style, anim]}>
      {children}
    </Animated.View>
  );
}

/* ------------------------------------------------------------------ swaps and fades */

/**
 * The same block with new content (a sort, a timeframe): when `swapKey`
 * changes the block fades back up from faint over 320ms. Nothing remounts, so
 * rows inside do not replay their arrivals.
 */
export function CrossFade({ swapKey, children, style }: { swapKey: unknown; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const v = useSharedValue(1);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reduced) return;
    v.value = withSequence(withTiming(0.25, { duration: 0 }), withTiming(1, motion.fade));
  }, [swapKey, reduced, v]);
  const anim = useAnimatedStyle(() => ({ opacity: v.value }));
  return <Animated.View style={[style, anim]}>{children}</Animated.View>;
}

/** A block whose opacity eases to `opacity` (320ms, swell): old content dimmed while new content loads. */
export function FadeTo({ opacity, children, style }: { opacity: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const v = useSharedValue(opacity);
  useEffect(() => {
    v.value = reduced ? opacity : withTiming(opacity, motion.select);
  }, [opacity, reduced, v]);
  const anim = useAnimatedStyle(() => ({ opacity: v.value }));
  return <Animated.View style={[style, anim]}>{children}</Animated.View>;
}

/** 0 or 1, eased: a toggle's knob, a chosen pill's fill, a focused tab icon. 320ms swell by default. */
export function useProgress(on: boolean, config: { duration: number; easing: typeof sine.swell } = motion.select): SharedValue<number> {
  const reduced = useReducedMotion();
  const v = useSharedValue(on ? 1 : 0);
  useEffect(() => {
    v.value = reduced ? (on ? 1 : 0) : withTiming(on ? 1 : 0, config);
    // the config is a constant from `motion`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, reduced, v]);
  return v;
}

/* ------------------------------------------------------------------ selection */

type Box = { x: number; w: number };

/**
 * A selection indicator that slides between segments (sort pills, timeframe
 * pills, Long and Short) over 320ms with the swell ease, instead of jumping.
 * The segments measure themselves with `measure(key)`; the indicator is drawn
 * absolutely in the same row. `x` and `w` are shared, so a label can ease its
 * colour as the indicator passes under it (see `SlidingLabel`).
 */
export function useSlidingSelection(value: string | number) {
  const reduced = useReducedMotion();
  const [boxes, setBoxes] = useState<Record<string, Box>>({});
  const x = useSharedValue(0);
  const w = useSharedValue(0);
  const placed = useRef(false);
  const box = boxes[String(value)];
  useEffect(() => {
    if (!box) return;
    if (!placed.current || reduced) {
      // the first placement sits where it is, never slid in from the edge
      placed.current = true;
      x.value = box.x;
      w.value = box.w;
      return;
    }
    if (x.value === box.x && w.value === box.w) return;
    x.value = withTiming(box.x, motion.select);
    w.value = withTiming(box.w, motion.select);
  }, [box, reduced, x, w]);
  const current = useRef(String(value));
  useEffect(() => {
    current.current = String(value);
  }, [value]);
  const measure = useCallback(
    (k: string | number) => (e: LayoutChangeEvent) => {
      const { x: bx, width } = e.nativeEvent.layout;
      const id = String(k);
      if (!placed.current && id === current.current) {
        // place the fill in the same frame the row is measured, so it never flickers in
        placed.current = true;
        x.set(bx);
        w.set(width);
      }
      setBoxes((b) => (b[id]?.x === bx && b[id]?.w === width ? b : { ...b, [id]: { x: bx, w: width } }));
    },
    [x, w],
  );
  const indicator = useAnimatedStyle(() => ({ width: w.value, transform: [{ translateX: x.value }] }));
  return { measure, indicator, ready: !!box, boxes, x, w };
}

/**
 * A segment's label whose colour follows the sliding indicator: `on` while
 * the indicator sits under it, `off` elsewhere, eased in between, so the
 * words never flash before the fill arrives.
 */
export function SlidingLabel({
  x,
  w,
  box,
  selected,
  on,
  off,
  style,
  children,
  ...rest
}: TextProps & { x: SharedValue<number>; w: SharedValue<number>; box: Box | null; selected: boolean; on: string; off: string; style?: StyleProp<TextStyle> }) {
  const measured = !!box;
  const bx = box?.x ?? 0;
  const bw = Math.max(1, box?.w ?? 1);
  const anim = useAnimatedStyle(() => {
    // until the row is measured and the fill placed, plain chosen or not
    if (!measured || w.value === 0) return { color: selected ? on : off };
    const centre = x.value + w.value / 2;
    const k = Math.max(0, 1 - Math.abs(centre - (bx + bw / 2)) / bw);
    return { color: interpolateColor(k, [0, 1], [off, on]) };
  });
  return (
    <Animated.Text {...rest} style={[style, anim]}>
      {children}
    </Animated.Text>
  );
}

/* ------------------------------------------------------------------ live figures */

/**
 * Text for a live figure that settles when it changes: a rise tints it teal,
 * a fall red, over 120ms, then it settles back to its own colour over 400ms
 * with the rise ease. Only changes of `value` count, so a re-render with the
 * same price does nothing. With reduced motion the figure just changes.
 */
export function SettleText({
  value,
  base = C.ink,
  up = C.crest,
  down = C.trough,
  style,
  children,
  ...rest
}: TextProps & { value: number | null; base?: string; /** the tint for a rise (light tints on the indigo hero) */ up?: string; down?: string; style?: StyleProp<TextStyle> }) {
  const reduced = useReducedMotion();
  const prev = useRef(value);
  const p = useSharedValue(0);
  const dir = useSharedValue(0);
  useEffect(() => {
    const was = prev.current;
    prev.current = value;
    if (reduced || was === null || value === null || was === value) return;
    dir.value = value > was ? 1 : -1;
    p.value = withSequence(withTiming(1, { duration: duration.instant, easing: sine.swell }), withTiming(0, motion.settle));
  }, [value, reduced, p, dir]);
  const anim = useAnimatedStyle(() => ({
    color: interpolateColor(p.value, [0, 1], [base, dir.value >= 0 ? up : down]),
  }));
  return (
    // a live figure: tabular numerals by default, so digits never shift as it updates
    <Animated.Text {...rest} style={[num, style, anim]}>
      {children}
    </Animated.Text>
  );
}

/**
 * A soft tint behind a live figure that is already in its own colour (a
 * result in teal or red): when `value` changes the background washes to
 * crestSoft on a rise or troughSoft on a fall over 120ms and settles back to
 * clear over 400ms. Same rules as SettleText; still with reduced motion.
 */
export function FlashBack({ value, children, style }: { value: number | null; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const prev = useRef(value);
  const p = useSharedValue(0);
  const dir = useSharedValue(0);
  useEffect(() => {
    const was = prev.current;
    prev.current = value;
    if (reduced || was === null || value === null || was === value) return;
    dir.value = value > was ? 1 : -1;
    p.value = withSequence(withTiming(1, { duration: duration.instant, easing: sine.swell }), withTiming(0, motion.settle));
  }, [value, reduced, p, dir]);
  const anim = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(p.value, [0, 1], ["rgba(250, 247, 241, 0)", dir.value >= 0 ? C.crestSoft : C.troughSoft]),
  }));
  return <Animated.View style={[{ borderRadius: radius.round, paddingHorizontal: 6, marginHorizontal: -6, paddingVertical: 2, marginVertical: -2 }, style, anim]}>{children}</Animated.View>;
}

/**
 * A raised surface arriving: it rises and fades like `Arrive`, and its shadow
 * starts a little longer and lighter, as if held above the page, then settles
 * to `level` as it lands (opacity and offset only). Put the fill and radius in
 * `style`; `enabled={false}` renders it at rest.
 */
export function SettleIn({
  level,
  enabled = true,
  index = 0,
  delay = 0,
  lift = LIFT,
  style,
  children,
  ...rest
}: Omit<ViewProps, "style" | "children"> & {
  level: Elevation;
  enabled?: boolean;
  index?: number;
  delay?: number;
  lift?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const still = reduced || !enabled;
  const v = useSharedValue(still ? 1 : 0);
  const wait = Math.min(Math.max(0, index), STAGGER_MAX) * STAGGER + delay;
  useEffect(() => {
    if (still) return;
    v.value = withDelay(wait, withTiming(1, motion.arrive));
    // mount only, as useArrive
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // the web gets the whole shadow as one box-shadow string, as in PressableScale
  const webRgb = web ? rgbOf(level.shadowColor) : null;
  const anim = useAnimatedStyle(() => {
    const opacity = level.shadowOpacity * (0.5 + 0.5 * v.value);
    const y = level.shadowOffset.height * (2 - v.value);
    const base = { opacity: v.value, transform: [{ translateY: (1 - v.value) * lift }] };
    if (webRgb) return { ...base, boxShadow: `0px ${y.toFixed(2)}px ${level.shadowRadius}px rgba(${webRgb}, ${opacity.toFixed(3)})` };
    return { ...base, shadowOpacity: opacity, shadowOffset: { width: 0, height: y } };
  });
  return (
    <Animated.View {...rest} style={[web ? null : { shadowColor: level.shadowColor, shadowRadius: level.shadowRadius, elevation: level.elevation }, style, anim]}>
      {children}
    </Animated.View>
  );
}

/* ------------------------------------------------------------------ nudge */

/**
 * "That will not work": a gentle sideways nudge, two sine cycles of 4px that
 * fade out over 320ms. No hard shake. With reduced motion it does nothing
 * (the haptic and the sentence carry it). Returns the style and the trigger.
 */
export function useNudge() {
  const reduced = useReducedMotion();
  const t = useSharedValue(1);
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: Math.sin(t.value * Math.PI * 4) * LIFT_SM * (1 - t.value) }],
  }));
  const nudge = useCallback(() => {
    if (reduced) return;
    t.set(withSequence(withTiming(0, { duration: 0 }), withTiming(1, { duration: duration.base, easing: sine.swell })));
  }, [reduced, t]);
  return { style, nudge };
}

/* ------------------------------------------------------------------ scroll */

/**
 * A hairline under a header that fades in once the content scrolls under it.
 * Spread `scrollProps` on an Animated.ScrollView; put `hairline` on a 1px view.
 */
export function useScrollHairline() {
  const y = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    y.value = e.contentOffset.y;
  });
  const hairline = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [0, 16], [0, 1], "clamp") }));
  return { scrollProps: { onScroll, scrollEventThrottle: 16 }, hairline };
}

/** The 1px sand rule under a header, faded in by `useScrollHairline`. */
export function ScrollHairline({ style }: { style: ReturnType<typeof useScrollHairline>["hairline"] }) {
  return <Animated.View pointerEvents="none" style={[{ height: 1, backgroundColor: C.sand }, style]} />;
}

/* ------------------------------------------------------------------ loading */

/** One sand block that breathes slowly while data loads: a sine pulse, 1200ms each way. Still with reduced motion. */
export function Skeleton({ width, height, round, style }: { width: number | `${number}%`; height: number; round?: boolean; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const o = useSharedValue(1);
  useEffect(() => {
    if (reduced) return;
    o.value = withRepeat(withTiming(0.5, { duration: duration.tide, easing: sine.swell }), -1, true);
  }, [reduced, o]);
  const anim = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View style={[{ width, height, borderRadius: round ? radius.round : radius.sm, backgroundColor: C.sand }, anim, style]} />;
}

/** Placeholder list rows: a disc, two lines, a figure on the right. */
export function RowsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <View accessibilityLabel="Loading" accessibilityLiveRegion="polite">
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={{ minHeight: 68, flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[3], borderTopWidth: i ? 1 : 0, borderTopColor: C.sand }}>
          <Skeleton width={40} height={40} round />
          <View style={{ flex: 1, gap: space[2] }}>
            <Skeleton width={64} height={14} />
            <Skeleton width={120} height={12} />
          </View>
          <View style={{ alignItems: "flex-end", gap: space[2] }}>
            <Skeleton width={80} height={14} />
            <Skeleton width={48} height={12} />
          </View>
        </View>
      ))}
    </View>
  );
}
