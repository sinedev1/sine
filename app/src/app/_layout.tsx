import { useEffect } from "react";
import { View } from "react-native";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  BricolageGrotesque_400Regular,
  BricolageGrotesque_500Medium,
  BricolageGrotesque_600SemiBold,
  BricolageGrotesque_700Bold,
  useFonts,
} from "@expo-google-fonts/bricolage-grotesque";
import { AppFrame } from "../components/AppFrame";
import { ToastLayer, TipLayer } from "../components/overlays";
import { AccountProvider } from "../session/AccountProvider";
import { AgentFeedProvider } from "../session/AgentFeedProvider";
import { SessionProvider } from "../session/SessionProvider";
import { color as C, duration } from "../theme/tokens";

SplashScreen.preventAutoHideAsync().catch(() => {});

/** The tabs sit under everything else, so a deep link to a market or the order still has Markets behind it. */
export const unstable_settings = { anchor: "(tabs)" };

export default function RootLayout() {
  // Bricolage Grotesque at the weights the design uses (700 is in the tokens, kept for completeness).
  const [loaded, error] = useFonts({
    BricolageGrotesque_400Regular,
    BricolageGrotesque_500Medium,
    BricolageGrotesque_600SemiBold,
    BricolageGrotesque_700Bold,
  });
  const ready = loaded || !!error;
  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => {});
  }, [ready]);
  if (!ready) return <View style={{ flex: 1, backgroundColor: C.paper }} />;
  return (
    // gesture-handler's root: the market chart's pan, pinch and scrub run through it
    <GestureHandlerRootView style={{ flex: 1 }}>
    <SafeAreaProvider>
    {/* keyboard-controller: the keyboard's frame on the UI thread, so the agent's composer and the tab bar move with it frame by frame */}
    <KeyboardProvider>
      <StatusBar style="dark" />
      {/* on a desktop browser the app runs in a phone-sized column (AppFrame); elsewhere this is the window */}
      <AppFrame>
      <View style={{ flex: 1, backgroundColor: C.paper }}>
        <SessionProvider>
          <AccountProvider>
            <ToastLayer>
              <AgentFeedProvider>
              <TipLayer>
                {/* drill-ins push natively; the order comes up as a modal; signing in and out fades */}
                <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.paper }, animation: "default", gestureEnabled: true }}>
                  <Stack.Screen name="(tabs)" options={{ animation: "fade", animationDuration: duration.base }} />
                  <Stack.Screen name="welcome" options={{ animation: "fade", animationDuration: duration.base }} />
                  <Stack.Screen name="market/[symbol]" />
                  <Stack.Screen name="order/[symbol]" options={{ presentation: "modal" }} />
                  <Stack.Screen name="settings" />
                  <Stack.Screen name="venue" />
                  <Stack.Screen name="wallet" />
                  <Stack.Screen name="recap" />
                  <Stack.Screen name="phantom/[method]" options={{ animation: "none" }} />
                </Stack>
              </TipLayer>
              </AgentFeedProvider>
            </ToastLayer>
          </AccountProvider>
        </SessionProvider>
      </View>
      </AppFrame>
    </KeyboardProvider>
    </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
