/**
 * Sign in, on one calm screen: what sine is in three plain lines (write your
 * plan, sine watches it and says when it breaks, you make every trade), one
 * example note from the agent (labelled as an example), two buttons and a way
 * to look around. A practice wallet made on this phone (play money) or
 * Phantom, behind one wallet interface. Phantom only promises real funds when
 * GET /health says the backend runs the live venue; on a practice backend it
 * is just another way to sign in.
 */
import { useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { healthAdapter, useHealth } from "../api/hooks";
import { Icon, type IconName } from "../brand/Icon";
import { Lockup } from "../brand/Logo";
import { Button, LinkButton, QuietTag, T } from "../components/primitives";
import { Arrive } from "../lib/motion";
import { useSession } from "../session/SessionProvider";
import { t as s, type StringKey } from "../strings";
import { color as C, elevation, radius, space } from "../theme/tokens";
import { tradeMessage } from "../trading/messages";
import type { WalletKind } from "../wallet/types";

const STEPS: { icon: IconName; line: StringKey }[] = [
  { icon: "check", line: "welcome.step1" },
  { icon: "agent", line: "welcome.step2" },
  { icon: "wallet", line: "welcome.step3" },
];

/** What an agent note looks like, clearly marked as an example. */
function ExampleNote() {
  return (
    <View
      accessible
      accessibilityLabel={`${s("welcome.exampleTag")}. ${s("welcome.exampleTitle")}. ${s("welcome.exampleBody")}`}
      style={{ padding: space[4], borderRadius: radius.lg, borderBottomLeftRadius: radius.sm, backgroundColor: C.shell, gap: space[1], ...elevation.raised }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], marginBottom: space[1] }}>
        <Icon name="agent" size={14} color={C.hero} />
        <T step="label" weight="regular" tone={C.inkSoft} style={{ flex: 1 }}>
          {s("welcome.exampleFrom")}
        </T>
        <QuietTag label={s("welcome.exampleTag")} />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: C.trough }} />
        <T step="body" weight="medium" style={{ flexShrink: 1 }}>
          {s("welcome.exampleTitle")}
        </T>
      </View>
      <T step="small" tone={C.inkSoft} figures>
        {s("welcome.exampleBody")}
      </T>
    </View>
  );
}

export default function Welcome() {
  const insets = useSafeAreaInsets();
  const { signIn, setBrowsing } = useSession();
  const [busy, setBusy] = useState<WalletKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const web = Platform.OS === "web";
  // live only when the backend says so; practice or unknown never promises real funds
  const adapter = healthAdapter(useHealth().data);
  const live = adapter === "phoenix";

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

  const foot = web ? s("welcome.phantomPhoneOnly") : live ? s("welcome.footLive") : adapter === "paper" ? s("welcome.footPractice") : s("welcome.practiceHintShort");

  return (
    <View testID="welcome" style={{ flex: 1, backgroundColor: C.paper, paddingTop: insets.top + space[5], paddingBottom: insets.bottom + space[4] }}>
      <Arrive>
        <View accessible accessibilityRole="image" accessibilityLabel="sine" style={{ paddingHorizontal: space[5] }}>
          <Lockup height={28} />
        </View>
      </Arrive>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: "center", gap: space[4], paddingHorizontal: space[5], paddingVertical: space[3] }}>
        <Arrive index={1}>
          <T step="title" accessibilityRole="header">
            {s("welcome.headline")}
          </T>
        </Arrive>
        <Arrive index={2} style={{ gap: space[3] }}>
          {STEPS.map((x) => (
            <View key={x.line} style={{ flexDirection: "row", alignItems: "flex-start", gap: space[3] }}>
              <View style={{ width: 28, height: 28, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }} accessible={false}>
                <Icon name={x.icon} size={16} color={C.hero} />
              </View>
              <T step="small" tone={C.ink} style={{ flex: 1, paddingTop: 4 }}>
                {s(x.line)}
              </T>
            </View>
          ))}
        </Arrive>
        <Arrive index={3}>
          <ExampleNote />
        </Arrive>
      </ScrollView>

      <Arrive index={4} style={{ gap: space[3], paddingHorizontal: space[5] }}>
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
        {/* on the web Phantom cannot sign in: a smaller, quiet outline, so practice is clearly the one action */}
        <Button
          big={!web}
          tone="quiet"
          icon="wallet"
          style={web ? { alignSelf: "stretch" } : undefined}
          label={busy === "phantom" ? s("welcome.waitingPhantom") : s("welcome.phantom")}
          disabled={busy !== null || web}
          accessibilityHint={live ? s("welcome.phantomHint") : s("welcome.phantomHintPractice")}
          onPress={() => busy === null && !web && go("phantom")}
        />
        <T step="small" tone={C.inkSoft} style={{ textAlign: "center" }}>
          {foot}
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
      </Arrive>
    </View>
  );
}
