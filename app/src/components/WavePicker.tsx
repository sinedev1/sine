/**
 * The row of waves: glyph, name, price, 24 hour change and a small line.
 * On a phone it scrolls sideways; cells are 168pt wide; the chosen wave is kept in view.
 */
import { useEffect, useRef, type ComponentRef } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Svg, { Line, Path } from "react-native-svg";
import { Icon } from "../brand/Icon";
import { MarketGlyph } from "../brand/MarketGlyph";
import { seriesPath } from "../brand/wave";
import type { MarketSummary } from "../api/types";
import { t as s } from "../strings";
import { color as C, space } from "../theme/tokens";
import { pctFromPct, priceText } from "../lib/format";
import { waveName } from "../lib/markets";
import { placeholderSeries, thin } from "../lib/series";
import { ring, T } from "./primitives";

const CELL = 168;
const SPARK = { w: 112, h: 32 };

function Spark({ m, now, real }: { m: MarketSummary; now: number; real?: number[] }) {
  if (m.price_usd === null) return null;
  const values = real && real.length > 1 ? thin([...real.slice(0, -1), m.price_usd]) : placeholderSeries({
    symbol: m.symbol,
    timeframe: "1d",
    now,
    price: m.price_usd,
    change24hPct: m.change_24h_pct,
    typicalDailyMovePct: m.typical_daily_move_pct,
  })
    .filter((_, i) => i % 6 === 0 || i === 287)
    .map((p) => p.price);
  const d = seriesPath(values, { x0: 2, x1: SPARK.w - 4, top: 4, bottom: SPARK.h - 4 });
  const mn = Math.min(...values);
  const mx = Math.max(...values);
  const ly = SPARK.h - 4 - ((values[values.length - 1] - mn) / (mx - mn || 1)) * (SPARK.h - 8);
  // drawn at 64 by 28: scale the 112 by 32 box without stretching the stroke much
  return (
    <Svg width={64} height={28} viewBox={`0 0 ${SPARK.w} ${SPARK.h}`} preserveAspectRatio="none">
      <Path d={d} fill="none" stroke={C.ink} strokeWidth={2.2} strokeLinecap="round" />
      <Line x1={SPARK.w - 4} x2={SPARK.w - 4} y1={ly} y2={ly} stroke={C.ink} strokeWidth={6} strokeLinecap="round" />
    </Svg>
  );
}

export function WavePicker({
  markets,
  selected,
  onSelect,
  now,
  sparks,
}: {
  /** real 24 hour prices per market from the history endpoint; placeholder lines where missing */
  sparks?: Record<string, number[]> | null;
  markets: MarketSummary[];
  selected: string;
  onSelect: (symbol: string) => void;
  now: number;
}) {
  const ref = useRef<ComponentRef<typeof ScrollView>>(null);
  const index = markets.findIndex((m) => m.symbol === selected);
  useEffect(() => {
    if (index > 0) ref.current?.scrollTo({ x: Math.max(0, index * CELL - space[4]), animated: false });
  }, [index]);
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: C.ink }} accessibilityLabel={s("market.pickerTitle")}>
      <ScrollView
        ref={ref}
        horizontal
        showsHorizontalScrollIndicator={false}
        snapToInterval={CELL}
        decelerationRate="fast"
      >
        {markets.map((m, i) => {
          const on = m.symbol === selected;
          const chg = m.change_24h_pct;
          const up = (chg ?? 0) >= 0;
          const price = m.price_usd === null ? "No price yet" : priceText(m.symbol, m.price_usd);
          const label =
            `${waveName(m.symbol)}, ${m.price_usd === null ? "price not available" : price}` +
            (chg === null ? "" : `, ${up ? s("extra.rising") : s("extra.falling")} ${pctFromPct(Math.abs(chg))} in the last 24 hours`);
          return (
            <Pressable
              key={m.symbol}
              onPress={() => onSelect(m.symbol)}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: on }}
              style={(st) => [
                {
                  width: CELL,
                  paddingVertical: space[3],
                  paddingHorizontal: space[4],
                  gap: space[1],
                  backgroundColor: on || (st as { hovered?: boolean }).hovered ? C.sand : "transparent",
                  borderLeftWidth: i === 0 ? 0 : 1,
                  borderLeftColor: C.stone,
                },
                ring((st as { focused?: boolean }).focused, -3),
              ]}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                <MarketGlyph symbol={m.symbol} size={28} />
                <T step="small" weight="medium" numberOfLines={1}>
                  {waveName(m.symbol)}
                </T>
              </View>
              <T step="bodyL" weight="medium" figures numberOfLines={1} style={{ letterSpacing: -0.19, lineHeight: 23 }}>
                {price}
              </T>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[2] }}>
                {chg !== null ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
                    <Icon name={up ? "arrow-up" : "arrow-down"} size={14} color={up ? C.crest : C.trough} />
                    <T step="small" weight="medium" tone={up ? C.crest : C.trough} figures>
                      {pctFromPct(Math.abs(chg))}
                    </T>
                  </View>
                ) : (
                  <View />
                )}
                <Spark m={m} now={now} real={sparks?.[m.symbol]} />
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
