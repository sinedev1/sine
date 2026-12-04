/**
 * The price stage: market head, timeframe pills, the big price with small cents,
 * the position result, the meta lines (24 hour change, how common the move is,
 * the pull to centre) and the chart. One smooth line, a dashed centre line, an
 * entry line, a closing line and the tint between entry and price. No axis,
 * no grid, no scrubbing. Geometry from the design's "The chart" section.
 */
import { useState } from "react";
import { useWindowDimensions, View } from "react-native";
import Svg, { ClipPath, Circle, Defs, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import { Icon } from "../brand/Icon";
import { MarketGlyph } from "../brand/MarketGlyph";
import { n, seriesPath } from "../brand/wave";
import { t as s } from "../strings";
import { color as C, font, space, svgTnum, text as typeText } from "../theme/tokens";
import { pctFromPct, pnlText, priceParts, priceText } from "../lib/format";
import { waveName } from "../lib/markets";
import { TIMEFRAMES, timeframeById, type SeriesPoint, type TimeframeId } from "../lib/series";
import type { Side } from "../lib/trading";
import { Badge, Pill, T } from "./primitives";
import { Tip } from "./overlays";
import { HiddenValue } from "./controls";

export type StagePosition = {
  side: Side;
  amplitude: number;
  entry: number;
  liquidation: number | null;
  openedAt: number;
  pnl: number | null;
  /** hide numbers: show the calm hidden state instead of the result */
  pnlHidden?: boolean;
  sample?: boolean;
};

export type PriceStageProps = {
  symbol: string;
  price: number;
  change24hPct: number | null;
  /** the API's own sentence: "A daily drop of 2.3% or more happens about once every 4 days for SOL." */
  moveSentence: string | null;
  fundingRatePct: number | null;
  firstView: boolean;
  timeframe: TimeframeId;
  onTimeframe: (id: TimeframeId) => void;
  series: SeriesPoint[];
  /** true while the line is the placeholder */
  illustrative: boolean;
  /** a plain note about the line (e.g. the history is coarser than asked for) */
  seriesNote?: string | null;
  now: number;
  position?: StagePosition | null;
};

const PAD = { top: 28, bottom: 40 };
const TF_LABEL = { "15m": "extra.timeframe.15m", "1h": "extra.timeframe.1h", "1d": "extra.timeframe.1d" } as const;

function Halo({ x, y, label, fill }: { x: number; y: number; label: string; fill: string }) {
  const common = { x, y, fontSize: 13, fontFamily: font.medium, ...svgTnum };
  return (
    <G>
      <SvgText {...common} stroke={C.paper} strokeWidth={5} strokeLinejoin="round" fill={C.paper}>
        {label}
      </SvgText>
      <SvgText {...common} fill={fill}>
        {label}
      </SvgText>
    </G>
  );
}

function ChartLabel({ x, y, label, anchor = "start" }: { x: number; y: number; label: string; anchor?: "start" | "middle" | "end" }) {
  return (
    <SvgText x={x} y={y} fontSize={13} fontFamily={font.medium} fill={C.inkSoft} textAnchor={anchor} {...svgTnum}>
      {label}
    </SvgText>
  );
}

function Chart({
  width,
  symbol,
  series,
  timeframe,
  now,
  position,
  aria,
}: {
  width: number;
  symbol: string;
  series: SeriesPoint[];
  timeframe: TimeframeId;
  now: number;
  position?: StagePosition | null;
  aria: string;
}) {
  const tf = timeframeById(timeframe);
  const W = Math.max(280, width);
  const narrow = W < 640;
  const H = narrow ? 280 : 440;
  const padR = narrow ? 72 : 104;
  const x0 = 0;
  const x1 = W - padR;
  const top = PAD.top;
  const bottom = H - PAD.bottom;
  const values = series.map((p) => p.price);
  const centres = series.map((p) => p.centre);
  let lo = Math.min(...values, ...centres);
  let hi = Math.max(...values, ...centres);
  const pos = position ?? null;
  if (pos) {
    lo = Math.min(lo, pos.entry);
    hi = Math.max(hi, pos.entry);
  }
  const span0 = hi - lo || hi * 0.001;
  const liq = pos?.liquidation ?? null;
  const liqInside = liq !== null && liq > lo - span0 * 0.9 && liq < hi + span0 * 0.9;
  if (liq !== null && liqInside) {
    lo = Math.min(lo, liq);
    hi = Math.max(hi, liq);
  }
  const span = hi - lo || hi * 0.001;
  const min = lo - span * 0.14;
  const max = hi + span * 0.14;
  const y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - top);
  const xAt = (time: number) => x0 + ((time - (now - tf.ms)) / tf.ms) * (x1 - x0);
  const box = { x0, x1, top, bottom };
  const line = seriesPath(values, box, { min, max });
  const centre = seriesPath(centres, box, { min, max });
  const lastY = y(values[values.length - 1]);
  const centreY = y(centres[centres.length - 1]);

  let overlay = null;
  let labels = null;
  if (pos) {
    const yE = y(pos.entry);
    const xOpen = Math.max(x0, Math.min(x1, xAt(pos.openedAt)));
    const good = C.crestSoft;
    const bad = C.troughSoft;
    const aboveFill = pos.side === "crest" ? good : bad;
    const belowFill = pos.side === "crest" ? bad : good;
    const area = `${line}L${n(x1)} ${n(yE)}L${n(x0)} ${n(yE)}Z`;
    const yL = liq !== null && liqInside ? y(liq) : null;
    overlay = (
      <G>
        <Defs>
          <ClipPath id={`above-${symbol}`}>
            <Rect x={xOpen} y={0} width={Math.max(0, x1 - xOpen)} height={Math.max(0, yE)} />
          </ClipPath>
          <ClipPath id={`below-${symbol}`}>
            <Rect x={xOpen} y={yE} width={Math.max(0, x1 - xOpen)} height={Math.max(0, H - yE)} />
          </ClipPath>
        </Defs>
        <Path d={area} fill={aboveFill} clipPath={`url(#above-${symbol})`} />
        <Path d={area} fill={belowFill} clipPath={`url(#below-${symbol})`} />
        <Line x1={x0} x2={x1} y1={yE} y2={yE} stroke={C.ink} strokeWidth={1} />
        {yL !== null && (
          <Line x1={x0} x2={x1} y1={yL} y2={yL} stroke={C.trough} strokeWidth={1.5} strokeDasharray="2 6" strokeLinecap="round" />
        )}
      </G>
    );
    labels = (
      <G>
        <Halo x={x0} y={yE - 10} label={`${s("extra.entryLine")} ${priceText(symbol, pos.entry)}`} fill={C.ink} />
        {yL !== null && <Halo x={x0} y={yL - 10} label={`${s("ticket.liquidation")} ${priceText(symbol, liq!)}`} fill={C.trough} />}
      </G>
    );
  }

  return (
    <View>
      <View accessible accessibilityRole="image" accessibilityLabel={aria}>
      <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
        {overlay}
        <Path d={centre} fill="none" stroke={C.inkSoft} strokeWidth={1.5} strokeDasharray="6 8" strokeLinecap="round" />
        <ChartLabel x={x1 + 16} y={centreY + 4} label={s("extra.centre")} />
        <Path d={line} fill="none" stroke={C.ink} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
        {pos && pos.openedAt > now - tf.ms && (
          <Circle cx={xAt(pos.openedAt)} cy={y(pos.entry)} r={5} fill={C.paper} stroke={C.ink} strokeWidth={2} />
        )}
        <Line x1={x1} x2={x1} y1={lastY} y2={bottom + 8} stroke={C.stone} strokeWidth={1} />
        <Circle cx={x1} cy={lastY} r={7} fill={C.ink} />
        {labels}
        <ChartLabel x={x0} y={H - 12} label={tf.ago} />
        <ChartLabel x={x1} y={H - 12} label={s("extra.now")} anchor="middle" />
      </Svg>
      </View>
      {pos && liq !== null && !liqInside && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space[2], marginTop: space[2] }}>
          <Icon name={liq < lo ? "arrow-down" : "arrow-up"} size={16} color={C.trough} />
          <T step="small" weight="medium" tone={C.trough} figures style={{ flexShrink: 1 }}>
            {s("ticket.liquidation")} {priceText(symbol, liq)}, {liq < lo ? s("extra.belowChart") : s("extra.aboveChart")}
          </T>
          <Tip label={s("ticket.liquidation")} text={s("tip.liquidation")} />
        </View>
      )}
    </View>
  );
}

export function PriceStage(p: PriceStageProps) {
  const { width: winW } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const rising = (p.change24hPct ?? 0) >= 0;
  const parts = priceParts(p.symbol, p.price);
  // the big price: clamp(3.25rem, 16vw, 4.5rem) on a phone
  const bigSize = Math.max(52, Math.min(72, winW * 0.16));
  const pos = p.position ?? null;
  const posUp = pos?.pnl != null ? pos.pnl >= 0 : true;
  const rate = p.fundingRatePct;
  const pullValue =
    rate === null
      ? s("app.pullUnknown")
      : rate === 0
        ? s("app.pullFlat")
        : s(rate > 0 ? "app.pullCrestPays" : "app.pullTroughPays", { rate: pctFromPct(Math.abs(rate), 3) });
  const pullLabel = p.firstView ? s("app.pullFirst") : s("app.pull");
  const aria =
    `${waveName(p.symbol)}, ${priceText(p.symbol, p.price)}` +
    (p.change24hPct === null
      ? ""
      : `, ${rising ? s("extra.rising") : s("extra.falling")} ${pctFromPct(Math.abs(p.change24hPct))} over the last 24 hours`) +
    `. Line shows ${s(TF_LABEL[p.timeframe])}` +
    (p.illustrative ? ", illustrative." : ".");

  return (
    <View style={{ paddingTop: space[5], paddingHorizontal: space[4], paddingBottom: space[4] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space[3] }}>
        <MarketGlyph symbol={p.symbol} size={32} />
        <T step="subtitle" accessibilityRole="header">
          {waveName(p.symbol)}
        </T>
      </View>
      <View style={{ flexDirection: "row", gap: space[1], marginTop: space[4] }} accessibilityLabel={s("extra.timeframe.label")}>
        {TIMEFRAMES.map((x) => (
          <Pill
            key={x.id}
            variant="quiet"
            selected={x.id === p.timeframe}
            label={s(TF_LABEL[x.id])}
            onPress={() => p.onTimeframe(x.id)}
          />
        ))}
      </View>

      <View style={{ marginTop: space[4], gap: space[3] }}>
        <T
          accessibilityLabel={`${s("market.price")} ${priceText(p.symbol, p.price)}`}
          numberOfLines={1}
          style={[typeText("displayXl", { size: bigSize }), { fontVariant: ["tabular-nums"] }]}
        >
          {parts.whole}
          <T
            style={{
              fontSize: bigSize * 0.42,
              letterSpacing: bigSize * 0.42 * -0.02,
              color: C.inkSoft,
              fontFamily: font.medium,
              fontVariant: ["tabular-nums"],
            }}
          >
            {" ".repeat(0)}
            {parts.fraction}
          </T>
        </T>
        {pos && (
          <View style={{ gap: space[1] }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
              <Icon name={pos.side} size={20} color={pos.side === "crest" ? C.crest : C.trough} />
              <T step="small" weight="medium" tone={pos.side === "crest" ? C.crest : C.trough} figures>
                {pos.side === "crest" ? s("pos.onCrest") : s("pos.inTrough")}, {pos.amplitude}×
              </T>
              {pos.sample && <Badge label={s("app.sampleBadge")} />}
            </View>
            {pos.pnlHidden ? (
              <HiddenValue step="subtitle" />
            ) : pos.pnl !== null ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
                <Icon name={posUp ? "arrow-up" : "arrow-down"} size={28} color={posUp ? C.crest : C.trough} />
                <T
                  figures
                  numberOfLines={1}
                  style={[typeText("headline", { size: 28 }), { color: posUp ? C.crest : C.trough, lineHeight: 30 }]}
                >
                  {pnlText(pos.pnl)}
                </T>
              </View>
            ) : null}
          </View>
        )}
      </View>

      <View style={{ marginTop: space[4], gap: space[1] }}>
        {p.change24hPct !== null && (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: space[3], rowGap: space[1] }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
              <Icon name={rising ? "arrow-up" : "arrow-down"} size={18} color={rising ? C.crest : C.trough} />
              <T step="small" weight="medium" tone={rising ? C.crest : C.trough} figures>
                {rising ? s("extra.rising") : s("extra.falling")} {pctFromPct(Math.abs(p.change24hPct))}
              </T>
            </View>
            <T step="small" tone={C.inkSoft}>
              {s("market.change24h")}
            </T>
          </View>
        )}
        {p.moveSentence && (
          <T step="small" tone={C.inkSoft} figures>
            {p.moveSentence}
          </T>
        )}
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[1] }}>
          <T step="small" weight="medium">
            {pullLabel}
          </T>
          <Tip label={s("market.funding")} text={s("app.tipPull")} />
          <T step="small" weight="medium" figures>
            {pullValue}
          </T>
        </View>
      </View>

      <View style={{ marginTop: space[4] }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {width > 0 && p.series.length > 1 && (
          <Chart
            width={width}
            symbol={p.symbol}
            series={p.series}
            timeframe={p.timeframe}
            now={p.now}
            position={pos}
            aria={aria}
          />
        )}
        {(p.illustrative || p.seriesNote) && (
          <T step="small" tone={C.inkSoft} style={{ marginTop: space[2] }}>
            {p.illustrative ? s("app.illustrativeLine") : p.seriesNote}
          </T>
        )}
      </View>
    </View>
  );
}
