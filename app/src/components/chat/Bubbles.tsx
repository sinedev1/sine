/**
 * The pieces of the agent thread: the user's bubble (right, ink), the agent's
 * bubble (left, shell; paragraphs, selectable so a long press copies), the
 * typing bubble (a small sine travelling through it) with a short status line
 * while a long answer is worked out, and an agent note (an alert) shown as a
 * compact agent message. Bubbles are raised surfaces: a new one rises in and
 * its shadow settles as it lands (SettleIn). Words come from the backend;
 * this only lays them out.
 */
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { messageMarket } from "../../api/cards";
import { paragraphs } from "../../api/chatContent";
import { Arrive, SettleIn } from "../../lib/motion";
import type { ThreadMessage } from "../../api/chat";
import type { AgentMessage } from "../../api/types";
import { t as s } from "../../strings";
import { color as C, duration, elevation, radius, space } from "../../theme/tokens";
import { IconButton, LinkButton, T } from "../primitives";
import { WaveDrift } from "../surface";

const MAX_W = "84%";
const PAD = { paddingVertical: space[3] - 2, paddingHorizontal: space[4] } as const;

export function UserBubble({ m, onRetry }: { m: ThreadMessage; onRetry?: () => void }) {
  const failed = m.state === "failed";
  // a message just sent arrives (rise 12px, fade); one loaded with the thread is simply there
  return (
    <View style={{ alignSelf: "flex-end", maxWidth: MAX_W, alignItems: "flex-end", gap: space[1] }}>
      <SettleIn level={elevation.raised} enabled={m.state === "sending"} style={[PAD, { borderRadius: radius.lg, borderBottomRightRadius: radius.sm, backgroundColor: failed ? C.inkSoft : C.ink }]}>
        <T step="body" tone={C.paper} figures selectable>
          {m.text}
        </T>
      </SettleIn>
      {failed && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }} accessibilityLiveRegion="polite">
          <T step="label" tone={C.inkSoft}>
            {s("chat.failed")}
          </T>
          {onRetry && <LinkButton label={s("chat.retry")} onPress={onRetry} />}
        </View>
      )}
    </View>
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
    <View style={[{ alignSelf: "flex-start", maxWidth: MAX_W, gap: space[2] }, footer ? { width: MAX_W } : null]}>
      {paras.length > 0 && (
        <SettleIn level={elevation.raised} enabled={!!fresh} style={[PAD, { alignSelf: "flex-start", borderRadius: radius.lg, borderBottomLeftRadius: radius.sm, backgroundColor: C.shell }]}>
          <T step="body" figures selectable>
            {paras.map((p, i) => (
              <Fragment key={i}>
                {i > 0 && <Text style={{ fontSize: PARA_GAP - 2, lineHeight: PARA_GAP }}>{"\n\n"}</Text>}
                {p}
              </Fragment>
            ))}
          </T>
        </SettleIn>
      )}
      {footer}
    </View>
  );
}

/** The typing mark: one small true sine travelling through a window, a period every 1200ms (linear). Still with reduced motion. */
function TypingWave() {
  return (
    <View style={{ width: 36, height: 18 }}>
      <WaveDrift width={36} height={18} lines={1} amplitude={4} wavelength={18} stroke={C.inkSoft} strokeWidth={2} period={duration.tide} />
    </View>
  );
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

/** A travelling sine while the agent writes; after a few seconds a short status line fades in under them and changes now and then. */
export function TypingBubble() {
  const line = useWaitLine();
  const said = line >= 0 ? s(WAIT_LINES[line].key) : s("chat.typing");
  return (
    <Arrive style={{ alignSelf: "flex-start", gap: space[1] }}>
      <SettleIn
        level={elevation.raised}
        lift={0}
        accessible
        accessibilityLabel={said}
        accessibilityLiveRegion="polite"
        style={{
          alignSelf: "flex-start",
          height: 44,
          paddingHorizontal: space[4],
          borderRadius: radius.lg,
          borderBottomLeftRadius: radius.sm,
          backgroundColor: C.shell,
          flexDirection: "row",
          alignItems: "center",
        }}
      >
        <TypingWave />
      </SettleIn>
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
    <View style={{ alignSelf: "flex-start", maxWidth: MAX_W, flexDirection: "row", borderRadius: radius.lg, borderBottomLeftRadius: radius.sm, backgroundColor: C.shell, ...elevation.raised }}>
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
          backgroundColor: pressed ? C.sand : C.shell,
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
