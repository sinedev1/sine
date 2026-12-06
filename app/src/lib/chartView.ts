/**
 * The market chart's view, as plain numbers: which stretch of time is on
 * screen, which candle interval suits it, the price range that fits it, the
 * time labels along the bottom and the range preset it matches.
 *
 * The view lives in time, not in candle indexes: `right` is the time at the
 * right edge of the plot (epoch ms) and `span` is how much time the plot shows.
 * So a change of candle interval keeps the same stretch of time on screen, and
 * the time under a pinch stays put across the switch.
 *
 * Functions marked 'worklet' run on the UI thread during a gesture as well as
 * in Node for the tests (test/chart-view.test.mjs). No imports on purpose.
 */

export type IntervalId = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Candle intervals, smallest first, as the candles API serves them. */
export const INTERVAL_ORDER: IntervalId[] = ["1m", "5m", "15m", "1h", "4h", "1d"];
export const INTERVAL_MS: Record<IntervalId, number> = { "1m": MIN, "5m": 5 * MIN, "15m": 15 * MIN, "1h": HOUR, "4h": 4 * HOUR, "1d": DAY };

/** The API serves at most this many candles per interval (backend CANDLE_LIMIT_MAX) and has no paging. */
export const CANDLE_LIMIT_MAX = 200;
/**
 * Thinner than this (points; 6 pixels on a 3x phone), a candle no longer
 * reads: the next larger interval takes over.
 */
export const MIN_SLOT_PX = 2;
/** Zooming in: the next smaller interval takes over once it would show this many candles or fewer. */
export const DOWN_SWITCH_CANDLES = 60;
/** The closest zoom: about eight 1 minute candles. */
export const MIN_SPAN = 8 * MIN;
/** At most this much empty space to the right of the newest candle, as a share of the view. */
export const FUTURE_SHARE = 0.5;

/**
 * Range presets for the pills: each sets the span and an interval that shows
 * it with real candles, few enough to stay readable on a phone (at most about
 * 150, so a preset never trips the zoom-out switch) and within the 200 the API
 * serves. 1 year would need 365 daily candles, so it is not offered.
 */
export type RangeId = "1D" | "1W" | "1M" | "3M" | "6M";
export const RANGES: { id: RangeId; ms: number; interval: IntervalId }[] = [
  { id: "1D", ms: DAY, interval: "15m" },
  { id: "1W", ms: 7 * DAY, interval: "4h" },
  { id: "1M", ms: 30 * DAY, interval: "1d" },
  { id: "3M", ms: 90 * DAY, interval: "1d" },
  { id: "6M", ms: 180 * DAY, interval: "1d" },
];

/** The view a freshly picked interval opens with: its range preset when it has one, else 80 candles. */
export function defaultSpanFor(id: IntervalId): number {
  const r = RANGES.find((x) => x.interval === id);
  return r ? r.ms : INTERVAL_MS[id] * 80;
}

/**
 * The interval that suits a span. Zooming out past what `current` shows well
 * (candles thinner than MIN_SLOT_PX, or more candles than are loaded) steps
 * up; zooming in until the next smaller interval would show
 * DOWN_SWITCH_CANDLES or fewer steps down. The gap between the two rules is
 * the hysteresis, so the interval does not flap at a boundary.
 * `loaded` is how many candles of `current` are loaded (a young pool may have
 * fewer than the limit).
 */
export function intervalForSpan(span: number, current: IntervalId, plotW: number, loaded: number): IntervalId {
  "worklet";
  let i = INTERVAL_ORDER.indexOf(current);
  if (i < 0) return current;
  const slotCap = Math.max(10, plotW / MIN_SLOT_PX);
  let moved = false;
  while (i < INTERVAL_ORDER.length - 1) {
    const id = INTERVAL_ORDER[i];
    const have = id === current && loaded > 1 ? Math.min(loaded, CANDLE_LIMIT_MAX) : CANDLE_LIMIT_MAX;
    if (span / INTERVAL_MS[id] > Math.min(slotCap, have)) {
      i++;
      moved = true;
    } else break;
  }
  if (!moved) {
    while (i > 0) {
      const smaller = INTERVAL_ORDER[i - 1];
      if (span / INTERVAL_MS[smaller] <= Math.min(DOWN_SWITCH_CANDLES, slotCap)) i--;
      else break;
    }
  }
  return INTERVAL_ORDER[i];
}

/** The widest span allowed: anything up to 200 daily candles, and no further than the loaded daily data once on 1d. */
export function maxSpanFor(current: IntervalId, dataStart: number, dataEnd: number): number {
  "worklet";
  const cap = CANDLE_LIMIT_MAX * DAY;
  if (current !== "1d" || !(dataEnd > dataStart)) return cap;
  return Math.min(cap, Math.max((dataEnd - dataStart) * 1.15, 14 * DAY));
}

export function clampSpan(span: number, current: IntervalId, dataStart: number, dataEnd: number): number {
  "worklet";
  return Math.min(maxSpanFor(current, dataStart, dataEnd), Math.max(MIN_SPAN, span));
}

/**
 * Keep the view on the data: the oldest candle can come to the left edge and
 * no further; the newest can leave up to FUTURE_SHARE of the view empty on
 * its right. With less data than the span, the data sits to the right.
 * `dataEnd` is the close time of the newest candle.
 */
export function clampRight(right: number, span: number, dataStart: number, dataEnd: number): number {
  "worklet";
  if (!(dataEnd > dataStart)) return right;
  const lo = Math.min(dataStart + span, dataEnd);
  const hi = Math.max(lo, dataEnd + span * FUTURE_SHARE);
  return Math.min(hi, Math.max(lo, right));
}

/** Index of the first time in a sorted list at or after t (the list's length when none). */
export function lowerBound(ts: number[], t: number): number {
  "worklet";
  let lo = 0;
  let hi = ts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The candle under a point of the plot: `x` from the plot's left edge, `w` the
 * plot's width, the view ending at `right` and `span` wide. The last candle
 * opening at or before that time; -1 with no candles.
 */
export function candleAt(ts: number[], x: number, w: number, right: number, span: number): number {
  "worklet";
  if (ts.length === 0 || !(w > 0)) return -1;
  const t = right - ((w - x) / w) * span;
  return Math.min(ts.length - 1, Math.max(0, lowerBound(ts, t + 1) - 1));
}

/** The index of the candle that opens exactly at `t`, or -1. */
export function candleIndexAt(ts: number[], t: number): number {
  const i = lowerBound(ts, t);
  return i < ts.length && ts[i] === t ? i : -1;
}

/**
 * One candle's stretch of time for the agent: from its open to its close
 * (the next candle's open), as ISO times.
 */
export function candleWindow(openMs: number, interval: IntervalId): { interval: IntervalId; from: string; to: string } {
  return { interval, from: new Date(openMs).toISOString(), to: new Date(openMs + INTERVAL_MS[interval]).toISOString() };
}

/**
 * The indexes [from, to) of candles that touch [left, right], given candle
 * open times `ts` (sorted) and the interval in ms.
 */
export function visibleRange(ts: number[], iv: number, left: number, right: number): [number, number] {
  "worklet";
  const from = lowerBound(ts, left - iv);
  const to = lowerBound(ts, right);
  return [from, Math.max(from, to)];
}

/**
 * The price range that fits the visible candles, with `pad` of the range
 * added above and below. `extra` (the live price) counts only when the newest
 * candle is on screen. Null when nothing is visible.
 */
export function fitY(
  ts: number[],
  lows: number[],
  highs: number[],
  iv: number,
  left: number,
  right: number,
  extra: number | null,
  pad = 0.08,
): [number, number] | null {
  "worklet";
  const [from, to] = visibleRange(ts, iv, left, right);
  if (to <= from) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = from; i < to; i++) {
    if (lows[i] < lo) lo = lows[i];
    if (highs[i] > hi) hi = highs[i];
  }
  if (extra !== null && Number.isFinite(extra) && to === ts.length) {
    lo = Math.min(lo, extra);
    hi = Math.max(hi, extra);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  const span = hi - lo || Math.abs(hi) * 0.002 || 1;
  return [lo - span * pad, hi + span * pad];
}

/** Stretch (factor > 1) or squeeze a price range about its middle. */
export function scaleRange(min: number, max: number, factor: number): [number, number] {
  "worklet";
  const mid = (min + max) / 2;
  const half = ((max - min) / 2) * Math.min(20, Math.max(0.05, factor));
  return [mid - half, mid + half];
}

/** The range pill the span is closest to, within a factor of 2 either way; null between presets. */
export function rangeForSpan(span: number): RangeId | null {
  let best: RangeId | null = null;
  let bestD = Math.log(2);
  for (const r of RANGES) {
    const d = Math.abs(Math.log(span / r.ms));
    if (d <= bestD) {
      bestD = d;
      best = r.id;
    }
  }
  return best;
}

/** A span in a few characters: 45m, 24h, 7d, 3mo. */
export function spanLabel(span: number): string {
  if (span < 2 * HOUR) return `${Math.max(1, Math.round(span / MIN))}m`;
  if (span < 2 * DAY) return `${Math.round(span / HOUR)}h`;
  if (span < 45 * DAY) return `${Math.round(span / DAY)}d`;
  return `${Math.round(span / (30 * DAY))}mo`;
}

/**
 * The change across what is on screen: the first visible candle's open to the
 * last visible candle's close, in percent, with the span those candles cover.
 * Null with fewer than two visible candles (nothing is made up).
 */
export function visibleChange(
  candles: { t: number; o: number; c: number }[],
  iv: number,
  left: number,
  right: number,
): { pct: number; span: number } | null {
  const ts = candles.map((c) => c.t);
  // a candle counts when its middle is on screen
  const from = lowerBound(ts, left - iv / 2);
  const to = lowerBound(ts, right - iv / 2);
  if (to - from < 2) return null;
  const a = candles[from];
  const b = candles[to - 1];
  if (!a.o) return null;
  return { pct: ((b.c - a.o) / a.o) * 100, span: b.t + iv - a.t };
}

/* ------------------------------------------------------------------ time labels */

type Step = { ms: number; unit: "minute" | "hour" | "day" | "month"; n: number };
const STEPS: Step[] = [
  ...[1, 2, 5, 10, 15, 30].map((n) => ({ ms: n * MIN, unit: "minute" as const, n })),
  ...[1, 2, 3, 6, 12].map((n) => ({ ms: n * HOUR, unit: "hour" as const, n })),
  ...[1, 2, 3, 7, 14].map((n) => ({ ms: n * DAY, unit: "day" as const, n })),
  ...[1, 2, 3, 6, 12].map((n) => ({ ms: n * 30 * DAY, unit: "month" as const, n })),
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function clock(d: Date): string {
  const h = d.getHours();
  const m = d.getMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const ap = h < 12 ? "AM" : "PM";
  return m === 0 ? `${h12} ${ap}` : `${h12}:${String(m).padStart(2, "0")}`;
}

export type TimeTick = { t: number; label: string; major: boolean };

/**
 * Time labels for the visible span in local time, at least `minGapPx` apart:
 * clock times when zoomed in ("6 PM", "6:30"), with the date at midnight
 * ("Dec 5"); day numbers for days, the month's name on the 1st; month names
 * for months, the year in January.
 */
export function timeTicks(left: number, right: number, plotW: number, minGapPx = 64): TimeTick[] {
  const span = right - left;
  if (!(span > 0) || !(plotW > 0)) return [];
  const step = STEPS.find((s) => (s.ms / span) * plotW >= minGapPx) ?? STEPS[STEPS.length - 1];
  const out: TimeTick[] = [];
  const d = new Date(left);
  if (step.unit === "month") {
    d.setHours(0, 0, 0, 0);
    d.setDate(1);
    while (d.getMonth() % step.n !== 0) d.setMonth(d.getMonth() + 1);
    while (d.getTime() < left) d.setMonth(d.getMonth() + step.n);
    while (d.getTime() <= right && out.length < 40) {
      const jan = d.getMonth() === 0;
      out.push({ t: d.getTime(), label: jan ? String(d.getFullYear()) : MONTHS[d.getMonth()], major: jan });
      d.setMonth(d.getMonth() + step.n);
    }
    return out;
  }
  if (step.unit === "day") {
    d.setHours(0, 0, 0, 0);
    while (d.getTime() <= right && out.length < 80) {
      const day = d.getDate();
      const inMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      // every n-th day of the month, counted from the 1st, so the 1st is always a label;
      // a label too close before the next 1st is dropped
      const fits = day === 1 || ((day - 1) % step.n === 0 && inMonth - day + 1 >= step.n / 2 + 0.5);
      if (d.getTime() >= left && fits) {
        const first = day === 1;
        out.push({ t: d.getTime(), label: first ? MONTHS[d.getMonth()] : String(day), major: first });
      }
      d.setDate(d.getDate() + 1);
    }
    return out;
  }
  // minutes and hours: on the step's grid from local midnight
  d.setHours(0, 0, 0, 0);
  const startOfDay = d.getTime();
  const k = Math.ceil((left - startOfDay) / step.ms);
  let t = startOfDay + k * step.ms;
  while (t <= right && out.length < 80) {
    const at = new Date(t);
    const midnight = at.getHours() === 0 && at.getMinutes() === 0;
    out.push({ t, label: midnight ? `${MONTHS[at.getMonth()]} ${at.getDate()}` : clock(at), major: midnight });
    t += step.ms;
  }
  return out;
}

/* ------------------------------------------------------------------ price labels */

/**
 * A tag on the price scale to place: its id, the y it wants (its line's true
 * y, or the plot edge for a level off screen), its height and its priority
 * (higher keeps its place; liquidation > price now > entry > plan lines).
 */
export type LabelBox = { id: string; y: number; h: number; priority: number };

/**
 * Where each tag is drawn, so no two tags overlap and every tag stays inside
 * [top, bottom]. The lines themselves never move; only their tags do.
 * Higher priority tags are placed first at the y they want (clamped into the
 * plot); each later tag goes to the free spot nearest the y it wants, at
 * least `gap` from every placed tag. A tag with no free spot left is dropped
 * (null). Returned in the order given.
 */
export function layoutLabels(items: LabelBox[], top: number, bottom: number, gap = 5): (number | null)[] {
  const order = items.map((_, i) => i).sort((a, b) => items[b].priority - items[a].priority || a - b);
  const placed: { y: number; h: number }[] = [];
  const out: (number | null)[] = items.map(() => null);
  const clampIn = (y: number, h: number) => Math.min(bottom - h / 2, Math.max(top + h / 2, y));
  const fits = (y: number, h: number) =>
    y - h / 2 >= top - 0.01 && y + h / 2 <= bottom + 0.01 && placed.every((p) => Math.abs(p.y - y) >= (p.h + h) / 2 + gap - 0.01);
  for (const i of order) {
    const { y: want, h } = items[i];
    if (!Number.isFinite(want) || h > bottom - top) continue;
    const candidates = [clampIn(want, h)];
    for (const p of placed) {
      const d = (p.h + h) / 2 + gap;
      candidates.push(p.y - d, p.y + d);
    }
    let best: number | null = null;
    for (const c of candidates) {
      if (!fits(c, h)) continue;
      if (best === null || Math.abs(c - want) < Math.abs(best - want)) best = c;
    }
    if (best !== null) {
      placed.push({ y: best, h });
      out[i] = best;
    }
  }
  return out;
}

/** Rough width of a tag in points for its text at 11pt (tabular figures), with its padding. */
export function tagWidth(label: string, extra = 0): number {
  return Math.ceil(label.length * 6.4 + 14 + extra);
}

/** The price scale's width: room for the widest tag, never under `min` (a thumb's width to drag it). */
export function gutterWidth(widths: number[], min = 60, max = 132): number {
  let w = min;
  for (const x of widths) if (Number.isFinite(x) && x + 4 > w) w = x + 4;
  return Math.min(max, Math.ceil(w));
}
