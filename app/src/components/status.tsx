/** Loading, error, stale and attribution pieces. Calm, one sentence each. */
import { useEffect } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { Mark } from "../brand/Logo";
import type { ApiFailure } from "../api/client";
import { t as s } from "../strings";
import { color as C, duration, space } from "../theme/tokens";
import { Arrive, sine } from "../lib/motion";
import { Button, T } from "./primitives";

/** The mark breathes slowly while we wait (a sine pulse, 1200ms each way); still with reduced motion. */
export function Loading({ line = s("app.loading") }: { line?: string }) {
  const reduced = useReducedMotion();
  const fade = useSharedValue(reduced ? 1 : 0.4);
  useEffect(() => {
    if (reduced) return;
    fade.value = withRepeat(withTiming(1, { duration: duration.tide, easing: sine.swell }), -1, true);
  }, [reduced, fade]);
  const mark = useAnimatedStyle(() => ({ opacity: fade.value }));
  return (
    <Arrive lift={0} style={{ paddingVertical: space[8], paddingHorizontal: space[4], alignItems: "flex-start", gap: space[4] }}>
      <View accessibilityLiveRegion="polite" style={{ gap: space[4] }}>
        <Animated.View style={mark}>
          <Mark size={40} />
        </Animated.View>
        <T step="subtitle" weight="regular" tone={C.inkSoft}>
          {line}
        </T>
      </View>
    </Arrive>
  );
}

export function ErrorState({ failure, onRetry, title }: { failure: ApiFailure | null; onRetry: () => void; title?: string }) {
  return (
    <Arrive>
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
    </Arrive>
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
