/**
 * The floating tab bar: a compact shell pill over the bottom of the page,
 * just above the home indicator. A mist pill slides under the chosen tab on a
 * critically damped spring (UI thread, no overshoot you can see) while each
 * tab's icon and label ease their tint as it passes. The bar fades and sinks
 * away as the keyboard rises, so the chat composer never meets it.
 *
 * The bar takes no layout space: screens draw under it and pad their own
 * bottom by `useTabBarSpace()` so nothing hides behind it.
 */
import { useEffect, type ComponentProps } from "react";
import { Platform, View, type ViewStyle } from "react-native";
import { useAppFrame } from "./AppFrame";
import type { Tabs } from "expo-router";
import Animated, { interpolate, interpolateColor, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, type SharedValue } from "react-native-reanimated";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../brand/Icon";
import { haptic, PressableScale } from "../lib/motion";
import { color as C, elevation, font, icon as ICON, radius, space } from "../theme/tokens";
import { ring } from "./primitives";

type BarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

/** The pill's height and its inner padding (the sliding indicator sits inside it, inset by PAD on every side). */
export const TAB_BAR_HEIGHT = 60;
const PAD = 5;
/** Each tab's width; the bar is exactly three (or n) of these plus the padding, so every tab is the same width. */
const TAB_W = 96;
/** Air between the last content and the top of the pill, so the final row is fully clear and tappable. */
export const TAB_BAR_BREATHING = 16;

/** Distance from the screen's bottom edge to the pill: a little above the home indicator, or a small margin without one. */
export const tabBarBottom = (insetBottom: number) => (insetBottom > 0 ? Math.max(insetBottom - 12, 10) : 14);

/**
 * The bottom inset every tab screen needs: the gap under the pill (safe area),
 * the pill, and breathing room above it. Pad scroll content and docks by this
 * and the last row can always scroll fully clear of the bar.
 */
export function useTabBarSpace() {
  const insets = useSafeAreaInsets();
  return tabBarBottom(insets.bottom) + TAB_BAR_HEIGHT + TAB_BAR_BREATHING;
}

/** The bar's own shadow: level 2, held close so it does not haze the rows under it. */
const BAR_SHADOW = { ...elevation.floating, shadowOpacity: 0.07, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } };

/** A spring with a damping ratio of about 0.9: it glides and lands without a visible bounce. */
const SLIDE = { stiffness: 260, damping: 29, mass: 1 } as const;
/** The bar's hairline border (none on Android, where elevation draws the edge). */
const borderW = Platform.OS === "android" ? 0 : 1;

function TabItem({
  index,
  pos,
  width,
  label,
  icon,
  focused,
  badge,
  a11yLabel,
  onPress,
  onLongPress,
  testID,
}: {
  index: number;
  pos: SharedValue<number>;
  width: number;
  label: string;
  icon: IconName;
  focused: boolean;
  badge?: string | number;
  a11yLabel?: string;
  onPress: () => void;
  onLongPress: () => void;
  testID?: string;
}) {
  // 1 when the indicator sits under this tab, easing to 0 as it moves away. Only the colour
  // changes: the icon keeps its size, stroke and place, and the label its baseline.
  const on = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - Math.abs(pos.value - index)) }));
  const off = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.abs(pos.value - index)) }));
  const tint = useAnimatedStyle(() => {
    const k = Math.max(0, 1 - Math.abs(pos.value - index));
    return { color: interpolateColor(k, [0, 1], [C.inkSoft, C.ink]) };
  });
  return (
    <PressableScale
      testID={testID}
      onPress={onPress}
      onLongPress={onLongPress}
      scaleTo={0.94}
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={a11yLabel ?? label}
      style={(st) => [{ width, height: "100%", alignItems: "center", justifyContent: "center", gap: 2, borderRadius: radius.round } as ViewStyle, ring(st.focused)]}
    >
      <View style={{ width: ICON.nav, height: ICON.nav }}>
        <Animated.View style={[{ position: "absolute" }, off]}>
          <Icon name={icon} size={ICON.nav} color={C.inkSoft} strokeWidth={ICON.stroke} />
        </Animated.View>
        <Animated.View style={[{ position: "absolute" }, on]}>
          <Icon name={icon} size={ICON.nav} color={C.hero} strokeWidth={ICON.stroke} />
        </Animated.View>
        {badge !== undefined && (
          <View
            accessible={false}
            style={{ position: "absolute", top: -4, left: 15, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, borderWidth: 2, borderColor: C.shell, backgroundColor: C.hero, alignItems: "center", justifyContent: "center" }}
          >
            <Animated.Text style={{ fontFamily: font.semibold, fontSize: 10, lineHeight: 12, color: C.paper }}>{String(badge)}</Animated.Text>
          </View>
        )}
      </View>
      <Animated.Text numberOfLines={1} style={[{ fontFamily: font.medium, fontSize: 11, lineHeight: 14, letterSpacing: 0.2 }, tint]}>
        {label}
      </Animated.Text>
    </PressableScale>
  );
}

export function FloatingTabBar({ state, descriptors, emitter, navigateToTab, insets, icons }: BarProps & { icons: Record<string, IconName> }) {
  const reduced = useReducedMotion();
  const { width: screenW } = useAppFrame();
  const pos = useSharedValue(state.index);
  useEffect(() => {
    pos.value = reduced ? state.index : withSpring(state.index, SLIDE);
  }, [state.index, reduced, pos]);

  const { progress } = useReanimatedKeyboardAnimation();
  // gone by the time the keyboard is a third of the way up; back as it closes
  const away = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.35], [1, 0], "clamp"),
    transform: [{ translateY: interpolate(progress.value, [0, 1], [0, 24], "clamp") }],
  }));
  const n = state.routes.length;
  // whole points, so the n tabs are exactly equal and the bar is exactly centred in the column
  const tabW = Math.floor(Math.min(TAB_W, (screenW - space[6] * 2 - (PAD + borderW) * 2) / n));
  const width = tabW * n + (PAD + borderW) * 2;
  const left = Math.round((screenW - width) / 2);
  const indicator = useAnimatedStyle(() => ({ transform: [{ translateX: pos.value * tabW }] }));

  return (
    <Animated.View pointerEvents="box-none" style={[{ position: "absolute", left: 0, width: screenW, bottom: tabBarBottom(insets.bottom) }, away]}>
      <View
        accessibilityRole="tablist"
        style={{
          marginLeft: left,
          width,
          height: TAB_BAR_HEIGHT,
          padding: PAD,
          flexDirection: "row",
          borderRadius: radius.round,
          backgroundColor: C.shell,
          borderWidth: borderW,
          borderColor: "rgba(29, 27, 42, 0.05)",
          ...BAR_SHADOW,
        }}
      >
        {/* the selected pill: exactly one tab's box, PAD inside the bar's edge on every side; it slides, the labels never move */}
        <Animated.View pointerEvents="none" style={[{ position: "absolute", top: PAD, left: PAD, width: tabW, height: TAB_BAR_HEIGHT - (PAD + borderW) * 2, borderRadius: radius.round, backgroundColor: C.mist }, indicator]} />
        {state.routes.map((route, i) => {
          const { options } = descriptors[route.key];
          const focused = i === state.index;
          const label = typeof options.title === "string" ? options.title : route.name;
          const badge = options.tabBarBadge;
          return (
            <TabItem
              key={route.key}
              index={i}
              pos={pos}
              width={tabW}
              label={label}
              icon={icons[route.name] ?? "markets"}
              focused={focused}
              badge={badge}
              a11yLabel={options.tabBarAccessibilityLabel}
              testID={options.tabBarButtonTestID}
              onPress={() => {
                const event = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
                if (!focused && !event.defaultPrevented) {
                  haptic.selection();
                  navigateToTab(route.key);
                }
              }}
              onLongPress={() => emitter.emit({ type: "tabLongPress", target: route.key })}
            />
          );
        })}
      </View>
    </Animated.View>
  );
}
