/**
 * The pieces of the agent thread: the user's bubble (right, ink), the agent's
 * bubble (left, sand), the typing bubble, and an agent note (an alert) shown
 * as a compact agent message. Words come from the backend; this only lays them out.
 */
import { useEffect, useRef } from "react";
import { Animated, Pressable, View } from "react-native";
import { messageMarket } from "../../api/cards";
import type { ThreadMessage } from "../../api/chat";
import type { AgentMessage } from "../../api/types";
import { useReducedMotion } from "../../lib/hooks";
import { t as s } from "../../strings";
import { color as C, duration, ease, nativeDriver, radius, space } from "../../theme/tokens";
import { IconButton, LinkButton, T } from "../primitives";

const MAX_W = "84%";
const PAD = { paddingVertical: space[3] - 2, paddingHorizontal: space[4] } as const;

/** Rises and fades in once on mount when `on` is set. */
function useEnter(on: boolean) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(on ? 0 : 1)).current;
  useEffect(() => {
    if (!on) return;
    Animated.timing(v, { toValue: 1, duration: reduced ? 1 : duration.base, easing: ease.rise, useNativeDriver: nativeDriver }).start();
  }, [on, reduced, v]);
  return { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [reduced ? 0 : 8, 0] }) }] };
}

export function UserBubble({ m, onRetry }: { m: ThreadMessage; onRetry?: () => void }) {
  const enter = useEnter(m.state === "sending");
  const failed = m.state === "failed";
  return (
    <Animated.View style={[{ alignSelf: "flex-end", maxWidth: MAX_W, alignItems: "flex-end", gap: space[1] }, enter]}>
      <View style={[PAD, { borderRadius: radius.lg, borderBottomRightRadius: radius.sm, backgroundColor: C.ink, opacity: failed ? 0.6 : 1 }]}>
        <T step="body" tone={C.paper} figures selectable>
          {m.text}
        </T>
      </View>
      {failed && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }} accessibilityLiveRegion="polite">
          <T step="label" tone={C.trough}>
            {s("chat.failed")}
          </T>
          {onRetry && <LinkButton label={s("chat.retry")} onPress={onRetry} />}
        </View>
      )}
    </Animated.View>
  );
}

export function AgentBubble({ text, fresh }: { text: string; fresh?: boolean }) {
  const enter = useEnter(!!fresh);
  return (
    <Animated.View style={[{ alignSelf: "flex-start", maxWidth: MAX_W }, enter]}>
      <View style={[PAD, { borderRadius: radius.lg, borderBottomLeftRadius: radius.sm, backgroundColor: C.sand }]}>
        <T step="body" figures selectable>
          {text}
        </T>
      </View>
    </Animated.View>
  );
}

function Dot({ delay }: { delay: number }) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(0.3)).current;
  useEffect(() => {
    if (reduced) {
      v.setValue(0.6);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(delay),
        Animated.timing(v, { toValue: 1, duration: duration.base, easing: ease.swell, useNativeDriver: nativeDriver }),
        Animated.timing(v, { toValue: 0.3, duration: duration.base, easing: ease.swell, useNativeDriver: nativeDriver }),
        Animated.delay(480 - delay),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [delay, reduced, v]);
  return (
    <Animated.View
      style={{
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: C.inkSoft,
        opacity: v,
        transform: [{ translateY: v.interpolate({ inputRange: [0.3, 1], outputRange: [0, reduced ? 0 : -2] }) }],
      }}
    />
  );
}

export function TypingBubble() {
  const enter = useEnter(true);
  return (
    <Animated.View
      accessible
      accessibilityLabel={s("chat.typing")}
      accessibilityLiveRegion="polite"
      style={[{ alignSelf: "flex-start" }, enter]}
    >
      <View
        style={{
          height: 44,
          paddingHorizontal: space[4],
          borderRadius: radius.lg,
          borderBottomLeftRadius: radius.sm,
          backgroundColor: C.sand,
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
        }}
      >
        <Dot delay={0} />
        <Dot delay={160} />
        <Dot delay={320} />
      </View>
    </Animated.View>
  );
}

const SEV_TONE: Record<string, string> = { high: C.trough, medium: C.hero, low: C.inkSoft };

/** An agent note in the thread: severity dot and title, the short body, market and time. Tap shows why it fired (onPress) or opens the market. */
export function AlertBubble({ m, onPress, onOpen, onDismiss }: { m: AgentMessage; onPress?: () => void; onOpen?: (market: string) => void; onDismiss?: () => void }) {
  const market = messageMarket(m);
  const open = onPress ?? (onOpen && market ? () => onOpen(market) : undefined);
  const when = new Date(m.created_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <View style={{ alignSelf: "flex-start", maxWidth: MAX_W, flexDirection: "row" }}>
      <Pressable
        testID="chat-alert"
        onPress={open}
        disabled={!open}
        accessibilityRole={open ? "button" : undefined}
        accessibilityHint={onPress ? s("ev.open") : open ? s("chat.alertOpen") : undefined}
        style={({ pressed }) => ({
          flexShrink: 1,
          paddingTop: space[3] - 2,
          paddingBottom: space[3] - 2,
          paddingLeft: space[4],
          paddingRight: onDismiss ? space[1] : space[4],
          borderRadius: radius.lg,
          borderBottomLeftRadius: radius.sm,
          backgroundColor: pressed ? C.stone : C.sand,
          gap: space[1],
        })}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space[2] }}>
          <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: space[2], paddingTop: 2 }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: SEV_TONE[m.severity ?? "low"] ?? C.inkSoft }} accessible={false} />
            <T step="body" weight="medium" style={{ flexShrink: 1 }}>
              {m.title}
            </T>
          </View>
          {onDismiss && <IconButton icon="close" iconSize={14} size={28} color={C.inkSoft} hoverFill={C.stone} label={s("chat.alertDismiss")} onPress={onDismiss} />}
        </View>
        <T step="small" tone={C.inkSoft} figures numberOfLines={3} style={{ paddingRight: onDismiss ? space[3] : 0 }}>
          {m.body}
        </T>
        <T step="label" weight="regular" tone={C.inkSoft} figures numberOfLines={1}>
          {[market, when].filter(Boolean).join(" · ")}
        </T>
      </Pressable>
    </View>
  );
}
