/**
 * Sign in, two ways behind one wallet interface: a practice wallet made on this
 * phone (play money on the paper venue) or Phantom (live trading on Phoenix).
 */
import { useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Lockup } from "../brand/Logo";
import { Button, LinkButton, T } from "../components/primitives";
import { DEFAULT_MARKET } from "../lib/markets";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { tradeMessage } from "../trading/messages";
import type { WalletKind } from "../wallet/types";

export default function Welcome() {
  const insets = useSafeAreaInsets();
  const { signIn, setBrowsing } = useSession();
  const [busy, setBusy] = useState<WalletKind | null>(null);
  const [error, setError] = useState<string | null>(null);

  const go = async (kind: WalletKind) => {
    setBusy(kind);
    setError(null);
    try {
      await signIn(kind);
      router.replace(`/trade/${DEFAULT_MARKET}`);
    } catch (e) {
      setError(s("welcome.failed", { reason: tradeMessage(e) }));
    } finally {
      setBusy(null);
    }
  };

  const cancelPhantom = () => {
    import("../wallet/phantom").then((m) => m.cancelPhantomWait()).catch(() => {});
  };

  return (
    <ScrollView
      testID="welcome"
      style={{ flex: 1, backgroundColor: C.paper }}
      contentContainerStyle={{ paddingTop: insets.top + space[6], paddingBottom: insets.bottom + space[7], paddingHorizontal: space[4], gap: space[6] }}
    >
      <View accessible accessibilityRole="image" accessibilityLabel="sine">
        <Lockup height={30} />
      </View>
      <View style={{ gap: space[4], paddingTop: space[6] }}>
        <T step="headline" accessibilityRole="header">
          {s("landing.hero.headline")}
        </T>
        <T step="bodyL" tone={C.inkSoft}>
          {s("welcome.body")}
        </T>
      </View>

      <View style={{ gap: space[3], padding: space[5], borderRadius: radius.lg, backgroundColor: C.sand }}>
        <T step="subtitle">{s("welcome.practiceTitle")}</T>
        <T step="body" tone={C.inkSoft}>
          {s("welcome.practiceHint")}
        </T>
        <Button
          big
          tone="hero"
          icon="wave"
          label={busy === "practice" ? s("welcome.signingIn") : s("welcome.practice")}
          disabled={busy !== null}
          onPress={() => busy === null && go("practice")}
        />
      </View>

      <View style={{ gap: space[3], padding: space[5], borderRadius: radius.lg, borderWidth: 1, borderColor: C.ink }}>
        <T step="subtitle">{s("welcome.phantomTitle")}</T>
        <T step="body" tone={C.inkSoft}>
          {s("welcome.phantomHint")}
        </T>
        {Platform.OS === "web" && (
          <T step="small" weight="medium">
            {s("welcome.phantomPhoneOnly")}
          </T>
        )}
        <Button
          big
          tone="quiet"
          icon="wallet"
          label={busy === "phantom" ? s("welcome.waitingPhantom") : s("welcome.phantom")}
          disabled={busy !== null || Platform.OS === "web"}
          onPress={() => busy === null && Platform.OS !== "web" && go("phantom")}
        />
        {busy === "phantom" && <LinkButton label={s("btn.cancel")} onPress={cancelPhantom} />}
      </View>

      <View style={{ minHeight: 24 }} accessibilityLiveRegion="polite">
        {error && (
          <T step="small" weight="medium" tone={C.trough}>
            {error}
          </T>
        )}
      </View>

      <LinkButton
        label={s("welcome.browse")}
        onPress={() => {
          setBrowsing(true);
          router.replace(`/trade/${DEFAULT_MARKET}`);
        }}
      />
    </ScrollView>
  );
}
