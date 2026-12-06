/**
 * "Ask about this move": under the chart once a candle is selected (hold on
 * the chart, then let go). It names the candle (its time and close) and offers
 * a few ready questions; one tap opens the Agent tab with that question sent.
 *
 * The question goes out with the market and the candle's stretch of time
 * (`chart: { interval, from, to }`, from the candle's open to its close), so
 * the backend reads those candles for the agent; "How did this affect my
 * position?" (only with a position open) also names the position. The tab is
 * opened the way the Pulse card does it (params market, ask, q); the extra
 * context travels through prepareQuestion (api/chat).
 *
 * The close button clears the selection, as does a single tap on the chart.
 */
import { View, type ViewStyle } from "react-native";
import { router } from "expo-router";
import { Icon } from "../brand/Icon";
import { prepareQuestion } from "../api/chat";
import type { Candle, CandleInterval } from "../api/candles";
import { candleWindow, INTERVAL_MS } from "../lib/chartView";
import { priceText } from "../lib/format";
import { Arrive, PressableScale } from "../lib/motion";
import { t as s, type StringKey } from "../strings";
import { color as C, radius, space } from "../theme/tokens";
import { Card } from "./surface";
import { ring, T } from "./primitives";

/** The candle's time as the chart labels it: the day for daily candles, else the day and time. */
export function candleTimeText(t: number, interval: CandleInterval): string {
  const d = new Date(t);
  return INTERVAL_MS[interval] >= INTERVAL_MS["1d"]
    ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The Agent tab with this question sent about this market (a new ask key each time, as the Pulse card does). */
function openAgent(market: string, q: string) {
  router.navigate({ pathname: "/agent", params: { market, ask: String(Date.now()), q } });
}

export function AskChart({
  symbol,
  candle,
  interval,
  positionId,
  onClose,
}: {
  symbol: string;
  candle: Candle;
  interval: CandleInterval;
  /** the trader's open position here, if any */
  positionId: string | null;
  onClose: () => void;
}) {
  const questions: StringKey[] = ["ask.what", "ask.others", ...(positionId ? (["ask.mine"] as StringKey[]) : [])];
  const ask = (key: StringKey) => {
    const q = s(key);
    prepareQuestion(q, symbol, { chart: candleWindow(candle.t, interval), ...(key === "ask.mine" && positionId ? { position_id: positionId } : {}) });
    openAgent(symbol, q);
    onClose();
  };
  return (
    <Arrive small style={{ marginTop: space[2] }}>
      <Card testID="ask-chart" style={{ paddingTop: space[2], paddingBottom: space[1] }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
          <Icon name="agent" size={16} color={C.hero} />
          <View style={{ flex: 1 }}>
            <T step="small" weight="medium">
              {s("ask.title")}
            </T>
            <T step="label" weight="regular" tone={C.inkSoft} figures>
              {s("ask.candle", { time: candleTimeText(candle.t, interval), close: priceText(symbol, candle.c) })}
            </T>
          </View>
          <PressableScale
            testID="ask-chart-close"
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={s("ask.close")}
            style={(st) => [{ width: 44, height: 44, marginRight: -space[2], alignItems: "center", justifyContent: "center", borderRadius: radius.round } as ViewStyle, ring(st.focused)]}
          >
            <Icon name="close" size={18} color={C.inkSoft} />
          </PressableScale>
        </View>
        {questions.map((key) => (
          <PressableScale
            key={key}
            testID={`ask-chart-${key}`}
            scaleTo={0.98}
            haptic="selection"
            onPress={() => ask(key)}
            accessibilityRole="button"
            accessibilityLabel={s(key)}
            accessibilityHint={s("ask.hint")}
            style={(st) => [
              { minHeight: 44, flexDirection: "row", alignItems: "center", gap: space[2], borderTopWidth: 1, borderTopColor: C.sand, paddingVertical: space[2] } as ViewStyle,
              ring(st.focused),
            ]}
          >
            <T step="small" tone={C.hero} weight="medium" style={{ flex: 1 }}>
              {s(key)}
            </T>
            <Icon name="send" size={16} color={C.hero} />
          </PressableScale>
        ))}
      </Card>
    </Arrive>
  );
}
