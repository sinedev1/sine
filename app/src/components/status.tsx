/** Loading, error, stale and attribution pieces. Calm, one sentence each. */
import { useEffect, useRef } from "react";
import { Animated, Linking, View } from "react-native";
import { Mark } from "../brand/Logo";
import type { ApiFailure } from "../api/client";
import type { DataSource } from "../api/types";
import { t as s } from "../strings";
import { color as C, duration, ease, nativeDriver, space } from "../theme/tokens";
import { useReducedMotion } from "../lib/hooks";
import { Button, LinkButton, T } from "./primitives";

/** The mark rolls its wave slowly while we wait; still with reduced motion. */
export function Loading({ line = s("app.loading") }: { line?: string }) {
  const reduced = useReducedMotion();
  const fade = useRef(new Animated.Value(0.4)).current;
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(fade, { toValue: 1, duration: duration.tide, easing: ease.swell, useNativeDriver: nativeDriver }),
        Animated.timing(fade, { toValue: 0.4, duration: duration.tide, easing: ease.swell, useNativeDriver: nativeDriver }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduced, fade]);
  return (
    <View style={{ paddingVertical: space[8], paddingHorizontal: space[4], alignItems: "flex-start", gap: space[4] }} accessibilityLiveRegion="polite">
      <Animated.View style={{ opacity: reduced ? 1 : fade }}>
        <Mark size={40} />
      </Animated.View>
      <T step="subtitle" weight="regular" tone={C.inkSoft}>
        {line}
      </T>
    </View>
  );
}

export function ErrorState({ failure, onRetry, title }: { failure: ApiFailure | null; onRetry: () => void; title?: string }) {
  return (
    <View style={{ paddingVertical: space[7], paddingHorizontal: space[4], gap: space[4] }} accessibilityLiveRegion="polite">
      <T step="subtitle">{title ?? s("app.errorTitle")}</T>
      <T step="body" tone={C.inkSoft}>
        {s("app.errorBody")}
      </T>
      {failure && __DEV__ && (
        <T step="label" weight="regular" tone={C.inkSoft} figures>
          {failure.kind === "http" ? `${failure.status} ${failure.code}` : failure.message}
        </T>
      )}
      <Button label={s("app.retry")} tone="hero" onPress={onRetry} />
    </View>
  );
}

/** Shown when a refresh failed but older data is still on screen. */
export function StaleNote() {
  return (
    <View style={{ paddingVertical: space[2], paddingHorizontal: space[4], backgroundColor: C.sand }} accessibilityLiveRegion="polite">
      <T step="small" weight="medium">
        {s("app.stale")}
      </T>
    </View>
  );
}

/** CoinGecko attribution, as the API returns it, plus a note when prices are recorded. */
export function Attribution({ source }: { source: DataSource | null }) {
  const text = source?.attribution ?? s("app.attribution");
  const url = source?.attribution_url ?? "https://www.coingecko.com";
  return (
    <View style={{ paddingHorizontal: space[4], paddingTop: space[5], paddingBottom: space[6], gap: space[1], borderTopWidth: 1, borderTopColor: C.ink }}>
      <LinkButton label={text} accessibilityRole="link" onPress={() => Linking.openURL(url)} />
      {source?.mode === "offline" && (
        <T step="small" tone={C.inkSoft}>
          {s("app.recorded")}
        </T>
      )}
    </View>
  );
}
