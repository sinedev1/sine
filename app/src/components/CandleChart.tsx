/**
 * The market chart as candles, in sine's own drawing: teal candles
 * for a rise, red for a fall, thin wicks, small rounded bodies.
 * Faint guides at round prices (see lib/ticks) on the right, a dashed line and a pill for
 * the price now, and a labelled entry line (and the closing line when it is
 * in range) when a position is open. Press and hold to read one candle.
 */
import { memo, useRef, useState, type ComponentRef } from "react";
import { PanResponder, Platform, View, type GestureResponderEvent } from "react-native";
import Svg, { G, Line, Rect, Text as SvgText } from "react-native-svg";
import { CANDLE_INTERVALS, type Candle, type CandleInterval } from "../api/candles";
import { t as s } from "../strings";
import { color as C, font, svgTnum } from "../theme/tokens";
import { priceText, tickText } from "../lib/format";
import { niceTicks } from "../lib/ticks";
import { haptic } from "../lib/motion";
import { Segmented } from "./controls";
import type { StagePosition } from "./WaveChart";

const PAD = { top: 16, bottom: 16, right: 64 };
const VISIBLE = 56;

function Halo({ x, y, label, fill, anchor = "start" }: { x: number; y: number; label: string; fill: string; anchor?: "start" | "end" }) {
  const common = { x, y, fontSize: 12, fontFamily: font.medium, textAnchor: anchor, ...svgTnum };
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

/** Memoized: the market screen re-renders on every poll; the chart redraws only when its own props change. */
export const CandleChart = memo(function CandleChart({
  width,
  height,
  symbol,
  candles: all,
  price,
  position,
  onScrub,
  aria,
}: {
  width: number;
  height: number;
  symbol: string;
  candles: Candle[];
  /** the live price; the last candle's close when not given */
  price: number | null;
  position?: StagePosition | null;
  /** the candle under a held finger, null when released */
  onScrub?: (c: Candle | null) => void;
  aria: string;
}) {
  const candles = all.slice(-VISIBLE);
  const [held, setHeld] = useState<number | null>(null);
  const box = useRef<ComponentRef<typeof View>>(null);
  const origin = useRef(0);
  const W = Math.max(240, width);
  const H = height;
  const x1 = W - PAD.right;
  const slot = x1 / VISIBLE;
  const bodyW = Math.max(2, slot * 0.62);
  const now = price ?? candles[candles.length - 1]?.c ?? 0;

  let lo = Math.min(...candles.map((c) => c.l), now);
  let hi = Math.max(...candles.map((c) => c.h), now);
  const span0 = hi - lo || hi * 0.001;
  const entry = position?.entry ?? null;
  const entryIn = entry !== null && entry > lo - span0 * 0.6 && entry < hi + span0 * 0.6;
  const liq = position?.liquidation ?? null;
  const liqIn = liq !== null && liq > lo - span0 * 0.6 && liq < hi + span0 * 0.6;
  if (entryIn) (lo = Math.min(lo, entry!)), (hi = Math.max(hi, entry!));
  if (liqIn) (lo = Math.min(lo, liq!)), (hi = Math.max(hi, liq!));
  const span = hi - lo || hi * 0.001;
  const min = lo - span * 0.06;
  const max = hi + span * 0.06;
  const y = (v: number) => PAD.top + (1 - (v - min) / (max - min)) * (H - PAD.top - PAD.bottom);
  // the newest candle sits at the right edge; fewer candles leave space on the left
  const xAt = (i: number) => x1 - (candles.length - i - 0.5) * slot;

  const indexAt = (pageX: number) => {
    const i = Math.round((pageX - origin.current - x1) / slot + candles.length - 0.5);
    return Math.max(0, Math.min(candles.length - 1, i));
  };
  const scrubRef = useRef(onScrub);
  scrubRef.current = onScrub;
  const listRef = useRef(candles);
  listRef.current = candles;
  const heldRef = useRef<number | null>(null);
  const pick = (pageX: number) => {
    const i = indexAt(pageX);
    if (i === heldRef.current) return;
    // a light tick as the finger crosses each candle
    if (heldRef.current === null) haptic.light();
    else haptic.selection();
    heldRef.current = i;
    setHeld(i);
    scrubRef.current?.(listRef.current[i] ?? null);
  };
  const release = () => {
    heldRef.current = null;
    setHeld(null);
    scrubRef.current?.(null);
  };
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e: GestureResponderEvent) => {
        const pageX = e.nativeEvent.pageX;
        box.current?.measureInWindow((x: number) => {
          origin.current = x;
          pick(pageX);
        });
      },
      onPanResponderMove: (_e, g) => pick(g.moveX),
      onPanResponderRelease: release,
      onPanResponderTerminate: release,
    }),
  ).current;

  // round prices (1, 2, 2.5 or 5 × 10^n apart), kept clear of the top and bottom edges
  const ticks = niceTicks(min + (max - min) * 0.04, max - (max - min) * 0.04);
  const guides = ticks.values;
  const yNow = y(now);
  /** entry sits on top of the price line: keep its label, drop its own line */
  const entryNear = entryIn && Math.abs(y(entry!) - yNow) < 10;
  const nowLabel = priceText(symbol, now);
  const pillW = Math.max(54, nowLabel.length * 7.4 + 14);

  return (
    <View
      ref={box}
      {...pan.panHandlers}
      accessible
      accessibilityRole="image"
      accessibilityLabel={aria}
      style={Platform.OS === "web" ? ({ touchAction: "none", userSelect: "none", cursor: "crosshair" } as object) : undefined}
    >
      <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} pointerEvents="none">
        {guides.map((g) => (
          <G key={g}>
            <Line x1={0} x2={x1} y1={y(g)} y2={y(g)} stroke={C.sand} strokeWidth={1} />
            {Math.abs(y(g) - yNow) > 20 && <SvgText x={W - 4} y={y(g) + 4} fontSize={11} fontFamily={font.regular} fill={C.inkSoft} textAnchor="end" {...svgTnum}>
              {tickText(g, ticks.decimals)}
            </SvgText>}
          </G>
        ))}

        {entryIn && !entryNear && <Line x1={0} x2={x1} y1={y(entry!)} y2={y(entry!)} stroke={C.ink} strokeWidth={1} strokeDasharray="4 4" />}
        {liqIn && <Line x1={0} x2={x1} y1={y(liq!)} y2={y(liq!)} stroke={C.trough} strokeWidth={1.5} strokeDasharray="2 5" strokeLinecap="round" />}

        {candles.map((c, i) => {
          const rise = c.c >= c.o;
          const fill = rise ? C.crest : C.trough;
          const cx = xAt(i);
          const top = y(Math.max(c.o, c.c));
          const bh = Math.max(1.5, Math.abs(y(c.o) - y(c.c)));
          const dim = held !== null && held !== i;
          return (
            <G key={c.t} opacity={dim ? 0.45 : 1}>
              <Line x1={cx} x2={cx} y1={y(c.h)} y2={y(c.l)} stroke={fill} strokeWidth={1.25} strokeLinecap="round" />
              <Rect x={cx - bodyW / 2} y={top} width={bodyW} height={bh} rx={Math.min(1.5, bodyW / 3)} fill={fill} />
            </G>
          );
        })}

        {held !== null && candles[held] && <Line x1={xAt(held)} x2={xAt(held)} y1={PAD.top - 8} y2={H - 4} stroke={C.ink} strokeWidth={1} strokeDasharray="2 4" />}

        {/* the price now */}
        <Line x1={0} x2={x1} y1={yNow} y2={yNow} stroke={C.ink} strokeWidth={1} strokeDasharray="1 4" strokeLinecap="round" />
        <Rect x={W - pillW} y={yNow - 11} width={pillW} height={22} rx={11} fill={C.ink} />
        <SvgText x={W - pillW / 2} y={yNow + 4} fontSize={12} fontFamily={font.medium} fill={C.paper} textAnchor="middle" {...svgTnum}>
          {nowLabel}
        </SvgText>

        {entryIn && <Halo x={4} y={(entryNear ? Math.min(y(entry!), yNow) : y(entry!)) - 6} label={`${s("extra.entryLine")} ${priceText(symbol, entry!)}`} fill={C.ink} />}
        {liqIn && <Halo x={4} y={y(liq!) - 6} label={`${s("ticket.liquidation")} ${priceText(symbol, liq!)}`} fill={C.trough} />}
      </Svg>
    </View>
  );
});

/**
 * The six intervals in one row under the chart. The ink pill behind the chosen
 * one slides to the next choice (320ms, swell) and the words ease their colour
 * as it passes (see Segmented).
 */
export function IntervalPills({ value, onChange }: { value: CandleInterval; onChange: (i: CandleInterval) => void }) {
  return (
    <Segmented<CandleInterval>
      look="quiet"
      spread
      height={40}
      label={s("extra.timeframe.label")}
      value={value}
      onChange={onChange}
      options={CANDLE_INTERVALS.map((it) => ({ value: it.id, label: it.label, spoken: `${it.spoken} candles` }))}
    />
  );
}
