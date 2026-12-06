/**
 * The market chart, in sine's own drawing: teal candles for a rise, red for a
 * fall, thin wicks; or the same data as one ink line. Round price guides on a
 * right-hand price scale (see lib/ticks), a dotted line and a pill for the
 * price now, the position's entry, liquidation and plan lines, and time labels
 * that suit the span on screen (see lib/chartView).
 *
 * Gestures (react-native-gesture-handler, run on the UI thread):
 * - one-finger drag sideways: move through time, with a short sine ease-out
 *   glide on release, held between the oldest candle and a little past the
 *   newest (no bounce). With the price scale set by hand, the drag moves the
 *   prices up and down too; otherwise an up/down drag scrolls the page.
 * - pinch: zoom the time axis about the fingers; the candle interval follows
 *   the zoom (lib/chartView intervalForSpan) and the screen loads it.
 * - hold (250ms) then drag: a crosshair on one candle; the screen shows its
 *   open, high, low and close.
 * - drag on the price scale: stretch or squeeze the prices. Double tap the
 *   chart or the scale: fit the prices to what is on screen again.
 * While a finger is on the chart the screen's back swipe is off, so moving the
 * chart never leaves the screen.
 *
 * Rendering: the candles are four paths (bodies and wicks, up and down) built
 * on the UI thread from shared values each frame, so a gesture re-renders no
 * React component. The labels around them (guides, prices, times, lines) are a
 * light overlay that follows the view through one state update per frame.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedProps,
  useAnimatedReaction,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { GestureDetector, useCompetingGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from "react-native-gesture-handler";
import { useNavigation } from "expo-router";
import Svg, { G, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import { CANDLE_INTERVALS, type Candle, type CandleInterval } from "../api/candles";
import { Icon } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, font, radius, space, svgTnum } from "../theme/tokens";
import { priceText, tickText } from "../lib/format";
import { niceTicks } from "../lib/ticks";
import {
  clampRight,
  clampSpan,
  defaultSpanFor,
  fitY,
  INTERVAL_MS,
  intervalForSpan,
  lowerBound,
  RANGES,
  scaleRange,
  timeTicks,
  visibleChange,
  visibleRange,
  type IntervalId,
  type RangeId,
} from "../lib/chartView";
import { FadeTo, haptic, motion, PressableScale, sine } from "../lib/motion";
import { Sheet } from "./overlays";
import { T } from "./primitives";

/** The price scale on the right: wide enough to drag with a thumb (44pt and more). */
export const AXIS_W = 60;
const TOP = 12;
const BOTTOM = 24;
/** On a range or "now", the newest candle sits this share of the view in from the right. */
const NOW_MARGIN = 0.06;

const APath = Animated.createAnimatedComponent(Path);

export type ChartLevel = { price: number; label: string; tone: string };
export type ChartViewInfo = {
  span: number;
  /** the change across the candles on screen; null with fewer than two */
  change: { pct: number; span: number } | null;
  /** the user has moved the view (or picked a range) since the screen opened */
  custom: boolean;
};

type Shared = {
  ts: SharedValue<number[]>;
  lo: SharedValue<number[]>;
  hi: SharedValue<number[]>;
  op: SharedValue<number[]>;
  cl: SharedValue<number[]>;
  iv: SharedValue<number>;
  right: SharedValue<number>;
  span: SharedValue<number>;
  yr: { readonly value: number[] };
  gw: SharedValue<number>;
  gh: SharedValue<number>;
  lineMode: SharedValue<boolean>;
  scrubX: SharedValue<number>;
  moved: SharedValue<boolean>;
};

/** One decimal is plenty for a path on a phone, and keeps the strings short. */
function pxOf(n: number): number {
  "worklet";
  return Math.round(n * 10) / 10;
}

/** The candles (or the line) as paths, rebuilt on the UI thread from the view. Never re-renders during a gesture. */
const PlotPaths = memo(function PlotPaths({ sv, width, height, line, stale }: { sv: Shared; width: number; height: number; line: boolean; stale: boolean }) {
  const geom = useDerivedValue(() => {
    const T0 = sv.ts.value;
    const O = sv.op.value;
    const H = sv.hi.value;
    const L = sv.lo.value;
    const Cl = sv.cl.value;
    const iv = sv.iv.value;
    const w = sv.gw.value;
    const h = sv.gh.value;
    const R = sv.right.value;
    const S = sv.span.value;
    const y0 = sv.yr.value[0];
    const y1 = sv.yr.value[1];
    const out = { ub: "", db: "", uw: "", dw: "", ln: "" };
    if (!(S > 0) || !(y1 > y0) || T0.length === 0) return out;
    const [from0, to0] = visibleRange(T0, iv, R - S, R);
    // the line reaches past both edges
    const from = Math.max(0, from0 - 1);
    const to = Math.min(T0.length, to0 + 1);
    const k = w / S;
    const ys = h / (y1 - y0);
    const yOf = (v: number) => TOP + (y1 - v) * ys;
    if (sv.lineMode.value) {
      let p = "";
      for (let i = from; i < to; i++) {
        const cx = w - (R - (T0[i] + iv / 2)) * k;
        p += `${i === from ? "M" : "L"}${pxOf(cx)} ${pxOf(yOf(Cl[i]))}`;
      }
      out.ln = p;
      return out;
    }
    const slot = iv * k;
    const bw = Math.max(1, slot * 0.62);
    const thin = slot < 3;
    let ub = "";
    let db = "";
    let uw = "";
    let dw = "";
    for (let i = from0; i < to0; i++) {
      const cx = w - (R - (T0[i] + iv / 2)) * k;
      const yo = yOf(O[i]);
      const yc = yOf(Cl[i]);
      const top = Math.min(yo, yc);
      const bh = Math.max(1, Math.abs(yo - yc));
      const body = `M${pxOf(cx - bw / 2)} ${pxOf(top)}h${pxOf(bw)}v${pxOf(bh)}h${pxOf(-bw)}Z`;
      const wick = `M${pxOf(cx)} ${pxOf(yOf(H[i]))}V${pxOf(yOf(L[i]))}`;
      if (Cl[i] >= O[i]) {
        ub += body;
        if (!thin) uw += wick;
        else ub += `M${pxOf(cx - bw / 2)} ${pxOf(yOf(H[i]))}h${pxOf(bw)}V${pxOf(yOf(L[i]))}h${pxOf(-bw)}Z`;
      } else {
        db += body;
        if (!thin) dw += wick;
        else db += `M${pxOf(cx - bw / 2)} ${pxOf(yOf(H[i]))}h${pxOf(bw)}V${pxOf(yOf(L[i]))}h${pxOf(-bw)}Z`;
      }
    }
    out.ub = ub;
    out.db = db;
    out.uw = uw;
    out.dw = dw;
    return out;
  });
  // an empty d is not a path everywhere: draw nothing at the origin instead
  const upBody = useAnimatedProps(() => ({ d: geom.value.ub || "M0 0" }));
  const downBody = useAnimatedProps(() => ({ d: geom.value.db || "M0 0" }));
  const upWick = useAnimatedProps(() => ({ d: geom.value.uw || "M0 0" }));
  const downWick = useAnimatedProps(() => ({ d: geom.value.dw || "M0 0" }));
  const lineP = useAnimatedProps(() => ({ d: geom.value.ln || "M0 0" }));
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width, height, overflow: "hidden" }}>
      <FadeTo opacity={stale ? 0.35 : 1}>
        <Svg width={width} height={height}>
          {line ? (
            <APath animatedProps={lineP} fill="none" stroke={C.ink} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
          ) : (
            <G>
              <APath animatedProps={upWick} stroke={C.crest} strokeWidth={1.25} strokeLinecap="round" fill="none" />
              <APath animatedProps={downWick} stroke={C.trough} strokeWidth={1.25} strokeLinecap="round" fill="none" />
              <APath animatedProps={upBody} fill={C.crest} />
              <APath animatedProps={downBody} fill={C.trough} />
            </G>
          )}
        </Svg>
      </FadeTo>
    </View>
  );
});

function Halo({ x, y, label, fill, anchor = "start" }: { x: number; y: number; label: string; fill: string; anchor?: "start" | "end" | "middle" }) {
  const common = { x, y, fontSize: 11, fontFamily: font.medium, textAnchor: anchor, ...svgTnum };
  return (
    <G>
      <SvgText {...common} stroke={C.paper} strokeWidth={4} strokeLinejoin="round" fill={C.paper}>
        {label}
      </SvgText>
      <SvgText {...common} fill={fill}>
        {label}
      </SvgText>
    </G>
  );
}

/** A value tag on the price scale. */
function AxisTag({ W, y, label, fill, text = C.paper }: { W: number; y: number; label: string; fill: string; text?: string }) {
  const w = Math.min(AXIS_W - 2, Math.max(40, label.length * 6.6 + 10));
  return (
    <G>
      <Rect x={W - w - 1} y={y - 10} width={w} height={20} rx={10} fill={fill} />
      <SvgText x={W - 1 - w / 2} y={y + 4} fontSize={11} fontFamily={font.medium} fill={text} textAnchor="middle" {...svgTnum}>
        {label}
      </SvgText>
    </G>
  );
}

type Snap = { r: number; s: number; a: number; b: number; held: number };

/**
 * Everything drawn around the candles from the view: guides behind them;
 * prices, times, the lines and the crosshair in front. Its own state follows
 * the shared view once per frame, so only this light layer re-renders.
 */
function Overlay({
  sv,
  W,
  H,
  symbol,
  candles,
  iv,
  price,
  rising,
  levels,
  onScrub,
  onView,
  onNow,
  children,
}: {
  sv: Shared;
  W: number;
  H: number;
  symbol: string;
  candles: Candle[];
  iv: number;
  price: number | null;
  rising: boolean;
  levels: ChartLevel[];
  onScrub?: (c: Candle | null) => void;
  onView?: (v: ChartViewInfo) => void;
  onNow: () => void;
  children: ReactNode;
}) {
  const [snap, setSnap] = useState<Snap>(() => ({ r: sv.right.value, s: sv.span.value, a: sv.yr.value[0], b: sv.yr.value[1], held: -1 }));
  useAnimatedReaction(
    () => {
      const x = sv.scrubX.value;
      let held = -1;
      const T0 = sv.ts.value;
      if (x >= 0 && T0.length > 0) {
        // the candle under the finger: the last one opening at or before that time
        const t = sv.right.value - ((sv.gw.value - x) / sv.gw.value) * sv.span.value;
        held = Math.min(T0.length - 1, Math.max(0, lowerBound(T0, t + 1) - 1));
      }
      return { r: sv.right.value, s: sv.span.value, a: sv.yr.value[0], b: sv.yr.value[1], held };
    },
    (cur, prev) => {
      if (prev && cur.r === prev.r && cur.s === prev.s && cur.a === prev.a && cur.b === prev.b && cur.held === prev.held) return;
      scheduleOnRN(setSnap, cur);
    },
  );

  // the held candle goes up to the screen's header; a light tick as the finger crosses each one
  const lastHeld = useRef(-1);
  const scrubRef = useRef(onScrub);
  useEffect(() => {
    scrubRef.current = onScrub;
  }, [onScrub]);
  useEffect(() => {
    if (snap.held === lastHeld.current) return;
    if (snap.held >= 0) {
      if (lastHeld.current < 0) haptic.light();
      else haptic.selection();
    }
    lastHeld.current = snap.held;
    scrubRef.current?.(snap.held >= 0 ? (candles[snap.held] ?? null) : null);
  }, [snap.held, candles]);

  // the view, told to the screen once it settles (for the range pills and the change figure)
  const viewRef = useRef(onView);
  useEffect(() => {
    viewRef.current = onView;
  }, [onView]);
  useEffect(() => {
    const id = setTimeout(() => {
      viewRef.current?.({ span: snap.s, change: visibleChange(candles, iv, snap.r - snap.s, snap.r), custom: sv.moved.value });
    }, 160);
    return () => clearTimeout(id);
  }, [snap.r, snap.s, candles, iv, sv.moved]);

  const plotW = W - AXIS_W;
  const plotH = H - TOP - BOTTOM;
  const { r, s: span, a: min, b: max } = snap;
  const ok = max > min && span > 0;
  const y = (v: number) => TOP + ((max - v) / (max - min)) * plotH;
  const x = (t: number) => plotW - ((r - t) / span) * plotW;
  const inY = (v: number) => ok && v >= min && v <= max;

  // round prices, many of them: about one every 56pt
  const ticks = ok ? niceTicks(min + (max - min) * 0.03, max - (max - min) * 0.03, Math.max(3, Math.round(plotH / 56))) : { values: [], decimals: 2 };
  const times = ok ? timeTicks(r - span, r, plotW) : [];
  const last = candles[candles.length - 1];
  const now = price ?? last?.c ?? null;
  const yNow = now !== null && ok ? Math.min(TOP + plotH, Math.max(TOP, y(now))) : null;
  const nowOff = now !== null && !inY(now);
  const held = snap.held >= 0 ? candles[snap.held] : null;
  // "now" is off to the left, or far off to the right: offer the way back
  const showNow = !!last && (r < last.t + iv / 2 || r > last.t + iv + span * 0.3);

  return (
    <>
      <Svg width={W} height={H} style={{ position: "absolute", left: 0, top: 0 }} pointerEvents="none">
        {ticks.values.map((g) => (
          <Line key={g} x1={0} x2={plotW} y1={y(g)} y2={y(g)} stroke={C.sand} strokeWidth={1} />
        ))}
      </Svg>
      {children}
      <Svg width={W} height={H} style={{ position: "absolute", left: 0, top: 0 }} pointerEvents="none">
        {ticks.values.map((g) =>
          yNow === null || Math.abs(y(g) - yNow) > 16 ? (
            <SvgText key={g} x={W - 6} y={y(g) + 4} fontSize={11} fontFamily={font.regular} fill={C.inkSoft} textAnchor="end" {...svgTnum}>
              {tickText(g, ticks.decimals)}
            </SvgText>
          ) : null,
        )}
        {times.map((tk) => {
          const tx = x(tk.t);
          if (tx < 18 || tx > plotW - 18) return null;
          return (
            <SvgText key={tk.t} x={tx} y={H - 7} fontSize={11} fontFamily={tk.major ? font.medium : font.regular} fill={tk.major ? C.ink : C.inkSoft} textAnchor="middle" {...svgTnum}>
              {tk.label}
            </SvgText>
          );
        })}

        {/* your entry, liquidation and plan lines, where they are in range (the range is never stretched for them) */}
        {levels.map((l) =>
          inY(l.price) ? (
            <G key={`${l.label}:${l.price}`}>
              <Line x1={0} x2={plotW} y1={y(l.price)} y2={y(l.price)} stroke={l.tone} strokeWidth={1} strokeDasharray="4 4" />
              <Halo x={6} y={y(l.price) - 5} label={l.label} fill={l.tone} />
              <AxisTag W={W} y={y(l.price)} label={priceText(symbol, l.price)} fill={l.tone} />
            </G>
          ) : null,
        )}

        {/* the price now: a dotted line and a pill on the scale, up or down colours; held at the edge when off the range */}
        {yNow !== null && now !== null && (
          <G>
            {!nowOff && <Line x1={0} x2={plotW} y1={yNow} y2={yNow} stroke={rising ? C.crest : C.trough} strokeWidth={1} strokeDasharray="1 4" strokeLinecap="round" />}
            <AxisTag W={W} y={Math.min(TOP + plotH - 10, Math.max(TOP + 10, yNow))} label={priceText(symbol, now)} fill={rising ? C.crest : C.trough} />
          </G>
        )}

        {/* the crosshair on a held candle */}
        {held && ok && (
          <G>
            <Line x1={x(held.t + iv / 2)} x2={x(held.t + iv / 2)} y1={TOP - 6} y2={TOP + plotH} stroke={C.ink} strokeWidth={1} strokeDasharray="2 4" />
            {inY(held.c) && <Line x1={0} x2={plotW} y1={y(held.c)} y2={y(held.c)} stroke={C.ink} strokeWidth={1} strokeDasharray="2 4" />}
            {inY(held.c) && <AxisTag W={W} y={y(held.c)} label={priceText(symbol, held.c)} fill={C.ink} />}
            <HeldTime x={Math.min(plotW - 52, Math.max(52, x(held.t + iv / 2)))} y={H - 12} t={held.t} iv={iv} />
          </G>
        )}
      </Svg>
      {showNow && (
        <PressableScale
          onPress={onNow}
          accessibilityRole="button"
          accessibilityLabel={s("chart.backToNow")}
          hitSlop={6}
          style={{
            position: "absolute",
            left: plotW - 40,
            top: TOP + plotH - 40,
            width: 32,
            height: 32,
            borderRadius: radius.round,
            backgroundColor: C.shell,
            borderWidth: 1,
            borderColor: C.stone,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="chevrons-right" size={18} />
        </PressableScale>
      )}
    </>
  );
}

function HeldTime({ x, y, t, iv }: { x: number; y: number; t: number; iv: number }) {
  const d = new Date(t);
  const label =
    iv >= INTERVAL_MS["1d"]
      ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
      : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const w = label.length * 6.2 + 14;
  return (
    <G>
      <Rect x={x - w / 2} y={y - 10} width={w} height={20} rx={10} fill={C.ink} />
      <SvgText x={x} y={y + 4} fontSize={11} fontFamily={font.medium} fill={C.paper} textAnchor="middle" {...svgTnum}>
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
  candles,
  dataInterval,
  interval,
  stale,
  price,
  rising,
  levels,
  line,
  viewRequest,
  onScrub,
  onAutoInterval,
  onView,
  onLock,
  aria,
}: {
  width: number;
  height: number;
  symbol: string;
  /** oldest first, all of the loaded interval */
  candles: Candle[];
  /** the interval these candles are */
  dataInterval: CandleInterval;
  /** the interval asked for (differs from dataInterval while it loads) */
  interval: CandleInterval;
  /** the candles are an older interval's, kept on screen while the new ones load */
  stale: boolean;
  /** the live price; the last candle's close when not given */
  price: number | null;
  /** colours the price pill */
  rising: boolean;
  /** entry, liquidation and plan lines */
  levels: ChartLevel[];
  /** draw a line through the closes instead of candles */
  line: boolean;
  /** set the view: this span ending now (a range pill or a picked interval); a new key applies it */
  viewRequest: { span: number; key: number } | null;
  onScrub?: (c: Candle | null) => void;
  /** the zoom asks for another interval */
  onAutoInterval: (i: CandleInterval) => void;
  onView?: (v: ChartViewInfo) => void;
  /** true while the chart owns the finger: the page should not scroll */
  onLock?: (locked: boolean) => void;
  aria: string;
}) {
  const W = Math.max(240, width);
  const H = height;
  const plotW = W - AXIS_W;
  const plotH = H - TOP - BOTTOM;
  const reduced = useReducedMotion();
  const ivMs = INTERVAL_MS[dataInterval];
  const first = candles[0]?.t ?? 0;
  const end = (candles[candles.length - 1]?.t ?? 0) + ivMs;

  // the view, in time: what the first frame shows
  const [initial] = useState(() => {
    const span = clampSpan(viewRequest?.span ?? defaultSpanFor(interval), dataInterval === interval ? interval : "1h", first, end);
    return { span, right: clampRight(end + span * NOW_MARGIN, span, first, end) };
  });

  const ts = useSharedValue(candles.map((c) => c.t));
  const lo = useSharedValue(candles.map((c) => c.l));
  const hi = useSharedValue(candles.map((c) => c.h));
  const op = useSharedValue(candles.map((c) => c.o));
  const cl = useSharedValue(candles.map((c) => c.c));
  const iv = useSharedValue(ivMs);
  const right = useSharedValue(initial.right);
  const span = useSharedValue(initial.span);
  const gw = useSharedValue(plotW);
  const gh = useSharedValue(plotH);
  const lineMode = useSharedValue(line);
  const scrubX = useSharedValue(-1);
  const moved = useSharedValue(false);
  const live = useSharedValue<number | null>(price);
  const auto = useSharedValue(true);
  const manMin = useSharedValue(0);
  const manMax = useSharedValue(1);
  // the price range: fitted to the candles on screen, or as set by hand
  const yr = useDerivedValue(() => {
    if (!auto.value) return [manMin.value, manMax.value];
    const f = fitY(ts.value, lo.value, hi.value, iv.value, right.value - span.value, right.value, live.value, 0.08);
    return f ?? [manMin.value, manMax.value];
  });
  const sv: Shared = useMemo(
    () => ({ ts, lo, hi, op, cl, iv, right, span, yr, gw, gh, lineMode, scrubX, moved }),
    [ts, lo, hi, op, cl, iv, right, span, yr, gw, gh, lineMode, scrubX, moved],
  );
  const dataStart = useSharedValue(first);
  const dataEnd = useSharedValue(end);
  const dataIv = useSharedValue<string>(dataInterval);
  const req = useSharedValue<string>(interval);
  const loaded = useSharedValue(candles.length);
  const autoOn = useSharedValue(true);
  const manualOn = useSharedValue(false);
  const pinching = useSharedValue(false);
  const pinchSpan = useSharedValue(0);
  const pinchT = useSharedValue(0);
  const reducedSv = useSharedValue(reduced);
  // fingers that started on the chart (the back swipe stays off while any is down) and gestures that own the touch
  const holds = useSharedValue(0);
  const locks = useSharedValue(0);

  // props into the shared values
  useEffect(() => {
    sv.gw.set(plotW);
    sv.gh.set(plotH);
  }, [plotW, plotH, sv.gw, sv.gh]);
  useEffect(() => {
    sv.lineMode.set(line);
  }, [line, sv.lineMode]);
  useEffect(() => {
    live.set(price);
  }, [price, live]);
  useEffect(() => {
    req.set(interval);
  }, [interval, req]);
  useEffect(() => {
    reducedSv.set(reduced);
  }, [reduced, reducedSv]);

  // new candles (a poll, or another interval): keep following "now" when it was on screen; stay on the data
  useEffect(() => {
    const prevEnd = dataEnd.value;
    const sameInterval = dataIv.value === dataInterval;
    const following = sv.right.value >= prevEnd - sv.iv.value * 0.5;
    sv.ts.set(candles.map((c) => c.t));
    sv.lo.set(candles.map((c) => c.l));
    sv.hi.set(candles.map((c) => c.h));
    sv.op.set(candles.map((c) => c.o));
    sv.cl.set(candles.map((c) => c.c));
    sv.iv.set(ivMs);
    dataIv.set(dataInterval);
    dataStart.set(first);
    dataEnd.set(end);
    loaded.set(candles.length);
    let r = sv.right.value;
    if (following && sameInterval && end > prevEnd) r += end - prevEnd;
    const c = clampRight(r, sv.span.value, first, end);
    if (c !== sv.right.value) sv.right.set(c);
  }, [candles, dataInterval, ivMs, first, end, sv, dataEnd, dataIv, dataStart, loaded]);

  // a range pill or a picked interval: ease to that span, ending now, prices fitted
  const reqKey = useRef(viewRequest?.key ?? null);
  useEffect(() => {
    if (!viewRequest || viewRequest.key === reqKey.current) return;
    reqKey.current = viewRequest.key;
    // while the asked-for interval loads, the loaded (other) interval's data must not cap the span
    const span = clampSpan(viewRequest.span, dataInterval === interval ? interval : "1h", dataStart.value, dataEnd.value);
    const right = clampRight(dataEnd.value + span * NOW_MARGIN, span, dataStart.value, dataEnd.value);
    auto.set(true);
    autoOn.set(true);
    manualOn.set(false);
    sv.moved.set(true);
    if (reduced) {
      sv.span.set(span);
      sv.right.set(right);
    } else {
      sv.span.set(withTiming(span, motion.select));
      sv.right.set(withTiming(right, motion.select));
    }
  }, [viewRequest, interval, dataInterval, reduced, sv, dataStart, dataEnd, auto, autoOn, manualOn]);

  // JS-side effects, reached from the gestures through stable functions
  const navigation = useNavigation();
  const lockRef = useRef(onLock);
  useEffect(() => {
    lockRef.current = onLock;
  }, [onLock]);
  const autoRef = useRef(onAutoInterval);
  useEffect(() => {
    autoRef.current = onAutoInterval;
  }, [onAutoInterval]);
  const setBackSwipe = useCallback((on: boolean) => navigation.setOptions({ gestureEnabled: on }), [navigation]);
  const setLock = useCallback((on: boolean) => lockRef.current?.(on), []);
  const askInterval = useCallback((i: string) => {
    haptic.selection();
    autoRef.current(i as CandleInterval);
  }, []);
  useEffect(() => () => setBackSwipe(true), [setBackSwipe]);

  const toNow = useCallback(() => {
    const span = sv.span.value;
    const right = clampRight(dataEnd.value + span * NOW_MARGIN, span, dataStart.value, dataEnd.value);
    sv.right.set(reduced ? right : withTiming(right, motion.select));
  }, [sv, dataEnd, dataStart, reduced]);

  /* ---------------------------------------------------------------- gestures (worklets) */

  const hold = (flag: SharedValue<boolean>, on: boolean) => {
    "worklet";
    if (flag.value === on) return;
    flag.set(on);
    const was = holds.value;
    holds.set(Math.max(0, was + (on ? 1 : -1)));
    if (was === 0 && holds.value > 0) scheduleOnRN(setBackSwipe, false);
    else if (was > 0 && holds.value === 0) scheduleOnRN(setBackSwipe, true);
  };
  const lock = (flag: SharedValue<boolean>, on: boolean) => {
    "worklet";
    if (flag.value === on) return;
    flag.set(on);
    const was = locks.value;
    locks.set(Math.max(0, was + (on ? 1 : -1)));
    if (was === 0 && locks.value > 0) scheduleOnRN(setLock, true);
    else if (was > 0 && locks.value === 0) scheduleOnRN(setLock, false);
  };
  const setAuto = (on: boolean) => {
    "worklet";
    if (!on && auto.value) {
      manMin.set(sv.yr.value[0]);
      manMax.set(sv.yr.value[1]);
    }
    auto.set(on);
    autoOn.set(on);
    manualOn.set(!on);
  };
  const moveBy = (dx: number, dy: number, withY: boolean) => {
    "worklet";
    if (pinching.value) return;
    const span = sv.span.value;
    sv.right.set(clampRight(sv.right.value - (dx / sv.gw.value) * span, span, dataStart.value, dataEnd.value));
    if (withY && !auto.value) {
      const shift = (dy / sv.gh.value) * (manMax.value - manMin.value);
      manMin.set(manMin.get() + shift);
      manMax.set(manMax.get() + shift);
    }
    sv.moved.set(true);
  };
  const glide = (vx: number) => {
    "worklet";
    if (pinching.value || reducedSv.value || Math.abs(vx) < 150) return;
    const span = sv.span.value;
    const target = clampRight(sv.right.value - ((vx * 0.25) / sv.gw.value) * span, span, dataStart.value, dataEnd.value);
    const duration = Math.min(900, Math.max(320, Math.abs(vx) * 0.35));
    sv.right.set(withTiming(target, { duration, easing: sine.rise }));
  };

  const hPan = useSharedValue(false);
  const lPan = useSharedValue(false);
  const hMan = useSharedValue(false);
  const lMan = useSharedValue(false);
  const hPinch = useSharedValue(false);
  const lPinch = useSharedValue(false);
  const hScrub = useSharedValue(false);
  const lScrub = useSharedValue(false);
  const hAxis = useSharedValue(false);
  const lAxis = useSharedValue(false);

  // sideways drag (prices fitted): up/down movement fails it so the page scrolls
  const pan = usePanGesture({
    enabled: autoOn,
    maxPointers: 1,
    activeOffsetX: [-8, 8],
    failOffsetY: [-12, 12],
    onBegin: () => {
      "worklet";
      hold(hPan, true);
      cancelAnimation(sv.right);
    },
    onActivate: () => {
      "worklet";
      lock(lPan, true);
    },
    onUpdate: (e) => {
      "worklet";
      moveBy(e.changeX, 0, false);
    },
    onDeactivate: (e) => {
      "worklet";
      if (!e.canceled) glide(e.velocityX);
    },
    onFinalize: () => {
      "worklet";
      hold(hPan, false);
      lock(lPan, false);
    },
  });
  // any drag (prices set by hand): time and price together; the page does not scroll from here
  const panManual = usePanGesture({
    enabled: manualOn,
    maxPointers: 1,
    activeOffsetX: [-8, 8],
    activeOffsetY: [-8, 8],
    onBegin: () => {
      "worklet";
      hold(hMan, true);
      lock(lMan, true);
      cancelAnimation(sv.right);
    },
    onUpdate: (e) => {
      "worklet";
      moveBy(e.changeX, e.changeY, true);
    },
    onDeactivate: (e) => {
      "worklet";
      if (!e.canceled) glide(e.velocityX);
    },
    onFinalize: () => {
      "worklet";
      hold(hMan, false);
      lock(lMan, false);
    },
  });
  // two fingers: zoom time about the fingers; the interval follows
  const pinch = usePinchGesture({
    onBegin: () => {
      "worklet";
      hold(hPinch, true);
    },
    onActivate: (e) => {
      "worklet";
      lock(lPinch, true);
      cancelAnimation(sv.right);
      cancelAnimation(sv.span);
      pinching.set(true);
      pinchSpan.set(sv.span.value);
      pinchT.set(sv.right.value - ((sv.gw.value - e.focalX) / sv.gw.value) * sv.span.value);
    },
    onUpdate: (e) => {
      "worklet";
      if (!pinching.value || !(e.scale > 0)) return;
      const cur = (dataIv.value === req.value ? req.value : "1h") as IntervalId;
      const span = clampSpan(pinchSpan.value / e.scale, cur, dataStart.value, dataEnd.value);
      sv.span.set(span);
      sv.right.set(clampRight(pinchT.value + ((sv.gw.value - e.focalX) / sv.gw.value) * span, span, dataStart.value, dataEnd.value));
      sv.moved.set(true);
      const have = dataIv.value === req.value ? loaded.value : 0;
      const next = intervalForSpan(span, req.value as IntervalId, sv.gw.value, have);
      if (next !== req.value) {
        req.set(next);
        scheduleOnRN(askInterval, next);
      }
    },
    onDeactivate: () => {
      "worklet";
      pinching.set(false);
    },
    onFinalize: () => {
      "worklet";
      pinching.set(false);
      hold(hPinch, false);
      lock(lPinch, false);
    },
  });
  // hold, then drag: the crosshair
  const scrub = usePanGesture({
    activateAfterLongPress: 250,
    maxPointers: 1,
    onBegin: () => {
      "worklet";
      hold(hScrub, true);
    },
    onActivate: (e) => {
      "worklet";
      lock(lScrub, true);
      cancelAnimation(sv.right);
      sv.scrubX.set(e.x);
    },
    onUpdate: (e) => {
      "worklet";
      sv.scrubX.set(Math.min(sv.gw.value, Math.max(0, e.x)));
    },
    onFinalize: () => {
      "worklet";
      sv.scrubX.set(-1);
      hold(hScrub, false);
      lock(lScrub, false);
    },
  });
  const fit = useTapGesture({
    numberOfTaps: 2,
    onActivate: () => {
      "worklet";
      setAuto(true);
    },
  });
  // one finger: the first of hold-to-scrub, drag and double tap to win takes the touch; a pinch can join at any time
  const oneFinger = useCompetingGestures(scrub, pan, panManual, fit);
  const plotGesture = useSimultaneousGestures(pinch, oneFinger);

  // the price scale: drag down to squeeze the candles, up to stretch them
  const axisPan = usePanGesture({
    maxPointers: 1,
    activeOffsetY: [-4, 4],
    onBegin: () => {
      "worklet";
      hold(hAxis, true);
      lock(lAxis, true);
    },
    onUpdate: (e) => {
      "worklet";
      setAuto(false);
      const [a, b] = scaleRange(manMin.value, manMax.value, Math.exp(e.changeY * 0.006));
      manMin.set(a);
      manMax.set(b);
    },
    onFinalize: () => {
      "worklet";
      hold(hAxis, false);
      lock(lAxis, false);
    },
  });
  const axisFit = useTapGesture({
    numberOfTaps: 2,
    onActivate: () => {
      "worklet";
      setAuto(true);
    },
  });
  const axisGesture = useCompetingGestures(axisPan, axisFit);

  const web = Platform.OS === "web" ? ({ touchAction: "none", userSelect: "none" } as object) : null;

  return (
    <View style={{ width: W, height: H }}>
      <Overlay
        sv={sv}
        W={W}
        H={H}
        symbol={symbol}
        candles={candles}
        iv={ivMs}
        price={price}
        rising={rising}
        levels={levels}
        onScrub={onScrub}
        onView={onView}
        onNow={toNow}
      >
        <PlotPaths sv={sv} width={plotW} height={H} line={line} stale={stale} />
        <GestureDetector gesture={plotGesture}>
          <View
            collapsable={false}
            accessible
            accessibilityRole="image"
            accessibilityLabel={aria}
            accessibilityHint={s("chart.hint")}
            style={[{ position: "absolute", left: 0, top: 0, width: plotW, height: H }, web]}
          />
        </GestureDetector>
        <GestureDetector gesture={axisGesture}>
          <View collapsable={false} accessible={false} style={[{ position: "absolute", left: plotW, top: 0, width: AXIS_W, height: H }, web]} />
        </GestureDetector>
      </Overlay>
    </View>
  );
});

/**
 * Under the chart: drag to make the chart taller or shorter. The page does
 * not scroll and the back swipe stays off while it is held.
 */
export function ChartHeightHandle({
  height,
  min,
  max,
  onChange,
  onDone,
  onLock,
}: {
  height: number;
  min: number;
  max: number;
  onChange: (h: number) => void;
  onDone: (h: number) => void;
  onLock?: (locked: boolean) => void;
}) {
  const navigation = useNavigation();
  const start = useSharedValue(height);
  const cur = useSharedValue(height);
  const lo = useSharedValue(min);
  const hi = useSharedValue(max);
  useEffect(() => {
    cur.set(height);
    lo.set(min);
    hi.set(max);
  }, [height, min, max, cur, lo, hi]);
  const lockRef = useRef(onLock);
  useEffect(() => {
    lockRef.current = onLock;
  }, [onLock]);
  const changeRef = useRef(onChange);
  useEffect(() => {
    changeRef.current = onChange;
  }, [onChange]);
  const doneRef = useRef(onDone);
  useEffect(() => {
    doneRef.current = onDone;
  }, [onDone]);
  const begin = useCallback(() => {
    navigation.setOptions({ gestureEnabled: false });
    lockRef.current?.(true);
  }, [navigation]);
  const finish = useCallback(
    (h: number) => {
      navigation.setOptions({ gestureEnabled: true });
      lockRef.current?.(false);
      doneRef.current(h);
    },
    [navigation],
  );
  const change = useCallback((h: number) => changeRef.current(h), []);
  const drag = usePanGesture({
    activeOffsetY: [-4, 4],
    onBegin: () => {
      "worklet";
      start.set(cur.value);
      scheduleOnRN(begin);
    },
    onUpdate: (e) => {
      "worklet";
      const h = Math.round(Math.min(hi.value, Math.max(lo.value, start.value + e.translationY)));
      if (Math.abs(h - cur.value) >= 2) {
        cur.set(h);
        scheduleOnRN(change, h);
      }
    },
    onFinalize: () => {
      "worklet";
      scheduleOnRN(finish, cur.value);
    },
  });
  const step = (d: number) => {
    const h = Math.min(max, Math.max(min, height + d));
    onChange(h);
    onDone(h);
  };
  return (
    <GestureDetector gesture={drag}>
      <View
        collapsable={false}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={s("chart.height")}
        accessibilityActions={[
          { name: "increment", label: s("chart.taller") },
          { name: "decrement", label: s("chart.shorter") },
        ]}
        onAccessibilityAction={(e) => step(e.nativeEvent.actionName === "increment" ? 48 : -48)}
        style={{ height: 24, alignItems: "center", justifyContent: "center" }}
      >
        <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: C.stone }} />
      </View>
    </GestureDetector>
  );
}

/**
 * The row under the chart: the candle interval (opens the list), the range
 * presets, and candles or a line. The highlighted range follows the span on
 * screen; none is highlighted between presets.
 */
export function ChartToolbar({
  interval,
  range,
  line,
  onRange,
  onInterval,
  onLine,
}: {
  interval: CandleInterval;
  range: RangeId | null;
  line: boolean;
  onRange: (r: (typeof RANGES)[number]) => void;
  onInterval: (i: CandleInterval) => void;
  onLine: (line: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const it = CANDLE_INTERVALS.find((x) => x.id === interval);
  const close = useCallback(() => setOpen(false), []);
  const groups = useMemo(
    () => [
      { title: s("chart.minutes"), ids: ["1m", "5m", "15m"] as CandleInterval[] },
      { title: s("chart.hours"), ids: ["1h", "4h"] as CandleInterval[] },
      { title: s("chart.days"), ids: ["1d"] as CandleInterval[] },
    ],
    [],
  );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={s("chart.intervalButton", { interval: it?.spoken ?? interval })}
        accessibilityHint={s("chart.intervalHint")}
        hitSlop={{ top: 4, bottom: 4 }}
        style={({ pressed }) => ({
          minWidth: 44,
          height: 36,
          paddingHorizontal: space[2],
          borderRadius: radius.round,
          borderWidth: 1,
          borderColor: C.stone,
          backgroundColor: pressed ? C.sand : "transparent",
          alignItems: "center",
          justifyContent: "center",
        })}
      >
        <T step="small" weight="medium" figures>
          {it?.label ?? interval}
        </T>
      </Pressable>
      <View accessibilityRole="radiogroup" accessibilityLabel={s("chart.ranges")} style={{ flex: 1, flexDirection: "row", justifyContent: "space-around" }}>
        {RANGES.map((r) => {
          const on = r.id === range;
          return (
            <Pressable
              key={r.id}
              onPress={() => {
                haptic.selection();
                onRange(r);
              }}
              accessibilityRole="radio"
              accessibilityLabel={s(`chart.range.${r.id}`)}
              accessibilityState={{ checked: on }}
              hitSlop={{ top: 4, bottom: 4 }}
              style={({ pressed }) => ({
                minWidth: 40,
                height: 36,
                paddingHorizontal: space[2],
                borderRadius: radius.round,
                backgroundColor: on ? C.ink : pressed ? C.sand : "transparent",
                alignItems: "center",
                justifyContent: "center",
              })}
            >
              <T step="small" weight="medium" tone={on ? C.paper : C.inkSoft}>
                {r.id}
              </T>
            </Pressable>
          );
        })}
      </View>
      <Pressable
        onPress={() => {
          haptic.selection();
          onLine(!line);
        }}
        accessibilityRole="button"
        accessibilityLabel={line ? s("chart.showCandles") : s("chart.showLine")}
        hitSlop={{ top: 4, bottom: 4 }}
        style={({ pressed }) => ({
          width: 40,
          height: 36,
          borderRadius: radius.round,
          backgroundColor: pressed ? C.sand : "transparent",
          alignItems: "center",
          justifyContent: "center",
        })}
      >
        <Icon name={line ? "candles" : "line-chart"} size={20} color={C.inkSoft} />
      </Pressable>

      <Sheet visible={open} title={s("chart.intervals")} onClose={close} testID="interval-sheet">
        <View style={{ gap: space[4], paddingBottom: space[4] }}>
          {groups.map((g) => (
            <View key={g.title} style={{ gap: space[2] }}>
              <T step="small" tone={C.inkSoft}>
                {g.title}
              </T>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[2] }}>
                {g.ids.map((id) => {
                  const on = id === interval;
                  const x = CANDLE_INTERVALS.find((c) => c.id === id);
                  return (
                    <Pressable
                      key={id}
                      onPress={() => {
                        haptic.selection();
                        setOpen(false);
                        if (!on) onInterval(id);
                      }}
                      accessibilityRole="radio"
                      accessibilityLabel={x?.spoken ?? id}
                      accessibilityState={{ checked: on }}
                      style={({ pressed }) => ({
                        minWidth: 64,
                        height: 44,
                        paddingHorizontal: space[4],
                        borderRadius: radius.round,
                        backgroundColor: on ? C.ink : pressed ? C.stone : C.sand,
                        alignItems: "center",
                        justifyContent: "center",
                      })}
                    >
                      <T step="body" weight="medium" tone={on ? C.paper : C.ink}>
                        {x?.label ?? id}
                      </T>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))}
          <T step="small" tone={C.inkSoft}>
            {s("chart.intervalNote")}
          </T>
        </View>
      </Sheet>
    </View>
  );
}
