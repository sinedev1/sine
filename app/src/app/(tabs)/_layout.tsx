/**
 * The three tabs: Markets, Agent, You. The tab bar is the only navigation.
 * Signed out (and not looking around): the welcome screen instead.
 */
import { Redirect, Tabs } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../../brand/Icon";
import { haptic } from "../../lib/motion";
import { useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, font } from "../../theme/tokens";

/** A tab icon that gives a small lift when its tab is chosen. */
function TabIcon({ name, color, focused }: { name: IconName; color: string; focused: boolean }) {
  const lift = useSharedValue(1);
  useEffect(() => {
    if (focused) lift.value = withSequence(withTiming(1.14, { duration: 110 }), withTiming(1, { duration: 200 }));
  }, [focused, lift]);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: lift.value }] }));
  return (
    <Animated.View style={style}>
      <Icon name={name} size={24} color={color} strokeWidth={focused ? 2.25 : 1.75} />
    </Animated.View>
  );
}

const icon = (name: IconName) =>
  function TabBarIcon({ color, focused }: { color: unknown; focused: boolean }) {
    return <TabIcon name={name} color={String(color)} focused={focused} />;
  };

export default function TabsLayout() {
  const { status, browsing } = useSession();
  const insets = useSafeAreaInsets();
  if (status === "restoring") return <View style={{ flex: 1, backgroundColor: C.paper }} />;
  if (status === "signedOut" && !browsing) return <Redirect href="/welcome" />;
  return (
    <Tabs
      screenListeners={{ tabPress: () => void haptic.selection() }}
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: C.ink,
        tabBarInactiveTintColor: C.inkSoft,
        tabBarStyle: { height: 64 + Math.max(8, insets.bottom), paddingTop: 4, paddingBottom: Math.max(8, insets.bottom), backgroundColor: C.paper, borderTopColor: C.sand, borderTopWidth: 1, elevation: 0, shadowOpacity: 0 },
        tabBarLabelStyle: { fontFamily: font.medium, fontSize: 12, lineHeight: 16, letterSpacing: 0.2 },
        sceneStyle: { backgroundColor: C.paper },
      }}
    >
      <Tabs.Screen name="index" options={{ title: s("tab.markets"), tabBarIcon: icon("markets") }} />
      <Tabs.Screen name="agent" options={{ title: s("tab.agent"), tabBarIcon: icon("agent") }} />
      <Tabs.Screen name="you" options={{ title: s("tab.you"), tabBarIcon: icon("account") }} />
    </Tabs>
  );
}
