/**
 * The three tabs: Markets, Agent, You. The tab bar is the only navigation.
 * Signed out (and not looking around): the welcome screen instead.
 */
import { Redirect, Tabs } from "expo-router";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../../brand/Icon";
import { useSession } from "../../session/SessionProvider";
import { t as s } from "../../strings";
import { color as C, font } from "../../theme/tokens";

const icon =
  (name: IconName) =>
  ({ color }: { color: unknown }) => <Icon name={name} size={24} color={String(color)} />;

export default function TabsLayout() {
  const { status, browsing } = useSession();
  const insets = useSafeAreaInsets();
  if (status === "restoring") return <View style={{ flex: 1, backgroundColor: C.paper }} />;
  if (status === "signedOut" && !browsing) return <Redirect href="/welcome" />;
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: C.ink,
        tabBarInactiveTintColor: C.inkSoft,
        tabBarStyle: { height: 64 + Math.max(8, insets.bottom), paddingTop: 4, paddingBottom: Math.max(8, insets.bottom), backgroundColor: C.paper, borderTopColor: C.sand, borderTopWidth: 1, elevation: 0, shadowOpacity: 0 },
        tabBarLabelStyle: { fontFamily: font.medium, fontSize: 12, lineHeight: 16, letterSpacing: 0.2 },
        sceneStyle: { backgroundColor: C.paper },
      }}
    >
      <Tabs.Screen name="index" options={{ title: s("tab.markets"), tabBarIcon: icon("wave") }} />
      <Tabs.Screen name="agent" options={{ title: s("tab.agent"), tabBarIcon: icon("agent") }} />
      <Tabs.Screen name="you" options={{ title: s("tab.you"), tabBarIcon: icon("account") }} />
    </Tabs>
  );
}
