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
import { Pressable, Text, View, type ViewStyle } from "react-native";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { messageMarket } from "../../api/cards";
import { paragraphs } from "../../api/chatContent";
import { alertFigure, clockTime, isCritical, type AlertState } from "../../api/chatThread";
import { Icon } from "../../brand/Icon";
import { pctFromPct, priceText } from "../../lib/format";
import { Arrive, PressableScale, SettleIn } from "../../lib/motion";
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
export function AgentBubble({ text, fresh, footer, stamp }: { text: string; fresh?: boolean; footer?: ReactNode; stamp?: string | null }) {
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
      {stamp ? (
        <T step="label" weight="regular" tone={C.inkSoft} figures style={{ paddingLeft: space[2], marginTop: -2 }}>
          {stamp}
        </T>
      ) : null}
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
      {/* the status line's room is kept from the start, so nothing above moves when it appears */}
      <View style={{ height: 20, paddingLeft: space[2], justifyContent: "center" }}>
        {line >= 0 && (
          <Arrive key={line} small>
            <T step="small" tone={C.inkSoft} numberOfLines={1} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
              {said}
            </T>
          </Arrive>
        )}
      </View>
    </Arrive>
  );
}

/** Long observation text collapses to this many characters behind an explicit "More". */
const COLLAPSE_AT = { current: 140, past: 90 } as const;

/**
 * An agent note in the thread. Critical risk (near liquidation, a line in the
 * plan reached, liquidated) gets a terracotta edge, a risk icon, the key
 * figure as it was when seen ("3.1% from liquidation · Liq. $57.64") and
 * "View position"; observations stay quiet. Every note says when it was seen.
 * A note superseded by a newer one of the same kind, or about a position no
 * longer open, is shown as past ("Earlier", "Position closed"): no edge, no
 * key figure, on the page colour. Text never ends in "…" without "More".
 * Tap shows why it fired. Dismissing hides it here only.
 */
export function AlertBubble({
  m,
  state = "current",
  onPress,
  onOpen,
  onDismiss,
}: {
  m: AgentMessage;
  state?: AlertState;
  onPress?: () => void;
  onOpen?: (market: string) => void;
  onDismiss?: () => void;
}) {
  const market = messageMarket(m);
  const past = state !== "current";
  const critical = isCritical(m) && !past;
  const figure = critical ? alertFigure(m) : null;
  const [open, setOpen] = useState(false);
  const long = !critical && m.body.length > (past ? COLLAPSE_AT.past : COLLAPSE_AT.current);
  const lines = long && !open ? (past ? 2 : 3) : undefined;
  const seen = s("chat.seen", { time: clockTime(m.created_at) });
  const tag = state === "earlier" ? s("chat.alertEarlier") : state === "closed" ? s("chat.alertClosed") : null;
  const right = onDismiss ? space[3] : 0;
  return (
    <View
      style={[
        { alignSelf: "flex-start", maxWidth: MAX_W, flexDirection: "row", overflow: "hidden", borderRadius: radius.lg, borderBottomLeftRadius: radius.sm },
        critical ? { width: MAX_W } : null,
        past ? { backgroundColor: C.paper, borderWidth: 1, borderColor: C.sand } : { backgroundColor: C.shell, ...elevation.raised },
      ]}
    >
      {critical && <View style={{ width: 4, backgroundColor: C.trough }} accessible={false} />}
      <Pressable
        testID="chat-alert"
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole={onPress ? "button" : undefined}
        accessibilityLabel={[critical ? s("chat.alertRisk") : tag, m.title].filter(Boolean).join(": ")}
        accessibilityHint={onPress ? s("ev.open") : undefined}
        style={({ pressed }) => ({
          flex: critical ? 1 : undefined,
          flexShrink: 1,
          paddingTop: space[3] - 2,
          paddingBottom: space[3],
          paddingLeft: critical ? space[3] : space[4],
          paddingRight: onDismiss ? space[1] : space[4],
          backgroundColor: pressed ? C.sand : "transparent",
          gap: space[1],
        })}
      >
        {tag && (
          <T step="label" weight="medium" tone={C.inkSoft}>
            {tag}
          </T>
        )}
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space[2] }}>
          <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: space[2], paddingTop: 2 }}>
            {critical ? <TriangleAlert size={16} color={C.trough} strokeWidth={2.2} /> : <Icon name={past ? "history" : "wave"} size={14} color={C.inkSoft} />}
            <T step="body" weight="medium" tone={past ? C.inkSoft : C.ink} style={{ flexShrink: 1 }}>
              {m.title}
            </T>
          </View>
          {onDismiss && (
            <View style={{ marginTop: -10, marginRight: -6, marginBottom: -10 }}>
              <IconButton icon="close" iconSize={16} size={44} color={C.inkSoft} hoverFill={C.stone} label={s("chat.alertDismiss")} onPress={onDismiss} />
            </View>
          )}
        </View>
        {figure && (
          <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: space[2], paddingRight: right }}>
            <T step="section" tone={C.trough} figures>
              {s("chat.alertLiq", { pct: pctFromPct(figure.pct, 1) })}
            </T>
            {figure.price !== null && (
              <T step="small" tone={C.inkSoft} figures>
                {s("chat.alertLiqPrice", { price: market ? priceText(market, figure.price) : `$${figure.price}` })}
              </T>
            )}
          </View>
        )}
        <T step="small" tone={C.inkSoft} figures numberOfLines={lines} style={{ paddingRight: right }}>
          {m.body}
        </T>
        {long && (
          <Pressable
            onPress={() => setOpen((o) => !o)}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
            style={{ alignSelf: "flex-start" }}
          >
            <T step="small" weight="medium" tone={C.hero}>
              {open ? s("chat.less") : s("chat.more")}
            </T>
          </Pressable>
        )}
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[3], marginTop: critical ? space[1] : 0, paddingRight: right }}>
          {critical && market && onOpen && (
            <PressableScale
              testID="chat-alert-view"
              haptic="selection"
              onPress={() => onOpen(market)}
              accessibilityRole="button"
              accessibilityLabel={s("chat.viewPosition")}
              accessibilityHint={s("chat.viewPositionHint")}
              hitSlop={{ top: 6, bottom: 6 }}
              style={(st) => ({ minHeight: 32, justifyContent: "center", paddingHorizontal: space[3], borderRadius: radius.round, backgroundColor: st.pressed || st.hovered ? C.stone : C.sand }) as ViewStyle}
            >
              <T step="small" weight="medium">
                {s("chat.viewPosition")}
              </T>
            </PressableScale>
          )}
          <T step="label" weight="regular" tone={C.inkSoft} figures>
            {[market, seen].filter(Boolean).join(" · ")}
          </T>
        </View>
      </Pressable>
    </View>
  );
}
