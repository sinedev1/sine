/**
 * The three tabs: Markets, Agent, You. The tab bar (a floating pill) is the only navigation.
 * The Agent tab carries a badge with the notes that came in since it was last open.
 * Signed out (and not looking around): the welcome screen instead.
 */
import { Redirect, Tabs } from "expo-router";
import { View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import type { IconName } from "../../brand/Icon";
import { FloatingTabBar } from "../../components/TabBar";
import { useAgentFeed } from "../../session/AgentFeedProvider";
import { useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, duration, ease } from "../../theme/tokens";

const ICONS: Record<string, IconName> = { index: "markets", agent: "agent", you: "account" };

export default function TabsLayout() {
  const { status, browsing } = useSession();
  const { unread } = useAgentFeed();
  const reduced = useReducedMotion();
  if (status === "restoring") return <View style={{ flex: 1, backgroundColor: C.paper }} />;
  if (status === "signedOut" && !browsing) return <Redirect href="/welcome" />;
  return (
    <Tabs
      // a floating pill drawn over the page (see components/TabBar): the screens pad their own bottom by useTabBarSpace
      tabBar={(props) => <FloatingTabBar {...props} icons={ICONS} />}
      screenOptions={{
        headerShown: false,
        // switching tabs cross-fades the content: 320ms, swell
        animation: reduced ? "none" : "fade",
        transitionSpec: { animation: "timing", config: { duration: duration.base, easing: ease.swell } },
        sceneStyle: { backgroundColor: C.paper },
      }}
    >
      <Tabs.Screen name="index" options={{ title: s("tab.markets") }} />
      <Tabs.Screen
        name="agent"
        options={{
          title: s("tab.agent"),
          tabBarBadge: unread > 0 ? (unread > 9 ? "9+" : unread) : undefined,
          tabBarAccessibilityLabel: unread > 0 ? s("tab.agentUnread", { n: unread }) : undefined,
        }}
      />
      <Tabs.Screen name="you" options={{ title: s("tab.you") }} />
    </Tabs>
  );
}
