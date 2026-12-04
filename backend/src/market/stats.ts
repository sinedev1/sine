/**
 * Pure functions for derived market stats. No I/O; everything here is unit-tested
 * against hand-computed cases in test/stats.test.ts.
 *
 * Conventions:
 * - Volatility uses log returns; user-facing moves use simple percent returns.
 * - Crypto trades every day, so annualization uses sqrt(365).
 * - Sample standard deviation (n - 1).
 */

export type Point = [timestampMs: number, price: number];

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

// ------------------------------------------------------------------ basics

export function mean(xs: number[]): number {
  if (xs.length === 0) return NaN;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Sample standard deviation (divides by n - 1). NaN for fewer than 2 values. */
export function stdev(xs: number[]): number {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/** Linear-interpolated quantile (q in [0,1]) of an unsorted array. Same as numpy's default. */
export function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

export function median(xs: number[]): number {
  return quantile(xs, 0.5);
}

/** ln(p[i] / p[i-1]) */
export function logReturns(prices: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) out.push(Math.log(prices[i]! / prices[i - 1]!));
  return out;
}

/** (p[i] / p[i-1] - 1) * 100 */
export function pctReturns(prices: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) out.push((prices[i]! / prices[i - 1]! - 1) * 100);
  return out;
}

/**
 * Keep points on a regular grid: drops any point that comes less than half an interval
 * after the previous kept point. CoinGecko appends a partial "now" point to every chart;
 * this removes it so the last return is a full period.
 */
export function regularize(points: Point[], intervalMs: number): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (prev && p[0] - prev[0] < intervalMs / 2) continue;
    out.push(p);
  }
  return out;
}

// ------------------------------------------------------------------ volatility

export interface RealizedVol {
  /** Window in days. */
  window_days: number;
  /** Number of returns used. */
  n: number;
  /** Stdev of daily log returns, as a fraction (0.04 = 4%). */
  daily: number | null;
  /** daily * sqrt(365), as a fraction. */
  annualized: number | null;
}

/**
 * Realized volatility over the last `windowDays` daily returns.
 * `dailyCloses` must be one close per day, oldest first.
 */
export function realizedVolatility(dailyCloses: number[], windowDays: number): RealizedVol {
  const closes = dailyCloses.slice(-(windowDays + 1));
  const r = logReturns(closes);
  const sd = stdev(r);
  const ok = Number.isFinite(sd);
  return {
    window_days: windowDays,
    n: r.length,
    daily: ok ? sd : null,
    annualized: ok ? sd * Math.sqrt(365) : null,
  };
}

// ------------------------------------------------------------------ move distribution

export type Direction = 'abs' | 'up' | 'down';

export interface MoveFrequency {
  move_pct: number;
  direction: Direction;
  /** Periods in the sample with a move at least this large (in this direction). */
  count: number;
  /** Fraction of periods with such a move. */
  probability: number;
  /** Average days between such moves. null when none occurred in the sample. */
  once_every_days: number | null;
  /** When count is 0: the move did not happen in this many days of data. */
  not_seen_in_days: number | null;
}

/**
 * How often a move of at least `movePct` happens, from a sample of percent returns.
 * periodsPerDay is 1 for daily returns and 24 for hourly returns.
 * Example: 365 daily returns with 73 at or beyond 5% gives once every 5 days.
 */
export function moveFrequency(
  returnsPct: number[],
  movePct: number,
  periodsPerDay: number,
  direction: Direction = 'abs',
): MoveFrequency {
  const x = Math.abs(movePct);
  const hit = (r: number) => (direction === 'abs' ? Math.abs(r) >= x : direction === 'up' ? r >= x : r <= -x);
  const n = returnsPct.length;
  const count = returnsPct.filter(hit).length;
  const days = n / periodsPerDay;
  return {
    move_pct: x,
    direction,
    count,
    probability: n ? count / n : 0,
    once_every_days: count ? days / count : null,
    not_seen_in_days: count ? null : days,
  };
}

export interface MoveDistribution {
  period: 'daily' | 'hourly';
  n: number;
  days_covered: number;
  mean_pct: number | null;
  stdev_pct: number | null;
  /** Percentiles of the absolute move size, in percent. */
  abs_percentiles: { p50: number; p75: number; p90: number; p95: number; p99: number } | null;
  largest_up_pct: number | null;
  largest_down_pct: number | null;
  /** "Once every N days" for a ladder of move sizes. */
  frequency: MoveFrequency[];
}

export const DAILY_MOVE_LADDER = [1, 2, 3, 5, 7, 10, 15, 20];
export const HOURLY_MOVE_LADDER = [0.5, 1, 2, 3, 5];

export function moveDistribution(
  returnsPct: number[],
  period: 'daily' | 'hourly',
  ladder = period === 'daily' ? DAILY_MOVE_LADDER : HOURLY_MOVE_LADDER,
): MoveDistribution {
  const perDay = period === 'daily' ? 1 : 24;
  const n = returnsPct.length;
  const abs = returnsPct.map(Math.abs);
  const sd = stdev(returnsPct);
  return {
    period,
    n,
    days_covered: n / perDay,
    mean_pct: n ? mean(returnsPct) : null,
    stdev_pct: Number.isFinite(sd) ? sd : null,
    abs_percentiles: n
      ? {
          p50: quantile(abs, 0.5),
          p75: quantile(abs, 0.75),
          p90: quantile(abs, 0.9),
          p95: quantile(abs, 0.95),
          p99: quantile(abs, 0.99),
        }
      : null,
    largest_up_pct: n ? Math.max(...returnsPct) : null,
    largest_down_pct: n ? Math.min(...returnsPct) : null,
    frequency: ladder.flatMap((m) => [
      moveFrequency(returnsPct, m, perDay, 'abs'),
      moveFrequency(returnsPct, m, perDay, 'down'),
      moveFrequency(returnsPct, m, perDay, 'up'),
    ]),
  };
}

/** Plain sentence for a move, e.g. "A 7% daily move happens about once every 9 days for SOL." */
export function describeMoveFrequency(f: MoveFrequency, symbol: string, period: 'daily' | 'hourly'): string {
  const size = `${roundTo(f.move_pct, 1)}%`;
  const what =
    f.direction === 'down' ? `A ${period} drop of ${size} or more` : f.direction === 'up' ? `A ${period} rise of ${size} or more` : `A ${size} ${period} move`;
  if (f.once_every_days === null) {
    return `${what} has not happened for ${symbol} in the last ${Math.round(f.not_seen_in_days ?? 0)} days.`;
  }
  const n = f.once_every_days;
  const freq = n < 1.5 ? 'about once a day or more often' : `about once every ${Math.round(n)} days`;
  return `${what} happens ${freq} for ${symbol}.`;
}

// ------------------------------------------------------------------ drawdown

export interface DrawdownEpisode {
  peak_at: string;
  peak_price: number;
  trough_at: string;
  trough_price: number;
  /** Negative percent, e.g. -23.5 */
  depth_pct: number;
  recovered_at: string | null;
  /** Days from peak back to the peak price; null if not yet recovered. */
  peak_to_recovery_days: number | null;
  /** Days from trough back to the peak price; null if not yet recovered. */
  trough_to_recovery_days: number | null;
}

export interface DrawdownStats {
  /** Deepest peak-to-trough fall in the window, negative percent. 0 if price never fell. */
  max_drawdown_pct: number;
  max_drawdown: DrawdownEpisode | null;
  /** Current distance below the running peak, negative percent (0 at a new high). */
  current_drawdown_pct: number;
  /** Episodes at least `episodeThresholdPct` deep. */
  episode_threshold_pct: number;
  episodes: DrawdownEpisode[];
  /** Median peak-to-recovery days of recovered episodes; null if none recovered. */
  typical_recovery_days: number | null;
  recovered_episode_count: number;
}

const iso = (ms: number) => new Date(ms).toISOString();
const days = (ms: number) => ms / DAY_MS;

/**
 * Drawdown episodes: an episode starts when price falls below the running peak and ends
 * when price gets back to that peak (recovered) or the data ends (not recovered).
 */
export function drawdowns(points: Point[], episodeThresholdPct = 10): DrawdownStats {
  const all: DrawdownEpisode[] = [];
  let peakIdx = 0;
  let troughIdx = 0;
  let inDrawdown = false;

  const close = (endIdx: number | null) => {
    const peak = points[peakIdx]!;
    const trough = points[troughIdx]!;
    const end = endIdx === null ? null : points[endIdx]!;
    all.push({
      peak_at: iso(peak[0]),
      peak_price: peak[1],
      trough_at: iso(trough[0]),
      trough_price: trough[1],
      depth_pct: (trough[1] / peak[1] - 1) * 100,
      recovered_at: end ? iso(end[0]) : null,
      peak_to_recovery_days: end ? days(end[0] - peak[0]) : null,
      trough_to_recovery_days: end ? days(end[0] - trough[0]) : null,
    });
  };

  for (let i = 1; i < points.length; i++) {
    const price = points[i]![1];
    const peak = points[peakIdx]![1];
    if (price >= peak) {
      if (inDrawdown) close(i);
      inDrawdown = false;
      peakIdx = i;
      troughIdx = i;
    } else {
      if (!inDrawdown) {
        inDrawdown = true;
        troughIdx = i;
      } else if (price < points[troughIdx]![1]) {
        troughIdx = i;
      }
    }
  }
  if (inDrawdown) close(null);

  const deepest = all.reduce<DrawdownEpisode | null>((m, e) => (!m || e.depth_pct < m.depth_pct ? e : m), null);
  const last = points[points.length - 1];
  const runningPeak = points[peakIdx];
  const episodes = all.filter((e) => e.depth_pct <= -Math.abs(episodeThresholdPct));
  const recovered = episodes.filter((e) => e.peak_to_recovery_days !== null);
  return {
    max_drawdown_pct: deepest ? deepest.depth_pct : 0,
    max_drawdown: deepest,
    current_drawdown_pct: last && runningPeak ? (last[1] / runningPeak[1] - 1) * 100 : 0,
    episode_threshold_pct: Math.abs(episodeThresholdPct),
    episodes,
    typical_recovery_days: recovered.length ? median(recovered.map((e) => e.peak_to_recovery_days!)) : null,
    recovered_episode_count: recovered.length,
  };
}

// ------------------------------------------------------------------ percentile and flags

/**
 * Percentile rank of value within samples, 0-100, using the mid-rank convention:
 * (count below + half the count equal) / n * 100.
 */
export function percentileRank(value: number, samples: number[]): number | null {
  if (samples.length === 0) return null;
  let below = 0;
  let equal = 0;
  for (const s of samples) {
    if (s < value) below++;
    else if (s === value) equal++;
  }
  return ((below + equal / 2) / samples.length) * 100;
}

export type OiFlag = 'sharp_rise' | 'sharp_drop' | 'normal';

export interface OiFlags {
  change_1h_pct: number | null;
  change_24h_pct: number | null;
  flag_1h: OiFlag | null;
  flag_24h: OiFlag | null;
  /** True when either window is flagged sharp. Feeds the oi_shift trigger. */
  sharp: boolean;
  thresholds: { h1_pct: number; h24_pct: number };
}

export const DEFAULT_OI_THRESHOLDS = { h1_pct: 5, h24_pct: 15 };

function flagFor(change: number | null, threshold: number): OiFlag | null {
  if (change === null || !Number.isFinite(change)) return null;
  if (change >= threshold) return 'sharp_rise';
  if (change <= -threshold) return 'sharp_drop';
  return 'normal';
}

/** Flags a sharp open-interest change. Thresholds are inclusive. */
export function openInterestFlags(
  change1hPct: number | null,
  change24hPct: number | null,
  thresholds = DEFAULT_OI_THRESHOLDS,
): OiFlags {
  const flag_1h = flagFor(change1hPct, thresholds.h1_pct);
  const flag_24h = flagFor(change24hPct, thresholds.h24_pct);
  return {
    change_1h_pct: change1hPct,
    change_24h_pct: change24hPct,
    flag_1h,
    flag_24h,
    sharp: (flag_1h !== null && flag_1h !== 'normal') || (flag_24h !== null && flag_24h !== 'normal'),
    thresholds,
  };
}

export function roundTo(x: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(x * f) / f;
}
