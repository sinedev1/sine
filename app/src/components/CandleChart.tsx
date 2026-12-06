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
 *   open, high, low and close. Letting go keeps that candle selected (a dashed
 *   line, a dot on its close, its time and close) and tells the screen
 *   (onPick), which offers questions about it; a single tap clears it.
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
import { GestureDetector, useCompetingGestures, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from "react-native-gesture-handler";
import { useNavigation } from "expo-router";
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import { CANDLE_INTERVALS, type Candle, type CandleInterval } from "../api/candles";
import { Icon } from "../brand/Icon";
import { t as s } from "../strings";
import { color as C, elevation, font, radius, space, svgTnum } from "../theme/tokens";
import { pctFromPct, priceText, tickText } from "../lib/format";
import { niceTicks } from "../lib/ticks";
import {
  candleAt,
  clampRight,
  clampSpan,
  defaultSpanFor,
  fitY,
  gutterWidth,
  INTERVAL_MS,
  layoutLabels,
  intervalForSpan,
  RANGES,
  scaleRange,
  spanLabel,
  tagWidth,
  timeTicks,
  visibleChange,
  visibleRange,
  type IntervalId,
  type RangeId,
} from "../lib/chartView";
import { FadeTo, haptic, motion, PressableScale, sine } from "../lib/motion";
import { Sheet } from "./overlays";
import { T } from "./primitives";

/** The price scale on the right: at least this wide (a thumb's width to drag it), wider when a tag needs it. */
export const AXIS_W = 60;
const TOP = 12;
const BOTTOM = 24;
/** Room between the screen's left edge and the oldest candle. */
const PAD_L = 12;
/** A price tag's height, and the least room between two tags. */
const TAG_H = 20;
const TAG_GAP = 5;
/** Room in a tag for the small arrow of a level off the chart. */
const ARROW_W = 10;
/** A tag moved further than this off its line gets a leader back to it. */
const LEADER_MIN = 4;
/** On a range or "now", the newest candle sits this share of the view in from the right. */
const NOW_MARGIN = 0.06;

const APath = Animated.createAnimatedComponent(Path);

/**
 * A price line of the trader's: `tag` is the short name drawn in its tag on
 * the price scale ("Liq", "Entry"); `kind` sets the line's style and the
 * tag's priority. Entry and liquidation get an edge marker when off the chart.
 */
export type ChartLevel = { price: number; label: string; tag: string; tone: string; kind: "liq" | "entry" | "target" | "exit" };

const KIND_PRIORITY: Record<ChartLevel["kind"], number> = { liq: 4, entry: 2, target: 1, exit: 1 };
const NOW_PRIORITY = 3;
/** Each kind of line has its own stroke as well as its colour: liquidation solid, entry dashed, plan lines dash-dot. */
const KIND_DASH: Record<ChartLevel["kind"], string | undefined> = { liq: undefined, entry: "6 4", target: "10 4 2 4", exit: "10 4 2 4" };
const KIND_STROKE: Record<ChartLevel["kind"], number> = { liq: 1.5, entry: 1, target: 1, exit: 1 };

/** A level's tag text: its short name and its price. */
export function levelTagText(symbol: string, l: ChartLevel): string {
  return `${l.tag} ${priceText(symbol, l.price)}`;
}
/** Whether a level gets an edge marker when its price is off the chart. */
const pinsAtEdge = (l: ChartLevel) => l.kind === "liq" || l.kind === "entry";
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
    // clipped to the plot: no candle or wick draws over the time labels or past the left padding
    <View pointerEvents="none" style={{ position: "absolute", left: PAD_L, top: TOP, width, height: height - TOP - BOTTOM, overflow: "hidden" }}>
      <FadeTo opacity={stale ? 0.35 : 1} style={{ position: "absolute", left: 0, top: -TOP, width, height }}>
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

/**
 * A value tag on the price scale, right-aligned in the gutter. `dir` adds a
 * small arrow for a level that is above or below the chart.
 */
function AxisTag({ W, y, label, fill, text = C.paper, dir }: { W: number; y: number; label: string; fill: string; text?: string; dir?: "up" | "down" }) {
  const w = tagWidth(label, dir ? ARROW_W : 0);
  const x0 = W - w - 1;
  const textW = w - (dir ? ARROW_W : 0);
  const ax = x0 + w - 11;
  return (
    <G>
      <Rect x={x0} y={y - TAG_H / 2} width={w} height={TAG_H} rx={TAG_H / 2} fill={fill} />
      <SvgText x={x0 + textW / 2 + (dir ? 1 : 0)} y={y + 4} fontSize={11} fontFamily={font.medium} fill={text} textAnchor="middle" {...svgTnum}>
        {label}
      </SvgText>
      {dir && <Path d={dir === "up" ? `M${ax - 3.5} ${y + 2}L${ax} ${y - 2.5}L${ax + 3.5} ${y + 2}Z` : `M${ax - 3.5} ${y - 2}L${ax} ${y + 2.5}L${ax + 3.5} ${y - 2}Z`} fill={text} />}
    </G>
  );
}

/** One tag to place on the price scale: where its line truly is (null when off the chart) and where it would like to sit. */
type TagPlan = { key: string; label: string; fill: string; want: number; lineY: number | null; priority: number; dir?: "up" | "down"; level?: ChartLevel };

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
  axisW,
  symbol,
  candles,
  iv,
  price,
  rising,
  levels,
  picked,
  onScrub,
  onView,
  onNow,
  children,
}: {
  sv: Shared;
  W: number;
  H: number;
  /** the price scale's width */
  axisW: number;
  symbol: string;
  candles: Candle[];
  iv: number;
  price: number | null;
  rising: boolean;
  levels: ChartLevel[];
  /** the selected candle's open time */
  picked: number | null;
  onScrub?: (c: Candle | null) => void;
  onView?: (v: ChartViewInfo) => void;
  onNow: () => void;
  children: ReactNode;
}) {
  const [snap, setSnap] = useState<Snap>(() => ({ r: sv.right.value, s: sv.span.value, a: sv.yr.value[0], b: sv.yr.value[1], held: -1 }));
  useAnimatedReaction(
    () => {
      const x = sv.scrubX.value;
      // the candle under the finger: the last one opening at or before that time
      const held = x >= 0 ? candleAt(sv.ts.value, x, sv.gw.value, sv.right.value, sv.span.value) : -1;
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

  const plotW = W - axisW;
  const gw = plotW - PAD_L;
  const plotH = H - TOP - BOTTOM;
  const { r, s: span, a: min, b: max } = snap;
  const ok = max > min && span > 0;
  const y = (v: number) => TOP + ((max - v) / (max - min)) * plotH;
  const x = (t: number) => PAD_L + gw - ((r - t) / span) * gw;
  const inY = (v: number) => ok && v >= min && v <= max;

  // round prices, many of them: about one every 56pt
  const ticks = ok ? niceTicks(min + (max - min) * 0.03, max - (max - min) * 0.03, Math.max(3, Math.round(plotH / 56))) : { values: [], decimals: 2 };
  const times = ok ? timeTicks(r - span, r, gw) : [];
  const last = candles[candles.length - 1];
  const now = price ?? last?.c ?? null;
  const held = snap.held >= 0 ? candles[snap.held] : null;
  // the selected candle (kept after a hold); the crosshair takes its place while a finger holds the chart
  const pick = !held && picked !== null ? (candles.find((c) => c.t === picked) ?? null) : null;
  const pickX = pick ? x(pick.t + iv / 2) : -1;
  // "now" is off to the left, or far off to the right: offer the way back
  const showNow = !!last && (r < last.t + iv / 2 || r > last.t + iv + span * 0.3);
  const nowTone = rising ? C.crest : C.trough;

  // the tags on the price scale: every line keeps its true y; only the tags move apart (lib/chartView layoutLabels)
  const edgeTop = TOP + TAG_H / 2;
  const edgeBottom = TOP + plotH - TAG_H / 2;
  const plans: TagPlan[] = [];
  if (ok) {
    for (const l of levels) {
      const text = levelTagText(symbol, l);
      if (inY(l.price)) plans.push({ key: `${l.kind}:${l.price}`, label: text, fill: l.tone, want: y(l.price), lineY: y(l.price), priority: KIND_PRIORITY[l.kind], level: l });
      else if (pinsAtEdge(l)) {
        // off the chart: a marker at the edge it lies beyond, so liquidation is always findable
        const above = l.price > max;
        plans.push({ key: `${l.kind}:${l.price}`, label: text, fill: l.tone, want: above ? edgeTop : edgeBottom, lineY: null, priority: KIND_PRIORITY[l.kind], dir: above ? "up" : "down", level: l });
      }
    }
    if (now !== null) {
      const off = !inY(now);
      plans.push({
        key: "now",
        label: priceText(symbol, now),
        fill: nowTone,
        want: off ? (now > max ? edgeTop : edgeBottom) : y(now),
        lineY: off ? null : y(now),
        priority: NOW_PRIORITY,
        dir: off ? (now > max ? "up" : "down") : undefined,
      });
    }
  }
  const placedY = layoutLabels(
    plans.map((p) => ({ id: p.key, y: p.want, h: TAG_H, priority: p.priority })),
    TOP,
    TOP + plotH,
    TAG_GAP,
  );
  const tags = plans.map((p, i) => ({ ...p, y: placedY[i] })).filter((p): p is TagPlan & { y: number } => p.y !== null);
  // an ordinary price label gives way to a tag it would touch
  const clearOfTags = (gy: number) => tags.every((tg) => Math.abs(tg.y - gy) > TAG_H / 2 + 10);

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
          clearOfTags(y(g)) ? (
            <SvgText key={g} x={W - 6} y={y(g) + 4} fontSize={11} fontFamily={font.regular} fill={C.inkSoft} textAnchor="end" {...svgTnum}>
              {tickText(g, ticks.decimals)}
            </SvgText>
          ) : null,
        )}
        {times.map((tk) => {
          const tx = x(tk.t);
          if (tx < PAD_L + 18 || tx > plotW - 18) return null;
          return (
            <SvgText key={tk.t} x={tx} y={H - 7} fontSize={11} fontFamily={tk.major ? font.medium : font.regular} fill={tk.major ? C.ink : C.inkSoft} textAnchor="middle" {...svgTnum}>
              {tk.label}
            </SvgText>
          );
        })}

        {/* the lines at their true prices: your entry, liquidation and plan lines (the range is never stretched for them), then the price now */}
        {plans.map((p) =>
          p.lineY === null ? null : p.level ? (
            <Line
              key={`line:${p.key}`}
              x1={0}
              x2={plotW}
              y1={p.lineY}
              y2={p.lineY}
              stroke={p.fill}
              strokeWidth={KIND_STROKE[p.level.kind]}
              strokeDasharray={KIND_DASH[p.level.kind]}
            />
          ) : (
            <Line key="line:now" x1={0} x2={plotW} y1={p.lineY} y2={p.lineY} stroke={nowTone} strokeWidth={1} strokeDasharray="1 4" strokeLinecap="round" />
          ),
        )}
        {/* a tag moved off its line keeps a short leader back to it */}
        {tags.map((tg) =>
          tg.lineY !== null && Math.abs(tg.y - tg.lineY) > LEADER_MIN ? (
            <Line
              key={`lead:${tg.key}`}
              x1={plotW}
              y1={tg.lineY}
              x2={W - tagWidth(tg.label, tg.dir ? ARROW_W : 0) - 1}
              y2={tg.y}
              stroke={tg.fill}
              strokeWidth={1}
              strokeLinecap="round"
            />
          ) : null,
        )}
        {tags.map((tg) => (
          <AxisTag key={`tag:${tg.key}`} W={W} y={tg.y} label={tg.label} fill={tg.fill} dir={tg.dir} />
        ))}

        {/* the crosshair on a held candle */}
        {held && ok && (
          <G>
            <Line x1={x(held.t + iv / 2)} x2={x(held.t + iv / 2)} y1={TOP - 6} y2={TOP + plotH} stroke={C.ink} strokeWidth={1} strokeDasharray="2 4" />
            {inY(held.c) && <Line x1={0} x2={plotW} y1={y(held.c)} y2={y(held.c)} stroke={C.ink} strokeWidth={1} strokeDasharray="2 4" />}
            {inY(held.c) && <AxisTag W={W} y={y(held.c)} label={priceText(symbol, held.c)} fill={C.ink} />}
            <HeldTime x={Math.min(plotW - 52, Math.max(PAD_L + 52, x(held.t + iv / 2)))} y={H - 12} t={held.t} iv={iv} />
          </G>
        )}

        {/* the selected candle: a dashed line through it, a dot on its close, its time and its close */}
        {pick && ok && pickX >= PAD_L && pickX <= plotW && (
          <G>
            <Line x1={pickX} x2={pickX} y1={TOP - 6} y2={TOP + plotH} stroke={C.hero} strokeWidth={1.25} strokeDasharray="4 4" />
            {inY(pick.c) && <Circle cx={pickX} cy={y(pick.c)} r={4.5} fill={C.hero} stroke={C.paper} strokeWidth={2} />}
            {inY(pick.c) && <AxisTag W={W} y={y(pick.c)} label={priceText(symbol, pick.c)} fill={C.hero} />}
            <HeldTime x={Math.min(plotW - 52, Math.max(PAD_L + 52, pickX))} y={H - 12} t={pick.t} iv={iv} fill={C.hero} />
          </G>
        )}
      </Svg>
      {showNow && (
        // back to the newest candle: a labelled pill, not a bare glyph
        <PressableScale
          onPress={onNow}
          accessibilityRole="button"
          accessibilityLabel={s("chart.backToNow")}
          hitSlop={6}
          style={{
            position: "absolute",
            right: W - plotW + space[2],
            top: TOP + plotH - 40,
            height: 32,
            paddingLeft: space[3],
            paddingRight: space[2],
            flexDirection: "row",
            gap: space[1],
            borderRadius: radius.round,
            backgroundColor: C.shell,
            borderWidth: 1,
            borderColor: C.stone,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <T step="small" weight="medium">
            {s("chart.latest")}
          </T>
          <Icon name="chevrons-right" size={16} />
        </PressableScale>
      )}
    </>
  );
}

function HeldTime({ x, y, t, iv, fill = C.ink }: { x: number; y: number; t: number; iv: number; fill?: string }) {
  const d = new Date(t);
  const label =
    iv >= INTERVAL_MS["1d"]
      ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
      : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const w = label.length * 6.2 + 14;
  return (
    <G>
      <Rect x={x - w / 2} y={y - 10} width={w} height={20} rx={10} fill={fill} />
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
  picked = null,
  onPick,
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
  /** the selected candle's open time (a hold, let go, selects one); null for none */
  picked?: number | null;
  /** a hold selected this candle (its open time), or a tap cleared the selection (null) */
  onPick?: (t: number | null) => void;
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
  // the price scale is as wide as its widest tag at this market's precision (an off-chart level adds an arrow)
  const nowForWidth = price ?? candles[candles.length - 1]?.c ?? null;
  const axisW = useMemo(
    () =>
      gutterWidth(
        [...levels.map((l) => tagWidth(levelTagText(symbol, l), pinsAtEdge(l) ? ARROW_W : 0)), ...(nowForWidth !== null ? [tagWidth(priceText(symbol, nowForWidth), ARROW_W)] : [])],
        AXIS_W,
      ),
    [levels, symbol, nowForWidth],
  );
  const plotW = W - axisW;
  // the candles' own width: the plot less the padding on its left
  const gw0 = plotW - PAD_L;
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
  const gw = useSharedValue(gw0);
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
    sv.gw.set(gw0);
    sv.gh.set(plotH);
  }, [gw0, plotH, sv.gw, sv.gh]);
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
  const pickRef = useRef(onPick);
  useEffect(() => {
    pickRef.current = onPick;
  }, [onPick]);
  const pickCandle = useCallback((t: number | null) => pickRef.current?.(t), []);
  const pickT = useSharedValue(picked ?? -1);
  useEffect(() => {
    pickT.set(picked ?? -1);
  }, [picked, pickT]);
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
    onFinalize: (e) => {
      "worklet";
      // let go after a hold: that candle stays selected
      const x = sv.scrubX.value;
      if (x >= 0 && !e.canceled) {
        const i = candleAt(sv.ts.value, x, sv.gw.value, sv.right.value, sv.span.value);
        if (i >= 0) {
          pickT.set(sv.ts.value[i]);
          scheduleOnRN(pickCandle, sv.ts.value[i]);
        }
      }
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
  // a single tap (once it is clearly not a double tap) clears the selected candle
  const unpick = useTapGesture({
    numberOfTaps: 1,
    onActivate: () => {
      "worklet";
      if (pickT.value < 0) return;
      pickT.set(-1);
      scheduleOnRN(pickCandle, null);
    },
  });
  const taps = useExclusiveGestures(fit, unpick);
  // one finger: the first of hold-to-scrub, drag and the taps to win takes the touch; a pinch can join at any time
  const oneFinger = useCompetingGestures(scrub, pan, panManual, taps);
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
        axisW={axisW}
        symbol={symbol}
        candles={candles}
        iv={ivMs}
        price={price}
        rising={rising}
        levels={levels}
        picked={picked}
        onScrub={onScrub}
        onView={onView}
        onNow={toNow}
      >
        <PlotPaths sv={sv} width={gw0} height={H} line={line} stale={stale} />
        <GestureDetector gesture={plotGesture}>
          <View
            collapsable={false}
            accessible
            accessibilityRole="image"
            accessibilityLabel={aria}
            accessibilityHint={s("chart.hint")}
            style={[{ position: "absolute", left: PAD_L, top: 0, width: gw0, height: H }, web]}
          />
        </GestureDetector>
        <GestureDetector gesture={axisGesture}>
          <View collapsable={false} accessible={false} style={[{ position: "absolute", left: plotW, top: 0, width: axisW, height: H }, web]} />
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
        // a full 44pt to grab, with a grabber wide enough to read as one
        style={[{ height: 44, alignItems: "center", justifyContent: "center" }, Platform.OS === "web" ? ({ cursor: "ns-resize", touchAction: "none" } as object) : null]}
      >
        <View style={{ width: 48, height: 5, borderRadius: 3, backgroundColor: C.stone }} />
      </View>
    </GestureDetector>
  );
}

/**
 * The controls under the chart, two kinds kept apart: the range shown, as a
 * segmented track of its own; then, on the row below, the candle interval
 * (a candle icon and a dropdown that opens the list), candles or a line, and
 * the change across what is on screen once the chart has been moved. The
 * highlighted range follows the span on screen; none is highlighted between
 * presets.
 */
export function ChartToolbar({
  interval,
  range,
  line,
  viewChange,
  onRange,
  onInterval,
  onLine,
}: {
  interval: CandleInterval;
  range: RangeId | null;
  line: boolean;
  /** the change across the candles on screen, shown only once the chart has been moved; null hides it */
  viewChange: { pct: number; span: number } | null;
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
  const kinds: { line: boolean; icon: "candles" | "line-chart"; label: string }[] = [
    { line: false, icon: "candles", label: s("chart.candles") },
    { line: true, icon: "line-chart", label: s("chart.line") },
  ];
  return (
    <View style={{ gap: space[3] }}>
      {/* the range shown: a track of its own */}
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={s("chart.ranges")}
        style={{ flexDirection: "row", padding: 3, borderRadius: radius.round, backgroundColor: C.sand }}
      >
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
              style={({ pressed }) => [
                {
                  flex: 1,
                  height: 36,
                  borderRadius: radius.round,
                  backgroundColor: on ? C.paper : pressed ? C.stone : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                },
                on ? KNOB : null,
              ]}
            >
              <T step="small" weight="medium" tone={on ? C.ink : C.inkSoft} figures>
                {r.id}
              </T>
            </Pressable>
          );
        })}
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: space[2] }}>
        {/* the candle interval: a dropdown */}
        <Pressable
          onPress={() => setOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={s("chart.intervalButton", { interval: it?.spoken ?? interval })}
          accessibilityHint={s("chart.intervalHint")}
          hitSlop={{ top: 4, bottom: 4 }}
          style={({ pressed }) => ({
            height: 36,
            paddingLeft: space[3],
            paddingRight: space[2],
            flexDirection: "row",
            gap: space[1],
            borderRadius: radius.round,
            borderWidth: 1,
            borderColor: C.stone,
            backgroundColor: pressed ? C.sand : "transparent",
            alignItems: "center",
            justifyContent: "center",
          })}
        >
          <Icon name="candles" size={16} color={C.inkSoft} />
          <T step="small" weight="medium" figures>
            {it?.label ?? interval}
          </T>
          <View style={{ transform: [{ rotate: "90deg" }] }}>
            <Icon name="chevron-right" size={16} color={C.inkSoft} />
          </View>
        </Pressable>

        {/* candles or a line: two clear choices */}
        <View accessibilityRole="radiogroup" accessibilityLabel={s("chart.kind")} style={{ flexDirection: "row", padding: 3, borderRadius: radius.round, backgroundColor: C.sand }}>
          {kinds.map((k) => {
            const on = k.line === line;
            return (
              <Pressable
                key={k.icon}
                onPress={() => {
                  if (on) return;
                  haptic.selection();
                  onLine(k.line);
                }}
                accessibilityRole="radio"
                accessibilityLabel={k.label}
                accessibilityState={{ checked: on }}
                hitSlop={{ top: 7, bottom: 7 }}
                style={({ pressed }) => [
                  {
                    width: 40,
                    height: 30,
                    borderRadius: radius.round,
                    backgroundColor: on ? C.paper : pressed ? C.stone : "transparent",
                    alignItems: "center",
                    justifyContent: "center",
                  },
                  on ? KNOB : null,
                ]}
              >
                <Icon name={k.icon} size={18} color={on ? C.ink : C.inkSoft} />
              </Pressable>
            );
          })}
        </View>

        {/* the change across what is on screen, labelled with its span; the header keeps the 24 hour change */}
        <View style={{ flex: 1, alignItems: "flex-end" }}>
          {viewChange && (
            <T testID="view-change" step="small" tone={C.inkSoft} figures style={{ textAlign: "right" }}>
              {s("chart.viewChange", {
                span: spanLabel(viewChange.span),
                dir: viewChange.pct >= 0 ? s("extra.rising").toLowerCase() : s("extra.falling").toLowerCase(),
                pct: pctFromPct(Math.abs(viewChange.pct)),
              })}
            </T>
          )}
        </View>
      </View>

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
                      <T step="body" weight="medium" tone={on ? C.paper : C.ink} figures>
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

/** The chosen option on a track: a small raised paper knob. */
const KNOB = { ...elevation.raised, shadowOpacity: 0.12, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } };
