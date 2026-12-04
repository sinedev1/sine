/**
 * Scripted scenarios for the price-path harness. Synthetic paths use round numbers so the
 * expected triggers can be worked out by hand (see the comments); one path replays a real
 * recorded SOL hourly series from the CoinGecko fixtures.
 *
 * Paper maths used below: a long fills 2 bps above mark (100 -> 100.02). Maintenance margin is
 * 2.5% of notional, so a 5x long from 100.02 has its liquidation price at about 82.07 and is
 * within 15% of it at or below 96.55 and within 7% at or below 88.25. A 3x long liquidates near 68.4.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FIXTURES_DIR } from '../services.js';
import { pctReturns, stdev } from '../market/stats.js';
import type { Scenario } from './harness.js';

const START = '2026-12-01T12:00:00.000Z';
const long = (leverage: number) => ({ side: 'long' as const, collateral_usd: 100, leverage });

const nearLiqPath = [
  { after_min: 60, price: 98 }, // 16.3% from liq: nothing
  { after_min: 60, price: 96 }, // 14.5%: liq_distance (warn, 15%)
  { after_min: 60, price: 92 }, // 10.8%: already warned
  { after_min: 60, price: 88 }, // 6.7%: liq_distance (critical, 7%)
  { after_min: 60, price: 89 }, // 7.8%: not re-armed (needs > 9%)
];

export const SCENARIOS: Scenario[] = [
  {
    name: 'normal_dip',
    description: 'A 4.2% dip on an asset whose daily moves have a 4% standard deviation: logged as normal_move, no notification.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 4,
    open: long(3),
    steps: [
      { after_min: 60, price: 98.5 },
      { after_min: 60, price: 96.5 }, // -3.5% = 0.875 sd: below the 1 sd logging floor
      { after_min: 60, price: 95.8 }, // -4.2% = 1.05 sd: normal_move (log only)
      { after_min: 60, price: 95.5 }, // same day: not logged again
      { after_min: 60, price: 97 },
    ],
    expect: { fired: ['normal_move'], notified: [], position_status: 'open' },
  },
  {
    name: 'abnormal_move',
    description: 'A 9% drop with a 4% daily standard deviation (2.25 sd): abnormal_move, medium, notifies.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 4,
    open: long(3),
    steps: [
      { after_min: 120, price: 91 },
      { after_min: 60, price: 90.5 }, // cooldown: not again
    ],
    expect: { fired: ['abnormal_move'], notified: ['abnormal_move'], position_status: 'open' },
  },
  {
    name: 'real_invalidation',
    description: 'The thesis says the long is wrong below 95. Price goes to 94.5: invalidation_hit, high, notifies once.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 10,
    open: long(3),
    thesis: {
      reasoning: 'SOL holds 95 support while ETF flows continue.',
      horizon: { days: 14 },
      target: 120,
      invalidations: [{ type: 'price_level', params: { price: 95, direction: 'below' } }],
    },
    steps: [
      { after_min: 60, price: 97 },
      { after_min: 60, price: 94.5 }, // hit
      { after_min: 60, price: 93 }, // already hit
      { after_min: 60, price: 96 },
    ],
    expect: { fired: ['invalidation_hit'], notified: ['invalidation_hit'], position_status: 'open' },
  },
  {
    name: 'near_liquidation',
    description: 'A 5x long walks toward liquidation: liq_distance fires at 15% and again at 7%, both high.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    open: long(5),
    steps: nearLiqPath,
    expect: { fired: ['liq_distance', 'liq_distance'], notified: ['liq_distance', 'liq_distance'], position_status: 'open' },
  },
  {
    name: 'liquidation',
    description: 'The same 5x long keeps falling through its liquidation price (about 82.07): liquidated.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    open: long(5),
    steps: [...nearLiqPath, { after_min: 60, price: 85 }, { after_min: 60, price: 81 }],
    expect: {
      fired: ['liq_distance', 'liq_distance', 'liquidated'],
      notified: ['liq_distance', 'liq_distance', 'liquidated'],
      position_status: 'liquidated',
    },
  },
  {
    name: 'liq_distance_rearm',
    description: 'After the 7% alert, price recovers to 13.6% from liquidation (re-arms 7%) and falls back: the 7% alert fires again.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    open: long(5),
    steps: [
      { after_min: 60, price: 96 }, // warn
      { after_min: 60, price: 88 }, // critical
      { after_min: 60, price: 95 }, // 13.6%: critical re-armed, warn still within 15+2
      { after_min: 60, price: 88 }, // critical again
    ],
    expect: { fired: ['liq_distance', 'liq_distance', 'liq_distance'], notified: ['liq_distance', 'liq_distance', 'liq_distance'] },
  },
  {
    name: 'funding_extreme',
    description: 'Funding moves to the 95th percentile of its own 30-day history: funding_extreme, medium, once per 8 hours.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    open: long(3),
    steps: [
      { after_min: 60, funding_percentile: 60, funding_pct_per_hour: 0.002 },
      { after_min: 60, funding_percentile: 95, funding_pct_per_hour: 0.01 }, // fires
      { after_min: 120, funding_percentile: 97, funding_pct_per_hour: 0.012 }, // cooldown
      { after_min: 120, funding_percentile: 50, funding_pct_per_hour: 0.001 },
    ],
    expect: { fired: ['funding_extreme'], notified: ['funding_extreme'], position_status: 'open' },
  },
  {
    name: 'quiet_hours',
    description: 'In quiet hours a medium trigger (funding_extreme) is stored but not sent; a high one (liq_distance) still notifies.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    settings: { quiet_hours: { start: '00:00', end: '23:59', tz: 'UTC' } },
    open: long(5),
    steps: [
      { after_min: 60, funding_percentile: 95, funding_pct_per_hour: 0.01 },
      { after_min: 60, price: 96 },
    ],
    expect: { fired: ['funding_extreme', 'liq_distance'], notified: ['liq_distance'] },
  },
  {
    name: 'oi_shift',
    description: 'Open interest jumps 7% in an hour (threshold 5%): oi_shift, medium.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    open: long(3),
    steps: [
      { after_min: 60, oi_change_1h_pct: 2 },
      { after_min: 60, oi_change_1h_pct: 7 },
      { after_min: 60, oi_change_1h_pct: -6 }, // cooldown 4h
    ],
    expect: { fired: ['oi_shift'], notified: ['oi_shift'] },
  },
  {
    name: 'horizon_reached',
    description: 'A one-day thesis horizon passes with the price flat: horizon_reached, once.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    open: long(2),
    thesis: { reasoning: 'Short swing into the upgrade.', horizon: { days: 1 }, invalidations: [] },
    steps: [
      { after_min: 720, price: 100 },
      { after_min: 780, price: 100 }, // 25h after open
      { after_min: 120, price: 100 },
    ],
    expect: { fired: ['horizon_reached'], notified: ['horizon_reached'], position_status: 'open' },
  },
  {
    name: 'overtrading_burst',
    description: 'Four quick open/close round trips (8 trades) with no history: overtrading fires once at the 6th trade.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    settings: { notify_level: 'all' }, // overtrading is low severity
    steps: [{ after_min: 30, action: { type: 'round_trips', market: 'ETH', count: 4 } }],
    expect: { fired: ['overtrading'], notified: ['overtrading'] },
  },
  {
    name: 'close_in_drawdown',
    description: 'The user closes a 3x long down about 9% of collateral with no invalidation hit: close_in_drawdown (inline check-in, no push). The close still completes.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 10,
    open: long(3),
    thesis: {
      reasoning: 'Accumulating for the next leg up.',
      horizon: { days: 30 },
      invalidations: [{ type: 'price_level', params: { price: 90, direction: 'below' } }],
    },
    steps: [
      { after_min: 60, price: 97 },
      { after_min: 30, action: { type: 'close' } },
    ],
    expect: { fired: ['close_in_drawdown'], notified: [], position_status: 'closed' },
  },
  {
    name: 'close_in_drawdown_after_invalidation',
    description: 'Same close, but the thesis invalidation (below 98) was hit first: no close_in_drawdown.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 10,
    open: long(3),
    thesis: {
      reasoning: 'Accumulating for the next leg up.',
      horizon: { days: 30 },
      invalidations: [{ type: 'price_level', params: { price: 98, direction: 'below' } }],
    },
    steps: [
      { after_min: 60, price: 97 }, // invalidation_hit
      { after_min: 30, action: { type: 'close' } },
    ],
    expect: { fired: ['invalidation_hit'], notified: ['invalidation_hit'], position_status: 'closed' },
  },
  {
    name: 'close_in_profit',
    description: 'Closing a winning position fires nothing.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 10,
    open: long(3),
    steps: [
      { after_min: 60, price: 103 },
      { after_min: 30, action: { type: 'close' } },
    ],
    expect: { fired: [], notified: [], position_status: 'closed' },
  },
  {
    name: 'checkins_off',
    description: 'checkins_enabled = false: the drawdown close fires nothing.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 10,
    settings: { checkins_enabled: false },
    open: long(3),
    steps: [
      { after_min: 60, price: 97 },
      { after_min: 30, action: { type: 'close' } },
    ],
    expect: { fired: [], notified: [], position_status: 'closed' },
  },
  {
    name: 'agent_off',
    description: 'agent_enabled = false: the liquidation path fires nothing (the position still shows liquidated).',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    settings: { agent_enabled: false },
    open: long(5),
    steps: [...nearLiqPath, { after_min: 60, price: 81 }],
    expect: { fired: [], notified: [], position_status: 'liquidated' },
  },
  {
    name: 'liq_distance_off',
    description: 'triggers.liq_distance.enabled = false: the near-liquidation path fires nothing.',
    market: 'SOL',
    start_at: START,
    initial_price: 100,
    daily_stdev_pct: 20,
    settings: { triggers: { liq_distance: { enabled: false } } },
    open: long(5),
    steps: nearLiqPath,
    expect: { fired: [], notified: [], position_status: 'open' },
  },
];

/**
 * A real path: the last 72 hours of recorded SOL hourly prices (CoinGecko fixture), with the
 * 24h change computed from the same series and the daily standard deviation from the recorded
 * 365-day closes. A 2x long with a thesis wrong 8% below entry.
 */
export function recordedSolScenario(hours = 72): Scenario {
  const read = (days: number) =>
    JSON.parse(
      readFileSync(path.join(FIXTURES_DIR, `coins_solana_market_chart__days-${days}_vs_currency-usd.json`), 'utf8'),
    ).body.prices as Array<[number, number]>;
  const hourly = read(90).slice(0, -1); // drop CoinGecko's partial "now" point
  const daily = read(365).slice(0, -1).map((p) => p[1]);
  const sd = stdev(pctReturns(daily));
  const start = hourly.length - hours - 1;
  const first = hourly[start]!;
  const steps = [];
  for (let i = start + 1; i < hourly.length; i++) {
    const [t, price] = hourly[i]!;
    const prev = hourly[i - 1]![0];
    const dayAgo = hourly[Math.max(0, i - 24)]![1];
    steps.push({ after_min: Math.round((t - prev) / 60_000), price, change_24h_pct: ((price - dayAgo) / dayAgo) * 100 });
  }
  return {
    name: 'recorded_sol_72h',
    description: `Replay of ${hours} recorded SOL hourly prices from ${new Date(first[0]).toISOString()}.`,
    market: 'SOL',
    start_at: new Date(first[0]).toISOString(),
    initial_price: first[1],
    daily_stdev_pct: Number(sd.toFixed(4)),
    open: long(2),
    thesis: (entry) => ({
      reasoning: 'Range holds; wrong 8% below entry.',
      horizon: { days: 30 },
      invalidations: [{ type: 'price_level', params: { price: Number((entry * 0.92).toFixed(2)), direction: 'below' } }],
    }),
    steps,
    expect: { fired: [], notified: [] }, // filled in by the test from a first run (see test/scenarios.test.ts)
  };
}
