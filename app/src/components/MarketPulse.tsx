/**
 * Pulse: one raised card on the market screen with what other traders are
 * doing here, each block with one job.
 *
 * - a summary sentence only when it says something no block on the card
 *   already shows (pulseSummary): with no block, the note; else usually none;
 * - top traders (Hyperliquid): one Long/Short split bar by position value and
 *   one line with the counts; with your position open here and that side's
 *   average entry known, one line setting your entry beside theirs. A tap
 *   opens a sheet listing their positions, with the rule for who counts, a
 *   caution, and the attribution;
 * - order flow: one buy/sell split bar for the trades with enough in their
 *   window to mean something (perp on Hyperliquid first, else spot on a DEX
 *   pool; see pickFlow), one line for the other when it has enough too, and a
 *   slimmer bar and one line for the order book lean;
 * - "Ask the agent" (signed in): opens the chat with a ready question about
 *   this market's pulse, which it sends once;
 * - the sources.
 *
 * Every block can be missing; a missing block is left out. With no block at
 * all the card says one sentence (a reading, else a note) or is not drawn.
 * The bars ease to their values when an answer arrives or changes (UI thread,
 * sine ease; still with reduced motion).
 */
import { memo, useCallback, useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { router } from "expo-router";
import {
  askQuestion,
  bookLine,
  entryLine,
  fromLine,
  monthLine,
  pulseView,
  splitPct,
  pickFlow,
  pulseSummary,
  topCountLine,
  traderLine,
  type FlowBar,
  type MarketPulse as Pulse,
  type PulseSide,
  type PulseTopTraders,
} from "../api/pulseContent";
import { Icon } from "../brand/Icon";
import { compactUsd, priceText } from "../lib/format";
import { PressableScale, Skeleton, sine } from "../lib/motion";
import { t as s } from "../strings";
import { color as C, duration, radius, space } from "../theme/tokens";
import { Sheet } from "./overlays";
import { Pill, ring, T } from "./primitives";
import { Surface } from "./surface";

/* ------------------------------------------------------------------ the split bar */

/**
 * Two rounded segments in one row: `share` percent in `left`, the rest in
 * `right`, a small gap between. The left segment eases to its width (640ms,
 * swell) whenever the share changes; it starts from an even split.
 */
function SplitBar({ share, height, left, right, label, faint }: { share: number; height: number; left: string; right: string; label: string; faint?: boolean }) {
  const reduced = useReducedMotion();
  const [w, setW] = useState(0);
  const v = useSharedValue(50);
  useEffect(() => {
    v.value = reduced ? share : withTiming(share, { duration: duration.slow, easing: sine.swell });
  }, [share, reduced, v]);
  const gap = height >= 8 ? 3 : 2;
  const leftStyle = useAnimatedStyle(() => ({ width: Math.max(0, ((w - gap) * v.value) / 100) }));
  return (
    <View
      accessible
      accessibilityLabel={label}
      onLayout={(e) => {
        const width = e.nativeEvent.layout.width;
        setW((cur) => (cur === width ? cur : width));
      }}
      style={{ height, flexDirection: "row", gap, opacity: faint ? 0.55 : 1 }}
    >
      <Animated.View style={[{ height, borderRadius: radius.round, backgroundColor: left }, leftStyle]} />
      <View style={{ flex: 1, minWidth: 0, height, borderRadius: radius.round, backgroundColor: right }} />
    </View>
  );
}

/** "Long 71%" on the left in teal, "Short 29%" on the right in red. */
function BarLabels({ left, right }: { left: string; right: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space[3] }} accessible={false} importantForAccessibility="no-hide-descendants">
      <T step="label" weight="semibold" tone={C.crest} figures numberOfLines={1}>
        {left}
      </T>
      <T step="label" weight="semibold" tone={C.trough} figures numberOfLines={1}>
        {right}
      </T>
    </View>
  );
}

function SectionHead({ label, right }: { label: string; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
      <T step="small" weight="medium" tone={C.inkSoft} style={{ flex: 1 }} numberOfLines={1}>
        {label}
      </T>
      {right}
    </View>
  );
}

const Divider = () => <View style={{ height: 1, backgroundColor: C.sand, marginVertical: space[4] }} accessible={false} />;

const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/* ------------------------------------------------------------------ the card */

export const MarketPulse = memo(function MarketPulse({
  symbol,
  pulse,
  loading,
  signedIn,
  side,
  entry,
}: {
  symbol: string;
  pulse: Pulse | null;
  loading: boolean;
  signedIn: boolean;
  /** the trader's open position here, if any */
  side: PulseSide | null;
  entry: number | null;
}) {
  const [sheet, setSheet] = useState(false);
  const closeSheet = useCallback(() => setSheet(false), []);
  const view = pulseView(pulse);
  const summary = pulseSummary(pulse);

  if (!pulse) return loading ? <PulseSkeleton /> : null;
  if (view.kind === "hide") return null;

  const fmt = (v: number) => priceText(symbol, v);
  const tt = pulse.top_traders;
  const book = pulse.book;
  const bookShown = !!book && book.bid_share_pct !== null;
  // the bar shows whichever window has enough trades to mean something (perp first); thin windows are left out
  const flowPick = pickFlow(pulse);
  const yours = entryLine(tt, side, entry, fmt);
  const from = fromLine(pulse);
  const ask = () => router.navigate({ pathname: "/agent", params: { market: symbol, ask: String(Date.now()), q: askQuestion(symbol, pulse) } });

  return (
    <Surface testID="pulse-card" style={{ padding: space[4] }}>
      {/* the title and when the figures are from */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <View style={{ width: 28, height: 28, borderRadius: radius.round, backgroundColor: C.sand, alignItems: "center", justifyContent: "center" }} accessible={false}>
          <Icon name="wave" size={16} color={C.ink} />
        </View>
        <T step="body" weight="medium" accessibilityRole="header" style={{ flex: 1 }}>
          {s("pulse.title")}
        </T>
        {pulse.as_of !== null && (
          <T step="label" weight="regular" tone={C.inkSoft} figures>
            {s("pulse.asOf", { time: clock(pulse.as_of) })}
          </T>
        )}
      </View>

      {summary && (
        <T testID="pulse-reading" step="body" figures style={{ marginTop: space[3] }}>
          {summary}
        </T>
      )}

      {tt && <TopTraders tt={tt} yours={yours} onPress={() => setSheet(true)} first={!summary} />}

      {(flowPick.bar || flowPick.line || bookShown) && (
        <View testID="pulse-flow" style={{ gap: space[2] }}>
          {tt ? <Divider /> : <View style={{ height: summary ? space[4] : space[3] }} />}
          <SectionHead label={s("pulse.flow")} />
          {flowPick.bar && <FlowBarBlock bar={flowPick.bar} />}
          {flowPick.line && (
            <T testID="pulse-flow-line" step="small" tone={C.inkSoft} figures>
              {flowPick.line}
            </T>
          )}
          {book && bookShown && (
            <View style={{ gap: space[1], marginTop: flowPick.bar ? space[1] : 0 }}>
              <SplitBar share={book.bid_share_pct!} height={4} left={C.crest} right={C.trough} faint label={bookLine(book) ?? ""} />
              <T step="small" tone={C.inkSoft} figures>
                {bookLine(book)}
              </T>
            </View>
          )}
        </View>
      )}

      {/* ask, and where it comes from */}
      {(signedIn || from) && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[3], marginTop: space[4] }}>
          {signedIn && (
            <Pill variant="small" icon="agent" label={s("market.askAgent")} accessibilityLabel={s("pulse.askLabel", { market: symbol })} onPress={ask} />
          )}
          {from && (
            <T step="label" weight="regular" tone={C.inkSoft} numberOfLines={2} style={{ flex: 1, textAlign: signedIn ? "right" : "left" }}>
              {from}
            </T>
          )}
        </View>
      )}

      {tt && <TopTradersSheet visible={sheet} tt={tt} symbol={symbol} attribution={pulse.attribution} notes={pulse.notes} onClose={closeSheet} />}
    </Surface>
  );
});

/** The buy/sell split for the trades picked by pickFlow, labelled with what they are and their window. */
function FlowBarBlock({ bar }: { bar: FlowBar }) {
  const [buy, sell] = splitPct(bar.share);
  return (
    <View testID={`pulse-flow-${bar.kind}`} style={{ gap: space[1] }}>
      <BarLabels left={s("pulse.buys", { pct: buy })} right={s("pulse.sells", { pct: sell })} />
      <SplitBar share={bar.share} height={10} left={C.crest} right={C.trough} label={s("pulse.flowBar", { label: bar.label, buy, sell })} />
      <T step="small" tone={C.inkSoft} figures>
        {bar.label}
      </T>
    </View>
  );
}

/** The top traders block: the split bar, the counts, your entry beside theirs. A tap opens the list. */
function TopTraders({ tt, yours, onPress, first }: { tt: PulseTopTraders; yours: string | null; onPress: () => void; first: boolean }) {
  const share = tt.long_share_pct;
  const [long, short] = share !== null ? splitPct(share) : [0, 0];
  const count = topCountLine(tt);
  return (
    <PressableScale
      testID="pulse-top"
      scaleTo={0.98}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${s("pulse.topTraders")}. ${share !== null ? `${s("pulse.topBar", { long, short })}. ` : ""}${count}.${yours ? ` ${yours}` : ""}`}
      accessibilityHint={s("pulse.openTraders")}
      style={(st) => [{ marginTop: first ? space[3] : space[4], gap: space[2], borderRadius: radius.md }, ring(st.focused)]}
    >
      <SectionHead label={s("pulse.topTraders")} right={<Icon name="chevron-right" size={16} color={C.inkSoft} />} />
      {share !== null && (
        <View style={{ gap: space[1] }}>
          <BarLabels left={s("pulse.long", { pct: long })} right={s("pulse.short", { pct: short })} />
          <SplitBar share={share} height={10} left={C.crest} right={C.trough} label={s("pulse.topBar", { long, short })} />
        </View>
      )}
      <T step="small" tone={C.inkSoft} figures>
        {count}
      </T>
      {yours && (
        <T testID="pulse-yours" step="small" weight="medium" figures>
          {yours}
        </T>
      )}
    </PressableScale>
  );
}

/** The list behind the top traders block: who counts, each position, a caution, the attribution. */
function TopTradersSheet({
  visible,
  tt,
  symbol,
  attribution,
  notes,
  onClose,
}: {
  visible: boolean;
  tt: PulseTopTraders;
  symbol: string;
  attribution: string;
  notes: string[];
  onClose: () => void;
}) {
  const fmt = (v: number) => priceText(symbol, v);
  return (
    <Sheet visible={visible} title={s("pulse.sheetTitle")} onClose={onClose} testID="pulse-sheet">
      <View style={{ gap: space[1], paddingBottom: space[3] }}>
        {tt.cohort_rule ? (
          <T step="small" tone={C.inkSoft}>
            {tt.cohort_rule}
          </T>
        ) : null}
        <T step="small" weight="medium" figures>
          {s("pulse.sheetCounts", { long: tt.long_count, short: tt.short_count, flat: tt.flat_count })}
        </T>
        {tt.avg_long_entry !== null && (
          <T step="small" tone={C.inkSoft} figures>
            {s("pulse.avgLong", { price: fmt(tt.avg_long_entry) })}
          </T>
        )}
        {tt.avg_short_entry !== null && (
          <T step="small" tone={C.inkSoft} figures>
            {s("pulse.avgShort", { price: fmt(tt.avg_short_entry) })}
          </T>
        )}
      </View>

      {tt.traders.length === 0 ? (
        <T step="small" tone={C.inkSoft} style={{ paddingVertical: space[3] }}>
          {s("pulse.noTraders")}
        </T>
      ) : (
        tt.traders.map((tr, i) => {
          const tone = tr.side === "long" ? C.crest : C.trough;
          const second = traderLine(tr, fmt);
          const month = monthLine(tr);
          const sideWord = tr.side === "long" ? s("ticket.sideLong") : s("ticket.sideShort");
          return (
            <View
              key={`${tr.address || tr.label}-${i}`}
              accessible
              accessibilityLabel={[tr.label, sideWord, compactUsd(tr.size_usd), second, month].filter(Boolean).join(", ")}
              style={{ paddingVertical: space[3], gap: 2, borderTopWidth: 1, borderTopColor: C.sand }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                <T step="body" weight="medium" figures numberOfLines={1} style={{ flexShrink: 1 }}>
                  {tr.label}
                </T>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                  <Icon name={tr.side === "long" ? "long" : "short"} size={14} color={tone} />
                  <T step="small" weight="medium" tone={tone}>
                    {sideWord}
                  </T>
                </View>
                <View style={{ flex: 1 }} />
                <T step="body" weight="medium" figures numberOfLines={1}>
                  {compactUsd(tr.size_usd)}
                </T>
              </View>
              {second ? (
                <T step="small" tone={C.inkSoft} figures>
                  {second}
                </T>
              ) : null}
              {month && (
                <T step="small" tone={C.inkSoft} figures>
                  {month}
                </T>
              )}
            </View>
          );
        })
      )}

      <View style={{ gap: space[2], paddingTop: space[3], borderTopWidth: 1, borderTopColor: C.sand }}>
        <T step="small" weight="medium">
          {s("pulse.caution", { source: tt.source })}
        </T>
        {notes.map((n) => (
          <T key={n} step="small" tone={C.inkSoft}>
            {n}
          </T>
        ))}
        {attribution ? (
          <T step="small" tone={C.inkSoft}>
            {attribution}
          </T>
        ) : null}
      </View>
    </Sheet>
  );
}

/** A quiet card shape while the first answer loads. */
function PulseSkeleton() {
  return (
    <Surface testID="pulse-loading" accessibilityLabel={s("pulse.loading")} style={{ padding: space[4], gap: space[3] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        <Skeleton width={28} height={28} round />
        <Skeleton width={72} height={16} />
      </View>
      <Skeleton width="100%" height={10} round />
      <Skeleton width={180} height={12} />
      <Skeleton width="100%" height={10} round />
    </Surface>
  );
}
