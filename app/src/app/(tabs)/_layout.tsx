/**
 * The three tabs: Markets, Agent, You. The tab bar is the only navigation.
 * The Agent tab carries a badge with the notes that came in since it was last open.
 * Signed out (and not looking around): the welcome screen instead.
 */
import { Redirect, Tabs } from "expo-router";
import { View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../../brand/Icon";
import { haptic, useProgress } from "../../lib/motion";
import { useAgentFeed } from "../../session/AgentFeedProvider";
import { useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, dockShadow, duration, ease, font } from "../../theme/tokens";

/** A tab icon that swells a little while its tab is chosen: 320ms, swell ease, and it stays there (no pop, no overshoot). */
function TabIcon({ name, color, focused }: { name: IconName; color: string; focused: boolean }) {
  const on = useProgress(focused);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: -1.5 * on.value }, { scale: 1 + 0.06 * on.value }] }));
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
  const { unread } = useAgentFeed();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  if (status === "restoring") return <View style={{ flex: 1, backgroundColor: C.paper }} />;
  if (status === "signedOut" && !browsing) return <Redirect href="/welcome" />;
  return (
    <Tabs
      screenListeners={{ tabPress: () => void haptic.selection() }}
      screenOptions={{
        headerShown: false,
        // switching tabs cross-fades the content: 320ms, swell
        animation: reduced ? "none" : "fade",
        transitionSpec: { animation: "timing", config: { duration: duration.base, easing: ease.swell } },
        tabBarActiveTintColor: C.ink,
        tabBarInactiveTintColor: C.inkSoft,
        // the bar floats over the page: a shell fill and a soft shadow falling upward, no hard rule
        tabBarStyle: { height: 64 + Math.max(8, insets.bottom), paddingTop: 4, paddingBottom: Math.max(8, insets.bottom), backgroundColor: C.shell, borderTopWidth: 0, ...dockShadow },
        tabBarLabelStyle: { fontFamily: font.medium, fontSize: 12, lineHeight: 16, letterSpacing: 0.2 },
        sceneStyle: { backgroundColor: C.paper },
      }}
    >
      <Tabs.Screen name="index" options={{ title: s("tab.markets"), tabBarIcon: icon("markets") }} />
      <Tabs.Screen
        name="agent"
        options={{
          title: s("tab.agent"),
          tabBarIcon: icon("agent"),
          tabBarBadge: unread > 0 ? (unread > 9 ? "9+" : unread) : undefined,
          tabBarBadgeStyle: { backgroundColor: C.hero, color: C.paper, fontFamily: font.medium, fontSize: 11 },
          tabBarAccessibilityLabel: unread > 0 ? s("tab.agentUnread", { n: unread }) : undefined,
        }}
      />
      <Tabs.Screen name="you" options={{ title: s("tab.you"), tabBarIcon: icon("account") }} />
    </Tabs>
  );
}
