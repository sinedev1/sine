/**
 * Motion and touch feedback, in one place: haptics, a pressable that dips when
 * pressed, staggered entrances, a number that flashes teal or red when it
 * moves, and the skeleton shimmer for loading. Built on react-native-reanimated
 * (in Expo Go), so animations run on the UI thread. Reanimated follows the OS
 * reduced-motion setting by default (ReduceMotion.System): with it on, these
 * jump to their end state.
 */
import { forwardRef, useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import {
  Platform,
  Pressable,
  View,
  type GestureResponderEvent,
  type PressableProps,
  type PressableStateCallbackType,
  type StyleProp,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import * as Haptics from "expo-haptics";
import Animated, {
  Easing,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { color as C, radius, space } from "../theme/tokens";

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

/* ------------------------------------------------------------------ pressable */

type PressState = PressableStateCallbackType & { hovered?: boolean; focused?: boolean };

const APressable = Animated.createAnimatedComponent(Pressable);
/** the sine eases: swell for things that move and stop, arrive for things arriving */
const ease = Easing.bezier(0.37, 0, 0.63, 1);
const arrive = Easing.bezier(0.22, 1, 0.36, 1);

/**
 * A Pressable that dips (scale, and optionally opacity) while pressed and can
 * tick a haptic on press. Same props as Pressable, including the style and
 * children functions; the press state is tracked here so the animated style
 * can sit beside the caller's.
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
  }
>(function PressableScale({ style, children, scaleTo = 0.96, dim, haptic: kind, onPress, onPressIn, onPressOut, onHoverIn, onHoverOut, onFocus, onBlur, ...rest }, ref) {
  const [st, setSt] = useState<PressState>({ pressed: false, hovered: false, focused: false });
  const p = useSharedValue(0);
  const anim = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - (1 - scaleTo) * p.value }],
    opacity: dim ? 1 - 0.35 * p.value : 1,
  }));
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
        p.value = withTiming(1, { duration: 90, easing: ease });
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        set("pressed", false);
        p.value = withTiming(0, { duration: 220, easing: ease });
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
      style={[resolved, anim]}
    >
      {typeof children === "function" ? children(st) : children}
    </APressable>
  );
});

/* ------------------------------------------------------------------ entrances */

/**
 * An entrance on mount: fade in, rise `rise` px and grow from `from` scale,
 * after `delay` ms. Hand-rolled on shared values rather than Reanimated's
 * layout animations, which on web leave the element absolutely positioned.
 */
export function useEntrance({ delay = 0, ms = 380, rise = 12, from = 1 }: { delay?: number; ms?: number; rise?: number; from?: number } = {}) {
  const v = useSharedValue(0);
  useEffect(() => {
    v.value = withDelay(delay, withTiming(1, { duration: ms, easing: arrive }));
  }, [v, delay, ms]);
  return useAnimatedStyle(() => ({
    opacity: v.value,
    transform: [{ translateY: (1 - v.value) * rise }, { scale: from + (1 - from) * v.value }],
  }));
}

/** Rows and cards rise 12px and fade in, one after another (index × 45ms, capped). */
export function Enter({ index = 0, children, style }: { index?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const anim = useEntrance({ delay: Math.min(index, 8) * 45 });
  return <Animated.View style={[style, anim]}>{children}</Animated.View>;
}

/** A plain fade in, for a block that replaces another (a chart after a timeframe change). Key it to replay. */
export function FadeInView({ children, style, ms = 260, rise = 0, from = 1, delay = 0 }: { children: ReactNode; style?: StyleProp<ViewStyle>; ms?: number; rise?: number; from?: number; delay?: number }) {
  const anim = useEntrance({ ms, rise, from, delay });
  return <Animated.View style={[style, anim]}>{children}</Animated.View>;
}

/* ------------------------------------------------------------------ live numbers */

/**
 * Text for a live figure: when `value` rises it flashes teal, when it falls
 * red, then settles back to its colour. Only changes of `value` animate, so a
 * re-render with the same price does nothing.
 */
export function FlashText({ value, base = C.ink, style, children, ...rest }: TextProps & { value: number | null; base?: string; style?: StyleProp<TextStyle> }) {
  const prev = useRef(value);
  const p = useSharedValue(0);
  const dir = useSharedValue(0);
  useEffect(() => {
    const was = prev.current;
    prev.current = value;
    if (was === null || value === null || was === value) return;
    dir.value = value > was ? 1 : -1;
    p.value = withSequence(withTiming(1, { duration: 140 }), withDelay(320, withTiming(0, { duration: 900, easing: ease })));
  }, [value, p, dir]);
  const anim = useAnimatedStyle(() => ({
    color: interpolateColor(p.value, [0, 1], [base, dir.value >= 0 ? C.crest : C.trough]),
  }));
  return (
    <Animated.Text {...rest} style={[style, anim]}>
      {children}
    </Animated.Text>
  );
}

/** A shared value that bumps (scale up, back) each time `key` changes: the amount on the number pad. */
export function useBump(key: unknown, by = 0.04) {
  const v = useSharedValue(1);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    v.value = withSequence(withTiming(1 + by, { duration: 70 }), withTiming(1, { duration: 180, easing: ease }));
  }, [key, by, v]);
  return useAnimatedStyle(() => ({ transform: [{ scale: v.value }] }));
}

/** A short sideways shake, for "that will not work". Returns the style and the trigger. */
export function useShake() {
  const x = useSharedValue(0);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const shake = () => {
    x.set(withSequence(withTiming(-8, { duration: 50 }), withTiming(8, { duration: 70 }), withTiming(-5, { duration: 70 }), withTiming(5, { duration: 70 }), withTiming(0, { duration: 60 })));
  };
  return { style, shake };
}

/* ------------------------------------------------------------------ skeleton */

/** One sand block that breathes while data loads. */
export function Skeleton({ width, height, round, style }: { width: number | `${number}%`; height: number; round?: boolean; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const o = useSharedValue(1);
  useEffect(() => {
    if (reduced) return;
    o.value = withRepeat(withSequence(withTiming(0.45, { duration: 700, easing: ease }), withTiming(1, { duration: 700, easing: ease })), -1);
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
