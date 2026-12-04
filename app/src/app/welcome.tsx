/**
 * Sign in, on one calm screen: the line, two buttons and a way to look around.
 * A practice wallet made on this phone (play money on the paper venue) or
 * Phantom (live trading on Phoenix), behind one wallet interface.
 */
import { useState } from "react";
import { Platform, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Lockup } from "../brand/Logo";
import { Button, LinkButton, T } from "../components/primitives";
import { Enter } from "../lib/motion";
import { useSession } from "../session/SessionProvider";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { tradeMessage } from "../trading/messages";
import type { WalletKind } from "../wallet/types";

export default function Welcome() {
  const insets = useSafeAreaInsets();
  const { signIn, setBrowsing } = useSession();
  const [busy, setBusy] = useState<WalletKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const web = Platform.OS === "web";

  const go = async (kind: WalletKind) => {
    setBusy(kind);
    setError(null);
    try {
      await signIn(kind);
      router.replace("/");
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
    <View testID="welcome" style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top + space[5], paddingBottom: insets.bottom + space[4], paddingHorizontal: space[5] }}>
      <View accessible accessibilityRole="image" accessibilityLabel="sine">
        <Lockup height={28} />
      </View>

      <View style={{ flex: 1, justifyContent: "center", gap: space[4] }}>
        <Enter index={0}>
          <T step="headline" accessibilityRole="header">
            {s("landing.hero.headline")}
          </T>
        </Enter>
        <Enter index={2}>
          <T step="bodyL" tone={C.inkSoft}>
            {s("welcome.body")}
          </T>
        </Enter>
      </View>

      <Enter index={4} style={{ gap: space[3] }}>
        <View style={{ minHeight: 20 }} accessibilityLiveRegion="polite">
          {error && (
            <T step="small" weight="medium" tone={C.trough}>
              {error}
            </T>
          )}
        </View>
        <Button
          big
          tone="hero"
          icon="wave"
          label={busy === "practice" ? s("welcome.signingIn") : s("welcome.practice")}
          disabled={busy !== null}
          onPress={() => busy === null && go("practice")}
        />
        <Button
          big
          tone="quiet"
          icon="wallet"
          label={busy === "phantom" ? s("welcome.waitingPhantom") : s("welcome.phantom")}
          disabled={busy !== null || web}
          accessibilityHint={s("welcome.phantomHint")}
          onPress={() => busy === null && !web && go("phantom")}
        />
        <T step="small" tone={C.inkSoft} style={{ textAlign: "center" }}>
          {web ? s("welcome.phantomPhoneOnly") : s("welcome.practiceHintShort")}
        </T>
        <View style={{ flexDirection: "row", justifyContent: "center", gap: space[5], marginTop: space[2] }}>
          {busy === "phantom" ? (
            <LinkButton label={s("btn.cancel")} onPress={cancelPhantom} />
          ) : (
            <LinkButton
              label={s("welcome.browse")}
              onPress={() => {
                setBrowsing(true);
                router.replace("/");
              }}
            />
          )}
        </View>
      </Enter>
    </View>
  );
}
