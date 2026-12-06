import { describe, expect, it } from 'vitest';
import {
  buildOverview,
  chartRange,
  chartRangeTemplate,
  diffSnapshots,
  exposureLine,
  firstPattern,
  leverageAboveMedian,
  liqMovePct,
  NOTHING_CHANGED,
  planShare,
  planStatuses,
  previewOrder,
  reopenAfterLoss,
  snapshotOf,
  type HistoryTrade,
  type OverviewPosition,
  type PositionSnapshot,
} from '../src/agent/insights.js';
import { defaultRules, defaultTriggerSettings, mergeRules } from '../src/agent/settings.js';
import type { Thesis } from '../src/agent/thesis.js';
import type { MarketPoint } from '../src/perps/feed.js';

const NOW = new Date('2026-12-05T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

const snap = (p: Partial<PositionSnapshot> = {}): PositionSnapshot => ({
  at: hoursAgo(3),
  mark: 100,
  size: 10,
  collateral_usd: 100,
  pnl_usd: 0,
  liq_distance_pct: 20,
  funding_rate_pct_per_hour: 0.001,
  ...p,
});
const levels = { warn_pct: 15, critical_pct: 7 };

describe('since you last looked', () => {
  it('says nothing below the thresholds', () => {
    const d = diffSnapshots({ market: 'SOL', side: 'long', leverage: 2, before: snap(), after: snap({ mark: 100.3, pnl_usd: 3, liq_distance_pct: 20.2 }), liqLevels: levels, hidePnl: false }, NOW);
    expect(d).toEqual({ changed: false, rows: [], summary: NOTHING_CHANGED });
  });

  it('reports a price move with direction for the side, and keeps the price row as the anchor', () => {
    const before = snap();
    const after = snap({ mark: 102, pnl_usd: 20, liq_distance_pct: 21.5 });
    const long = diffSnapshots({ market: 'SOL', side: 'long', leverage: 10, before, after, liqLevels: levels, hidePnl: false }, NOW);
    expect(long.changed).toBe(true);
    expect(long.rows.map((r) => r.key)).toEqual(['mark', 'pnl', 'liq_distance']);
    expect(long.rows[0]).toMatchObject({ before: '$100.00', after: '$102.00', direction: 'better' });
    expect(long.rows[1]).toMatchObject({ before: '$0.00', after: '+$20.00', direction: 'better', pnl: true });
    expect(long.summary).toBe('Since you last looked 3 hours ago, SOL is up 2.0%. Liquidation is now 21.5% away, from 20.0%.');
    const short = diffSnapshots({ market: 'SOL', side: 'short', leverage: 10, before, after: snap({ mark: 102, pnl_usd: -20 }), liqLevels: levels, hidePnl: false }, NOW);
    expect(short.rows[0]!.direction).toBe('worse');
  });

  it('a small move at high leverage is material; the P&L row is left out when hidden or the size changed', () => {
    const d = diffSnapshots({ market: 'SOL', side: 'long', leverage: 20, before: snap(), after: snap({ mark: 99.7, pnl_usd: -30 }), liqLevels: levels, hidePnl: true }, NOW);
    expect(d.changed).toBe(true);
    expect(d.rows.map((r) => r.key)).toEqual(['mark']);
    expect(d.rows[0]!.after).toBe('$99.70');
    const added = diffSnapshots({ market: 'SOL', side: 'long', leverage: 2, before: snap(), after: snap({ mark: 101, size: 20, pnl_usd: 40 }), liqLevels: levels, hidePnl: false }, NOW);
    expect(added.rows.map((r) => r.key)).toEqual(['mark']);
  });

  it('crossing an alert level counts even when the change is small', () => {
    const d = diffSnapshots({ market: 'SOL', side: 'long', leverage: 2, before: snap({ liq_distance_pct: 15.3 }), after: snap({ liq_distance_pct: 14.6 }), liqLevels: levels, hidePnl: false }, NOW);
    expect(d.changed).toBe(true);
    expect(d.rows.find((r) => r.key === 'liq_distance')).toMatchObject({ before: '15.3%', after: '14.6%', direction: 'worse' });
  });

  it('funding turning against the side', () => {
    const d = diffSnapshots({ market: 'ETH', side: 'long', leverage: 2, before: snap({ funding_rate_pct_per_hour: -0.002 }), after: snap({ funding_rate_pct_per_hour: 0.003 }), liqLevels: levels, hidePnl: false }, NOW);
    expect(d.rows.find((r) => r.key === 'funding')).toMatchObject({ before: '−0.0020% an hour', after: '0.0030% an hour', direction: 'worse' });
    expect(d.summary).toBe('Since you last looked 3 hours ago, ETH is about where it was. Funding now runs against your long.');
  });

  it('snapshots record which plan rows were met', () => {
    const s = snapshotOf({ markPrice: 1, size: 1, collateralUsd: 1, unrealizedPnlUsd: null, liqDistancePct: 9 }, null, NOW, [
      { label: 'A', status: 'met', detail: '' },
      { label: 'B', status: 'not_met', detail: '' },
    ]);
    expect(s).toMatchObject({ plan_met: ['A'], pnl_usd: null, liq_distance_pct: 9, at: NOW.toISOString() });
  });
});

const point = (p: Partial<MarketPoint> = {}): MarketPoint => ({
  symbol: 'SOL',
  price: 100,
  at: NOW.toISOString(),
  change24hPct: 0,
  dailyStdevPct: 5,
  fundingRatePctPerHour: 0.001,
  fundingSource: 'test',
  fundingPercentile: 50,
  fundingPercentileSource: 'test',
  oiChange1hPct: 0,
  oiChange24hPct: -3,
  ...p,
});
const view = (p: Partial<Parameters<typeof planStatuses>[1]> = {}) => ({
  id: 'p1',
  market: 'SOL',
  side: 'long' as const,
  size: 10,
  entryPrice: 100,
  markPrice: 100,
  leverage: 5,
  liqPrice: 82,
  liqDistancePct: 18,
  marginHealth: 0.9,
  unrealizedPnlUsd: 0,
  collateralUsd: 200,
  openedAt: hoursAgo(29),
  ...p,
});
const inv = (type: string, params: Record<string, unknown>, status: 'active' | 'hit' = 'active') => ({ id: type, type: type as any, params, status, evaluated: type !== 'custom_text', hit_at: null, hit_snapshot: null });
const thesis = (invs: Thesis['invalidations'], extra: Partial<Thesis> = {}): Thesis => ({
  id: 't',
  position_id: 'p1',
  reasoning: 'x',
  horizon: null,
  horizon_ends_at: null,
  target: null,
  invalidations: invs,
  created_at: NOW.toISOString(),
  updated_at: NOW.toISOString(),
  ...extra,
});

describe('plan condition status', () => {
  it('is empty without a plan', () => {
    expect(planStatuses(null, view(), point(), NOW)).toEqual([]);
  });

  it('gives one row per condition, then target and horizon', () => {
    const t = thesis(
      [
        inv('price_level', { price: 95, direction: 'below' }),
        inv('price_level', { price: 98, direction: 'below' }, 'hit'),
        inv('time_elapsed', { hours: 48 }),
        inv('funding_above', { rate_pct: 0.05, per_hours: 8 }),
        inv('oi_drop', { pct: 2, window: '24h' }),
        inv('custom_text', { text: 'the ETF story fades' }),
      ],
      { target: 120, horizon_ends_at: new Date(NOW.getTime() + 4 * 86400_000).toISOString() },
    );
    const rows = planStatuses(t, view(), point(), NOW);
    expect(rows).toEqual([
      { label: 'Price at or below $95.00', status: 'not_met', detail: 'Price is 5.0% away' },
      { label: 'Price at or below $98.00', status: 'mixed', detail: 'Reached earlier, not now' },
      { label: '48 hours since opening', status: 'pending', detail: '19 hours remaining' },
      { label: 'Funding above 0.05% per 8h', status: 'not_met', detail: 'Funding is 0.0080% per 8h' },
      { label: 'Open interest down 2% in 24h', status: 'met', detail: 'Condition met' },
      { label: 'The ETF story fades', status: 'manual', detail: 'Not checked automatically' },
      { label: 'Target $120.00', status: 'not_met', detail: 'Price is 20.0% from your target' },
      { label: 'Horizon 9 Dec', status: 'pending', detail: '4 days remaining' },
    ]);
  });

  it('marks a line met at the price and a time limit passed', () => {
    const t = thesis([inv('price_level', { price: 101, direction: 'below' }), inv('time_elapsed', { hours: 24 })]);
    expect(planStatuses(t, view(), point({ fundingRatePctPerHour: null }), NOW).map((r) => r.status)).toEqual(['met', 'met']);
  });
});

describe('order preview', () => {
  const base = {
    market: 'SOL',
    side: 'long' as const,
    margin_usd: 100,
    leverage: 10,
    notional_usd: 1000,
    est_fill_price: 100,
    liq_price: 92.3,
    fee_usd: 0.5,
    open: [],
    free_collateral_usd: 1000,
    rules: defaultRules(),
    realized_24h_usd: 0,
    agent_enabled: true,
  };

  it('builds the scenario table, the liquidation move and the sentence', () => {
    const p = previewOrder(base);
    expect(p.liq_move_pct).toBe(7.7);
    expect(p.scenarios).toEqual([
      { move_pct: -5, pnl_usd: -50, roe_pct: -50, beyond_liquidation: false },
      { move_pct: -2, pnl_usd: -20, roe_pct: -20, beyond_liquidation: false },
      { move_pct: -1, pnl_usd: -10, roe_pct: -10, beyond_liquidation: false },
      { move_pct: 1, pnl_usd: 10, roe_pct: 10, beyond_liquidation: false },
      { move_pct: 2, pnl_usd: 20, roe_pct: 20, beyond_liquidation: false },
      { move_pct: 5, pnl_usd: 50, roe_pct: 50, beyond_liquidation: false },
    ]);
    expect(p.sentence).toBe('At 10× a 1% move against you is about 10% of your margin, before fees and funding.');
    expect(p.account).toEqual({ exposure_before_usd: 0, exposure_after_usd: 1000, free_collateral_after_usd: 899.5, line: null });
    expect(p.reminders).toEqual([]);
  });

  it('caps a move past liquidation at the margin', () => {
    const p = previewOrder({ ...base, leverage: 25, notional_usd: 2500, liq_price: 98.1 });
    expect(p.liq_move_pct).toBe(1.9);
    expect(p.scenarios[0]).toEqual({ move_pct: -5, pnl_usd: -100, roe_pct: -100, beyond_liquidation: true });
    expect(p.scenarios[2]).toEqual({ move_pct: -1, pnl_usd: -25, roe_pct: -25, beyond_liquidation: false });
    expect(p.scenarios[5]!.beyond_liquidation).toBe(false);
  });

  it('a short is liquidated by a rise; a long at 1× cannot be', () => {
    expect(liqMovePct('short', 100, 105)).toBe(5);
    expect(liqMovePct('long', 100, 0)).toBeNull();
    expect(previewOrder({ ...base, free_collateral_usd: null }).account.free_collateral_after_usd).toBeNull();
  });

  it('describes exposure on the side and its concentration', () => {
    const open = [
      { market: 'SOL', side: 'long' as const, notional_usd: 2000 },
      { market: 'BTC', side: 'long' as const, notional_usd: 1200 },
      { market: 'ETH', side: 'long' as const, notional_usd: 500 },
      { market: 'JUP', side: 'short' as const, notional_usd: 300 },
    ];
    expect(exposureLine('long', 'SOL', 1000, open).line).toBe('Your long exposure would go from $3,700 to $4,700; 89% would be in two coins, SOL and BTC.');
    expect(exposureLine('short', 'SOL', 1000, open.slice(0, 1)).line).toBe('This would be your only short. Your long exposure is $2,000.');
    expect(exposureLine('long', 'BTC', 500, open.slice(0, 1)).line).toBe('Your long exposure would go from $2,000 to $2,500; 80% would be in SOL.');
  });

  it('reminds only of the rules the order crosses, and never when the agent is off', () => {
    const rules = mergeRules({ max_leverage: 5, max_margin_usd: 500, max_daily_loss_usd: 150, junk: 3 });
    const p = previewOrder({ ...base, rules, realized_24h_usd: -40 });
    expect(p.reminders).toEqual([
      { id: 'max_leverage', text: 'You set a maximum of 5× for yourself. This order is 10×.' },
    ]);
    const q = previewOrder({ ...base, margin_usd: 600, leverage: 2, rules, realized_24h_usd: -80 });
    expect(q.reminders.map((r) => r.id)).toEqual(['max_margin', 'max_daily_loss']);
    expect(q.reminders[1]!.text).toBe('You set a daily loss limit of $150.00, with $70.00 of it left today. This order puts $600.00 of margin at risk.');
    expect(previewOrder({ ...base, rules, realized_24h_usd: -200 }).reminders[1]!.text).toBe('You set a daily loss limit of $150.00. Trades closed in the last 24 hours lost $200.00.');
    expect(previewOrder({ ...base, rules, realized_24h_usd: null, leverage: 2 }).reminders).toEqual([]);
    expect(previewOrder({ ...base, rules, agent_enabled: false }).reminders).toEqual([]);
  });
});

describe('patterns from history', () => {
  const trade = (i: number, p: Partial<HistoryTrade> = {}): HistoryTrade => ({
    id: `t${i}`,
    market: 'SOL',
    side: 'long',
    leverage: 3,
    opened_at: hoursAgo(200 - i * 10),
    closed_at: hoursAgo(195 - i * 10),
    realized_pnl_usd: 5,
    had_plan: true,
    ...p,
  });

  it('needs enough trades to say anything', () => {
    const few = [0, 1, 2, 3, 4].map((i) => trade(i, { had_plan: false }));
    expect(reopenAfterLoss(few, NOW)).toBeNull();
    expect(planShare(few, NOW)).toBeNull();
    expect(firstPattern(few, [], NOW)).toBeNull();
  });

  it('counts positions opened within 15 minutes of closing a loss', () => {
    const trades: HistoryTrade[] = [];
    for (let i = 0; i < 6; i++) trades.push(trade(i));
    // Three losses, each followed by an open 5 minutes later.
    for (let k = 0; k < 3; k++) {
      const closed = minutesAgo(600 - k * 120);
      trades.push(trade(10 + k, { opened_at: minutesAgo(700 - k * 120), closed_at: closed, realized_pnl_usd: -20 }));
      trades.push(trade(20 + k, { opened_at: minutesAgo(595 - k * 120), closed_at: null, realized_pnl_usd: null }));
    }
    const p = reopenAfterLoss(trades, NOW)!;
    expect(p).toMatchObject({ id: 'reopen_after_loss', count: 3, of: 12 });
    expect(p.text).toBe('In the last 30 days you opened three of 12 positions within 15 minutes of closing one at a loss.');
  });

  it('notes an open position far above the trader’s own median leverage', () => {
    const trades = Array.from({ length: 9 }, (_, i) => trade(i, { leverage: 4 }));
    const p = leverageAboveMedian(trades, [{ id: 'x', market: 'BTC', side: 'short', leverage: 15 }], NOW)!;
    expect(p.text).toBe('Your BTC short is at 15×. Over your last 9 positions in 30 days, your median was 4×.');
    expect(leverageAboveMedian(trades, [{ id: 'x', market: 'BTC', side: 'short', leverage: 6 }], NOW)).toBeNull();
  });

  it('gives the share of closed trades with a plan when under half', () => {
    const trades = Array.from({ length: 10 }, (_, i) => trade(i, { had_plan: i < 3 }));
    expect(planShare(trades, NOW)!.text).toBe('Three of your 10 closed trades in the last 30 days had a plan.');
    expect(planShare(Array.from({ length: 10 }, (_, i) => trade(i, { had_plan: i < 5 })), NOW)).toBeNull();
  });
});

describe('overview', () => {
  const triggers = defaultTriggerSettings();
  const pos = (p: Partial<OverviewPosition> = {}): OverviewPosition => ({
    id: 'p1',
    market: 'SOL',
    side: 'long',
    leverage: 5,
    notional_usd: 1000,
    collateral_usd: 200,
    liq_distance_pct: 18,
    plan: [],
    has_plan: false,
    last_seen: null,
    funding_rate_pct_per_hour: 0.001,
    funding_percentile: 50,
    ...p,
  });
  const run = (positions: OverviewPosition[], extra: Partial<Parameters<typeof buildOverview>[0]> = {}) =>
    buildOverview({ agentEnabled: true, checkinsEnabled: true, triggers, rules: defaultRules(), positions, pattern: null, hideMoney: false, ...extra });

  it('is quiet when nothing is material', () => {
    const o = run([pos()]);
    expect(o).toMatchObject({ quiet: true, headline: 'Nothing significant has changed.', items: [] });
    expect(o.watching.map((w) => w.id)).toEqual([
      'trigger:liq_distance',
      'trigger:funding_extreme',
      'trigger:abnormal_move',
      'trigger:oi_shift',
      'trigger:overtrading',
      'trigger:close_in_drawdown',
    ]);
    expect(o.watching[0]!.detail).toBe('You hear when a position is within 15% and 7% of liquidation');
  });

  it('says nothing and watches nothing when the agent is off', () => {
    expect(run([pos({ liq_distance_pct: 3 })], { agentEnabled: false })).toEqual({ quiet: true, headline: 'Nothing significant has changed.', items: [], watching: [] });
  });

  it('puts position risk first, warn above notice, and at most three items', () => {
    const o = run([
      pos({ id: 'a', market: 'SOL', liq_distance_pct: 5.2 }),
      pos({ id: 'b', market: 'BTC', liq_distance_pct: 12, last_seen: { at: hoursAgo(2), liq_distance_pct: 30 } }),
      pos({ id: 'c', market: 'ETH', funding_rate_pct_per_hour: 0.02 }),
      pos({ id: 'd', market: 'JUP', liq_distance_pct: 25, last_seen: { at: hoursAgo(2), liq_distance_pct: 40 } }),
    ]);
    expect(o.quiet).toBe(false);
    expect(o.headline).toBe("Here's what matters to you.");
    expect(o.items).toHaveLength(3);
    expect(o.items[0]).toMatchObject({ kind: 'position_risk', tone: 'warn', body: 'Your SOL long is 5.2% from liquidation, inside your 7% alert level.', action: { type: 'open_market', symbol: 'SOL', label: 'Open SOL' } });
    expect(o.items[1]!.body).toBe('Your BTC long is 12.0% from liquidation, inside your 15% alert level.');
    expect(o.items[2]!.body).toBe('Your JUP long is 25.0% from liquidation, down from 40.0% when you last looked.');
  });

  it('reports a plan line only when it is new since the last look', () => {
    const plan = [{ label: 'Price at or below $95.00', status: 'met' as const, detail: 'Condition met' }];
    expect(run([pos({ plan, has_plan: true })]).items[0]!.body).toBe('A line you set for your SOL long was reached: price at or below $95.00.');
    expect(run([pos({ plan, has_plan: true, last_seen: { at: hoursAgo(1), liq_distance_pct: 18, plan_met: ['Price at or below $95.00'] } })]).quiet).toBe(true);
  });

  it('funding in dollars, or as a rate when money is hidden', () => {
    const o = run([pos({ funding_rate_pct_per_hour: 0.01 })]);
    expect(o.items[0]!.body).toBe('Your SOL long pays funding at 0.0100% an hour. That is about $2.40 a day, 1.2% of its margin.');
    const h = run([pos({ funding_rate_pct_per_hour: 0.001, funding_percentile: 95 })], { hideMoney: true });
    expect(h.items[0]!.body).toBe('Your SOL long pays funding at 0.0010% an hour, in the top 10% of the last 30 days.');
    // A short receives positive funding: nothing to say.
    expect(run([pos({ side: 'short', funding_rate_pct_per_hour: 0.05 })]).quiet).toBe(true);
  });

  it('exposure only when it is concentrated', () => {
    const o = run([pos({ id: 'a', notional_usd: 3000 }), pos({ id: 'b', market: 'BTC', notional_usd: 500 })]);
    expect(o.items[0]).toMatchObject({ kind: 'exposure', tone: 'calm', body: '86% of your open exposure is in SOL.' });
    expect(run([pos({ id: 'a' }), pos({ id: 'b', market: 'BTC', side: 'short' })]).quiet).toBe(true);
  });

  it('lists the plan conditions and rules it watches', () => {
    const plan = [{ label: 'Price at or below $95.00', status: 'not_met' as const, detail: '' }, { label: 'Thesis breaks', status: 'manual' as const, detail: '' }];
    const o = run([pos({ plan, has_plan: true })], { rules: mergeRules({ max_leverage: 10 }) });
    expect(o.watching.slice(0, 2)).toEqual([
      { id: 'plan:p1:0', title: 'Price at or below $95.00', detail: 'SOL long, checked every minute', market: 'SOL', position_id: 'p1' },
      { id: 'plan:p1:1', title: 'Thesis breaks', detail: 'SOL long, not checked automatically', market: 'SOL', position_id: 'p1' },
    ]);
    expect(o.watching.at(-1)).toEqual({ id: 'rule:max_leverage', title: 'Your maximum leverage', detail: '10×', market: null, position_id: null });
  });
});

describe('chart range', () => {
  const H = 3600;
  const t0 = Math.floor(new Date('2026-12-05T00:00:00Z').getTime() / 1000);
  const candles = Array.from({ length: 24 }, (_, i) => {
    const big = i === 22;
    return { t: new Date((t0 + i * H) * 1000).toISOString(), t_unix: t0 + i * H, o: 100, h: big ? 104 : 101, l: big ? 98 : 99, c: big ? 98.5 : 100, v: big ? 5000 : 1000 };
  });

  it('summarises one selected candle against the ones before it', () => {
    const r = chartRange(candles, H, new Date('2026-12-05T22:00:00Z'), new Date('2026-12-05T22:59:00Z'));
    expect(r).toMatchObject({ covered: true, candles: 1, open_usd: 100, close_usd: 98.5, high_usd: 104, low_usd: 98, change_pct: -1.5, high_low_range_pct: 6, volume_usd: 5000, range_vs_before: 3, volume_vs_before: 5 });
    if (!r.covered) throw new Error('covered');
    expect(r.baseline).toEqual({ candles: 20, avg_candle_range_pct: 2, avg_candle_volume_usd: 1000 });
    expect(chartRangeTemplate('SOL', '1h', r)).toBe(
      'In that 1h candle SOL went from $100.00 to $98.50 (−1.5%), with a high of $104.00 and a low of $98.00. Its high-to-low range was 3.0 times the average of the 20 candles before it. The candles show what price did, not why; news or orders elsewhere are not in this data.',
    );
  });

  it('says so when the range has no candles', () => {
    const r = chartRange(candles, H, new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T05:00:00Z'));
    expect(r.covered).toBe(false);
    expect(chartRangeTemplate('SOL', '1h', r)).toBe("I have no SOL candles for that range, so I can't say what happened in it.");
  });
});
