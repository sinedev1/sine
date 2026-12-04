import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  HOUR_MS,
  describeMoveFrequency,
  drawdowns,
  logReturns,
  moveDistribution,
  moveFrequency,
  openInterestFlags,
  pctReturns,
  percentileRank,
  quantile,
  realizedVolatility,
  regularize,
  stdev,
  type Point,
} from '../src/market/stats.js';

// Every expected value below was worked out by hand; the comments show the arithmetic.

describe('basics', () => {
  it('sample stdev', () => {
    // mean 5; squared deviations 9+1+1+1+0+0+4+16 = 32; 32/7 = 4.5714; sqrt = 2.13809
    expect(stdev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.13809, 5);
    expect(stdev([1])).toBeNaN();
  });

  it('linear-interpolated quantile', () => {
    expect(quantile([4, 1, 3, 2], 0.5)).toBe(2.5); // halfway between 2 and 3
    expect(quantile([1, 2, 3, 4], 0.9)).toBeCloseTo(3.7, 10); // pos 2.7 -> 3 + 0.7
    expect(quantile([1, 2, 3, 4], 0)).toBe(1);
    expect(quantile([1, 2, 3, 4], 1)).toBe(4);
  });

  it('log and percent returns', () => {
    const lr = logReturns([100, 110, 99]);
    expect(lr[0]).toBeCloseTo(Math.log(1.1), 12); // 0.0953102
    expect(lr[1]).toBeCloseTo(Math.log(0.9), 12); // -0.1053605
    expect(pctReturns([100, 110, 99])).toEqual([10.000000000000009, -9.999999999999998].map((x) => expect.closeTo(x, 9)));
  });

  it('regularize drops the partial "now" point', () => {
    const pts: Point[] = [
      [0, 1],
      [HOUR_MS, 2],
      [2 * HOUR_MS, 3],
      [2 * HOUR_MS + 16 * 60_000, 4],
    ];
    expect(regularize(pts, HOUR_MS).map((p) => p[1])).toEqual([1, 2, 3]);
  });
});

describe('realized volatility', () => {
  it('two returns: sd = |r1 - r2| / sqrt(2)', () => {
    // r1 = ln 1.1 = 0.0953102, r2 = ln 0.9 = -0.1053605, |r1 - r2| = 0.2006707, / 1.4142136 = 0.1418956
    const v = realizedVolatility([100, 110, 99], 2);
    expect(v.n).toBe(2);
    expect(v.daily).toBeCloseTo(0.1418956, 6);
    // annualized = 0.1418956 * sqrt(365) = 0.1418956 * 19.1049732 = 2.710912
    expect(v.annualized).toBeCloseTo(2.710912, 4);
  });

  it('uses only the last window of closes', () => {
    expect(realizedVolatility([50, 100, 110, 99], 2).daily).toBeCloseTo(0.1418956, 6);
  });

  it('constant growth has zero volatility', () => {
    const closes = Array.from({ length: 31 }, (_, i) => 100 * 1.01 ** i);
    expect(realizedVolatility(closes, 30).daily).toBeCloseTo(0, 12);
  });

  it('not enough data gives null', () => {
    expect(realizedVolatility([100, 101], 7)).toMatchObject({ n: 1, daily: null, annualized: null });
  });
});

describe('move frequency ("once every N days")', () => {
  const daily = [1, -6, 2, 5, -1, 0.5, 7, -2, 3, -5]; // 10 days

  it('absolute moves', () => {
    // |r| >= 5: -6, 5, 7, -5 -> 4 of 10 days -> once every 10 / 4 = 2.5 days
    const f = moveFrequency(daily, 5, 1, 'abs');
    expect(f).toMatchObject({ count: 4, probability: 0.4, once_every_days: 2.5, not_seen_in_days: null });
  });

  it('down and up moves', () => {
    expect(moveFrequency(daily, 5, 1, 'down')).toMatchObject({ count: 2, once_every_days: 5 }); // -6, -5
    expect(moveFrequency(daily, -5, 1, 'up')).toMatchObject({ count: 2, once_every_days: 5 }); // 5, 7 (sign of input ignored)
  });

  it('never-seen move reports the sample length', () => {
    expect(moveFrequency(daily, 10, 1)).toMatchObject({ count: 0, once_every_days: null, not_seen_in_days: 10 });
  });

  it('hourly returns convert to days', () => {
    // 48 hourly returns = 2 days, 3 of them >= 2% -> once every 2 / 3 days
    const hourly = Array.from({ length: 48 }, (_, i) => (i % 16 === 0 ? 2.5 : 0.1));
    const f = moveFrequency(hourly, 2, 24);
    expect(f.count).toBe(3);
    expect(f.once_every_days).toBeCloseTo(2 / 3, 12);
  });

  it('distribution summary', () => {
    const d = moveDistribution(daily, 'daily', [5]);
    expect(d.n).toBe(10);
    expect(d.days_covered).toBe(10);
    expect(d.mean_pct).toBeCloseTo(0.45, 12); // sum 4.5 / 10
    expect(d.largest_up_pct).toBe(7);
    expect(d.largest_down_pct).toBe(-6);
    // abs sorted: 0.5 1 1 2 2 3 5 5 6 7 -> median = (2 + 3) / 2 = 2.5
    expect(d.abs_percentiles?.p50).toBe(2.5);
    expect(d.frequency).toHaveLength(3); // abs, down, up for the one ladder step
  });

  it('describes a move in plain words', () => {
    expect(describeMoveFrequency(moveFrequency(daily, 5, 1, 'down'), 'SOL', 'daily')).toBe(
      'A daily drop of 5% or more happens about once every 5 days for SOL.',
    );
    expect(describeMoveFrequency(moveFrequency(daily, 10, 1), 'SOL', 'daily')).toBe(
      'A 10% daily move has not happened for SOL in the last 10 days.',
    );
  });
});

describe('drawdowns', () => {
  // day: 0    1    2   3   4   5    6    7    8    9    10
  const prices = [100, 120, 90, 60, 90, 120, 130, 117, 104, 130, 125];
  const points: Point[] = prices.map((p, i) => [i * DAY_MS, p]);
  const dd = drawdowns(points, 10);

  it('finds the max drawdown', () => {
    // peak 120 (day 1) -> trough 60 (day 3) = -50%, back to 120 on day 5
    expect(dd.max_drawdown_pct).toBeCloseTo(-50, 10);
    expect(dd.max_drawdown).toMatchObject({
      peak_price: 120,
      trough_price: 60,
      peak_to_recovery_days: 4,
      trough_to_recovery_days: 2,
    });
  });

  it('lists episodes over the threshold and the typical recovery', () => {
    // A: -50% recovered in 4 days; B: 130 -> 104 = -20% recovered in 3 days (day 6 -> 9);
    // C: 130 -> 125 = -3.85% is under the 10% threshold.
    expect(dd.episodes.map((e) => Math.round(e.depth_pct))).toEqual([-50, -20]);
    expect(dd.recovered_episode_count).toBe(2);
    expect(dd.typical_recovery_days).toBe(3.5); // median of 4 and 3
  });

  it('reports the current drawdown, including an unrecovered episode', () => {
    expect(dd.current_drawdown_pct).toBeCloseTo((125 / 130 - 1) * 100, 10); // -3.846%
    const all = drawdowns(points, 0);
    expect(all.episodes).toHaveLength(3);
    expect(all.episodes[2]).toMatchObject({ recovered_at: null, peak_to_recovery_days: null });
  });

  it('a rising series has no drawdown', () => {
    const up: Point[] = [1, 2, 3].map((p, i) => [i * DAY_MS, p]);
    expect(drawdowns(up)).toMatchObject({ max_drawdown_pct: 0, max_drawdown: null, typical_recovery_days: null });
  });
});

describe('percentile rank', () => {
  it('mid-rank convention', () => {
    expect(percentileRank(3, [1, 2, 3, 4])).toBe(62.5); // (2 below + 0.5 * 1 equal) / 4
    expect(percentileRank(5, [1, 2, 3, 4])).toBe(100);
    expect(percentileRank(0, [1, 2, 3, 4])).toBe(0);
    expect(percentileRank(1, [])).toBeNull();
  });
});

describe('open interest flags', () => {
  it('flags at the inclusive thresholds', () => {
    expect(openInterestFlags(5, -15)).toMatchObject({ flag_1h: 'sharp_rise', flag_24h: 'sharp_drop', sharp: true });
    expect(openInterestFlags(4.99, 14.9)).toMatchObject({ flag_1h: 'normal', flag_24h: 'normal', sharp: false });
    expect(openInterestFlags(null, 2)).toMatchObject({ flag_1h: null, flag_24h: 'normal', sharp: false });
  });
});
