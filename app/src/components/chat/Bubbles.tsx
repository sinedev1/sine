/**
 * The pieces of the agent thread: the user's bubble (right, ink), the agent's
 * bubble (left, sand; paragraphs, selectable so a long press copies), the
 * typing bubble with a short status line while a long answer is worked out,
 * and an agent note (an alert) shown as a compact agent message. Words come
 * from the backend; this only lays them out.
 */
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";
import { messageMarket } from "../../api/cards";
import { paragraphs } from "../../api/chatContent";
import { Arrive, sine } from "../../lib/motion";
import type { ThreadMessage } from "../../api/chat";
import type { AgentMessage } from "../../api/types";
import { t as s } from "../../strings";
import { color as C, duration, radius, space } from "../../theme/tokens";
import { IconButton, LinkButton, T } from "../primitives";

const MAX_W = "84%";
const PAD = { paddingVertical: space[3] - 2, paddingHorizontal: space[4] } as const;

export function UserBubble({ m, onRetry }: { m: ThreadMessage; onRetry?: () => void }) {
  const failed = m.state === "failed";
  // a message just sent arrives (rise 12px, fade); one loaded with the thread is simply there
  return (
    <Arrive enabled={m.state === "sending"} style={{ alignSelf: "flex-end", maxWidth: MAX_W, alignItems: "flex-end", gap: space[1] }}>
      <View style={[PAD, { borderRadius: radius.lg, borderBottomRightRadius: radius.sm, backgroundColor: C.ink, opacity: failed ? 0.6 : 1 }]}>
        <T step="body" tone={C.paper} figures selectable>
          {m.text}
        </T>
      </View>
      {failed && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }} accessibilityLiveRegion="polite">
          <T step="label" tone={C.inkSoft}>
            {s("chat.failed")}
          </T>
          {onRetry && <LinkButton label={s("chat.retry")} onPress={onRetry} />}
        </View>
      )}
    </Arrive>
  );
}

/** the blank line between paragraphs, shorter than a full line of body text */
const PARA_GAP = 10;

/**
 * The agent's words: paragraphs (split on blank lines) with a short gap
 * between them, all in one selectable text so a long press copies the whole
 * reply. `footer` (cards and buttons) sits under the bubble at the same width.
 */
export function AgentBubble({ text, fresh, footer }: { text: string; fresh?: boolean; footer?: ReactNode }) {
  const paras = paragraphs(text);
  return (
    <Arrive enabled={!!fresh} style={[{ alignSelf: "flex-start", maxWidth: MAX_W, gap: space[2] }, footer ? { width: MAX_W } : null]}>
      {paras.length > 0 && (
        <View style={[PAD, { alignSelf: "flex-start", borderRadius: radius.lg, borderBottomLeftRadius: radius.sm, backgroundColor: C.sand }]}>
          <T step="body" figures selectable>
            {paras.map((p, i) => (
              <Fragment key={i}>
                {i > 0 && <Text style={{ fontSize: PARA_GAP - 2, lineHeight: PARA_GAP }}>{"\n\n"}</Text>}
                {p}
              </Fragment>
            ))}
          </T>
        </View>
      )}
      {footer}
    </Arrive>
  );
}

/** One of the three typing dots: it breathes (opacity only) with the swell ease, offset from its neighbours. Still with reduced motion. */
function Dot({ delay }: { delay: number }) {
  const reduced = useReducedMotion();
  const v = useSharedValue(reduced ? 0.6 : 0.3);
  useEffect(() => {
    if (reduced) return;
    v.value = withDelay(delay, withRepeat(withTiming(1, { duration: duration.base, easing: sine.swell }), -1, true));
  }, [delay, reduced, v]);
  const style = useAnimatedStyle(() => ({ opacity: v.value }));
  return <Animated.View style={[{ width: 7, height: 7, borderRadius: 4, backgroundColor: C.inkSoft }, style]} />;
}

/** Status lines under the typing bubble, by time alone (they claim nothing specific): when each one shows, in ms. */
const WAIT_LINES = [
  { at: 2500, key: "chat.wait1" },
  { at: 6500, key: "chat.wait2" },
  { at: 11000, key: "chat.wait3" },
  { at: 20000, key: "chat.wait4" },
] as const;

/** -1 until the first line is due, then the index of the line showing. */
function useWaitLine(): number {
  const [i, setI] = useState(-1);
  useEffect(() => {
    const timers = WAIT_LINES.map((w, k) => setTimeout(() => setI(k), w.at));
    return () => timers.forEach(clearTimeout);
  }, []);
  return i;
}

/** Three breathing dots while the agent writes; after a few seconds a short status line fades in under them and changes now and then. */
export function TypingBubble() {
  const line = useWaitLine();
  const said = line >= 0 ? s(WAIT_LINES[line].key) : s("chat.typing");
  return (
    <Arrive style={{ alignSelf: "flex-start", gap: space[1] }}>
      <View
        accessible
        accessibilityLabel={said}
        accessibilityLiveRegion="polite"
        style={{
          alignSelf: "flex-start",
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
      {line >= 0 && (
        <Arrive key={line} small style={{ paddingLeft: space[2] }}>
          <T step="small" tone={C.inkSoft} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            {said}
          </T>
        </Arrive>
      )}
    </Arrive>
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
