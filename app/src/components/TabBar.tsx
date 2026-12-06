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
import { color as C, elevation, font, radius, space } from "../theme/tokens";
import { ring } from "./primitives";

type BarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

/** The pill's height and its inner padding (the sliding indicator sits inside it). */
export const TAB_BAR_HEIGHT = 60;
const PAD = 5;

/** Distance from the screen's bottom edge to the pill: a little above the home indicator, or a small margin without one. */
export const tabBarBottom = (insetBottom: number) => (insetBottom > 0 ? Math.max(insetBottom - 12, 10) : 14);

/** The space the floating bar covers at the bottom of the screen (pill plus the gap under it). Pad scroll content and docks by this. */
export function useTabBarSpace() {
  const insets = useSafeAreaInsets();
  return tabBarBottom(insets.bottom) + TAB_BAR_HEIGHT;
}

/** A spring with a damping ratio of about 0.9: it glides and lands without a visible bounce. */
const SLIDE = { stiffness: 260, damping: 29, mass: 1 } as const;

function TabItem({
  index,
  pos,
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
  label: string;
  icon: IconName;
  focused: boolean;
  badge?: string | number;
  a11yLabel?: string;
  onPress: () => void;
  onLongPress: () => void;
  testID?: string;
}) {
  // 1 when the indicator sits under this tab, easing to 0 as it moves away
  const on = useAnimatedStyle(() => {
    const k = Math.max(0, 1 - Math.abs(pos.value - index));
    return { opacity: k, transform: [{ translateY: -1.5 * k }, { scale: 1 + 0.06 * k }] };
  });
  const off = useAnimatedStyle(() => {
    const k = Math.max(0, 1 - Math.abs(pos.value - index));
    return { opacity: 1 - k, transform: [{ translateY: -1.5 * k }, { scale: 1 + 0.06 * k }] };
  });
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
      style={(st) => [{ flex: 1, alignItems: "center", justifyContent: "center", gap: 2, borderRadius: radius.round } as ViewStyle, ring(st.focused)]}
    >
      <View style={{ width: 24, height: 24 }}>
        <Animated.View style={[{ position: "absolute" }, off]}>
          <Icon name={icon} size={24} color={C.inkSoft} strokeWidth={1.75} />
        </Animated.View>
        <Animated.View style={[{ position: "absolute" }, on]}>
          <Icon name={icon} size={24} color={C.hero} strokeWidth={2.25} />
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
  const slot = useSharedValue(0);
  useEffect(() => {
    pos.value = reduced ? state.index : withSpring(state.index, SLIDE);
  }, [state.index, reduced, pos]);

  const { progress } = useReanimatedKeyboardAnimation();
  // gone by the time the keyboard is a third of the way up; back as it closes
  const away = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.35], [1, 0], "clamp"),
    transform: [{ translateY: interpolate(progress.value, [0, 1], [0, 24], "clamp") }],
  }));
  const indicator = useAnimatedStyle(() => ({ width: slot.value, opacity: slot.value > 0 ? 1 : 0, transform: [{ translateX: pos.value * slot.value }] }));

  const n = state.routes.length;
  const width = Math.min(screenW - space[6] * 2, 96 * n + PAD * 2);

  return (
    <Animated.View pointerEvents="box-none" style={[{ position: "absolute", left: 0, right: 0, bottom: tabBarBottom(insets.bottom), alignItems: "center" }, away]}>
      <View
        accessibilityRole="tablist"
        onLayout={(e) => slot.set((e.nativeEvent.layout.width - PAD * 2) / n)}
        style={{
          width,
          height: TAB_BAR_HEIGHT,
          padding: PAD,
          flexDirection: "row",
          borderRadius: radius.round,
          backgroundColor: C.shell,
          borderWidth: Platform.OS === "android" ? 0 : 1,
          borderColor: "rgba(29, 27, 42, 0.05)",
          ...elevation.floating,
        }}
      >
        <Animated.View pointerEvents="none" style={[{ position: "absolute", top: PAD, bottom: PAD, left: PAD, borderRadius: radius.round, backgroundColor: C.mist }, indicator]} />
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
