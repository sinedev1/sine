/**
 * The wave chart and its timeframe pills. One smooth line, a dashed centre
 * line, an entry line, a closing line and the tint between entry and price.
 * No axis, no grid, no scrubbing. Geometry from the design's "The chart" section.
 */
import { memo } from "react";
import { View } from "react-native";
import Svg, { ClipPath, Circle, Defs, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import { Icon } from "../brand/Icon";
import { n, seriesPath } from "../brand/wave";
import { t as s } from "../strings";
import { color as C, font, space, svgTnum } from "../theme/tokens";
import { priceText } from "../lib/format";
import { timeframeById, type SeriesPoint, type TimeframeId } from "../lib/series";
import type { Side } from "../lib/trading";
import { T } from "./primitives";

export type StagePosition = {
  side: Side;
  amplitude: number;
  entry: number;
  liquidation: number | null;
  openedAt: number;
  pnl: number | null;
  /** hide numbers: show the calm hidden state instead of the result */
  pnlHidden?: boolean;
};

const PAD = { top: 28, bottom: 40 };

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

export const WaveChart = memo(function WaveChart({
  width,
  height,
  symbol,
  series,
  timeframe,
  now,
  position,
  aria,
}: {
  width: number;
  /** drawn height; the phone layout passes what fits one screen */
  height?: number;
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
  const H = height ?? (narrow ? 280 : 440);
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
        </View>
      )}
    </View>
  );
});
