import { describe, expect, it } from 'vitest';
import { buildFingerprint, type FingerprintTrade } from '../src/agent/fingerprint.js';
import { buildBrief, greetingFor, type BriefSnapshot } from '../src/agent/history-service.js';
import { notableMarkets, type NotableMarket } from '../src/agent/notable.js';
import { holdRatio, planResults } from '../src/agent/patterns.js';
import { buildReflection, resultCurve, type ReflectionTrade } from '../src/agent/reflection.js';
import { alertPhrases } from '../src/agent/templates.js';
import { asksToWatch, evaluateWatch, parseWatchText, summarize, validateRule, watchMessage, type RuleContext } from '../src/agent/watches.js';
import { buildReplay, planAtClose, replayInterval } from '../src/record/replay.js';

const NOW = new Date('2026-12-06T12:00:00.000Z');
const ctx: RuleContext = { positions: [{ id: 'p1', market: 'SOL', side: 'long' }] };

describe('watch parser and validator', () => {
  const parse = (t: string, prices?: Map<string, number>) => parseWatchText(t, { ...ctx, prices });

  it('reads the common ways of asking', () => {
    expect(parse('Tell me if SOL funding gets unusually high')).toMatchObject({ metric: 'funding', market: 'SOL', op: 'above', value: 90, unit: 'percentile', window: '30d' });
    expect(parse('alert me when ETH funding turns negative')).toMatchObject({ metric: 'funding', market: 'ETH', op: 'below', value: 0, unit: '%/h' });
    expect(parse('tell me if BTC funding is above 0.08% per 8h')).toMatchObject({ metric: 'funding', op: 'above', value: 0.01, unit: '%/h' });
    expect(parse('let me know if SOL open interest falls 15% in an hour')).toMatchObject({ metric: 'open_interest_change', op: 'below', value: -15, window: '1h' });
    expect(parse('tell me when SOL drops below $90')).toMatchObject({ metric: 'price', op: 'below', value: 90 });
    expect(parse('tell me when SOL gets to 150', new Map([['SOL', 100]]))).toMatchObject({ metric: 'price', op: 'above', value: 150 });
    expect(parse('warn me if my SOL long is within 5% of liquidation')).toMatchObject({ metric: 'liq_distance', position_id: 'p1', value: 5, op: 'below' });
    expect(parse('tell me if funding on SOL costs more than $2 a day')).toMatchObject({ metric: 'holding_cost', position_id: 'p1', value: 2 });
    expect(parse('tell me when a line in my plan is hit')).toMatchObject({ metric: 'plan_condition', position_id: null, market: null });
    expect(parse('what is the weather')).toBeNull();
    expect(parse('tell me when funding spikes')).toBeNull(); // no market
  });

  it('validates every field and normalizes', () => {
    expect(validateRule({ metric: 'price', market: 'sol', op: 'above', value: '120' }, ctx)).toEqual({ ok: true, rule: { metric: 'price', market: 'SOL', position_id: null, op: 'above', value: 120, window: null, unit: 'usd' } });
    expect(validateRule({ metric: 'price', market: 'NOPE', op: 'above', value: 1 }, ctx)).toMatchObject({ ok: false });
    expect(validateRule({ metric: 'liq_distance', position_id: 'other', op: 'below', value: 5 }, ctx)).toEqual({ ok: false, reason: 'that position is not open' });
    expect(validateRule({ metric: 'funding', market: 'SOL', op: 'above', value: 100, unit: 'percentile' }, ctx)).toMatchObject({ ok: false });
    expect(validateRule({ metric: 'mood', op: 'above', value: 1 }, ctx)).toMatchObject({ ok: false, reason: 'unknown metric' });
  });

  it('says what it understood from the rule alone', () => {
    const r = (x: Record<string, unknown>) => (validateRule(x, ctx) as { rule: any }).rule;
    expect(summarize(r({ metric: 'funding', market: 'SOL', op: 'below', value: 10, unit: 'percentile' }), ctx)).toBe('SOL funding in the bottom 10% of its last 30 days');
    expect(summarize(r({ metric: 'open_interest_change', market: 'BTC', op: 'above', value: 8, window: '1h' }), ctx)).toBe('BTC open interest up 8% or more in an hour');
    expect(summarize(r({ metric: 'holding_cost', position_id: 'p1', op: 'above', value: 2 }), ctx)).toBe('Funding on your SOL long above $2.00 a day');
  });

  it('knows when the trader asks to be told', () => {
    expect(asksToWatch('Tell me if SOL funding gets unusually high')).toBe(true);
    expect(asksToWatch('can you keep an eye on ETH for a drop below 3000')).toBe(true);
    expect(asksToWatch('Let me know if ETH drops below $1300')).toBe(true);
    expect(asksToWatch('what is funding?')).toBe(false);
  });

  it('evaluates against readings and writes the fact with the trader’s words', () => {
    const rule = (validateRule({ metric: 'price', market: 'SOL', op: 'below', value: 90 }, ctx) as { rule: any }).rule;
    const point = { price: 89.5, fundingRatePctPerHour: 0.001, fundingPercentile: 50, oiChange1hPct: null, oiChange24hPct: null };
    const hit = evaluateWatch(rule, { point, positions: [] })!;
    expect(hit.holds).toBe(true);
    expect(watchMessage(hit, 'tell me when SOL drops below $90')).toBe('SOL is at $89.50, below the $90.00 you set. You asked: "tell me when SOL drops below $90"');
    expect(evaluateWatch(rule, { point: { ...point, price: 95 }, positions: [] })!.holds).toBe(false);
    expect(evaluateWatch(rule, { point: null, positions: [] })).toBeNull();
    const plan = (validateRule({ metric: 'plan_condition', op: 'above', value: 0 }, ctx) as { rule: any }).rule;
    const pos = { id: 'p1', market: 'SOL', side: 'long' as const, liq_distance_pct: 20, funding_cost_per_day_usd: 1, plan_met: ['Price at or below $90.00'] };
    expect(evaluateWatch(plan, { point: null, positions: [pos] })!.message).toBe('A line in the plan for your SOL long was reached: price at or below $90.00.');
  });
});

describe('close check-in words', () => {
  it('lists alert kinds in plain words, once each', () => {
    expect(alertPhrases(['liq_distance', 'funding_extreme', 'liq_distance', 'normal_move'])).toBe('being near liquidation, unusually high funding');
    expect(alertPhrases(['normal_move'])).toBe('');
  });
});

const trade = (i: number, o: Partial<FingerprintTrade> = {}): FingerprintTrade => {
  const closed = new Date(NOW.getTime() - (i + 1) * 86400_000);
  return {
    id: `t${i}`,
    market: i % 3 === 0 ? 'BTC' : 'SOL',
    side: 'long',
    leverage: 5,
    opened_at: new Date(closed.getTime() - 3600_000).toISOString(),
    closed_at: closed.toISOString(),
    realized_pnl_usd: i % 2 ? -10 : 20,
    had_plan: i % 4 === 0,
    held_ms: 3600_000,
    fees_usd: 0.5,
    funding_usd: 0.1,
    ...o,
  };
};

describe('fingerprint', () => {
  it('says nothing under the minimum sample', () => {
    const f = buildFingerprint({ closed: [trade(0), trade(1)], history: [], days: 90, now: NOW, hidePnl: false });
    expect(f).toEqual({ period_days: 90, trades: 2, enough: false, hidden: false, stats: [], patterns: [] });
  });

  it('gives figures and patterns with their sample; money rows leave while hidden', () => {
    // Losses held 3h, wins 1h.
    const closed = Array.from({ length: 10 }, (_, i) => trade(i, i % 2 ? { held_ms: 3 * 3600_000 } : {}));
    const f = buildFingerprint({ closed, history: [], days: 90, now: NOW, hidePnl: false });
    expect(f.enough).toBe(true);
    expect(f.stats.map((s) => s.key)).toEqual(['avg_hold', 'median_leverage', 'top_market', 'plan_share', 'avg_win', 'avg_loss', 'fees_total', 'funding_total']);
    expect(f.stats.find((s) => s.key === 'top_market')!.value).toBe('SOL, 6 of 10');
    expect(f.patterns[0]).toEqual({ id: 'hold_ratio', text: 'You held losing trades 3.0× longer than winning ones.', sample: '10 trades, 90 days' });
    const hidden = buildFingerprint({ closed, history: [], days: 90, now: NOW, hidePnl: true });
    expect(hidden.stats.some((s) => s.pnl)).toBe(false);
    expect(hidden.hidden).toBe(true);
  });

  it('compares groups only when both are big enough and differ clearly', () => {
    const withPlan = Array.from({ length: 4 }, (_, i) => ({ ...trade(i), had_plan: true, realized_pnl_usd: 5 }));
    const without = Array.from({ length: 4 }, (_, i) => ({ ...trade(i + 4), had_plan: false, realized_pnl_usd: i ? -5 : 5 }));
    expect(planResults([...withPlan, ...without])!.text).toBe('Trades with a plan ended in profit 4 of 4 times; trades without one, 1 of 4.');
    expect(holdRatio(withPlan)).toBeNull();
  });
});

describe('notable markets', () => {
  const m = (symbol: string, o: Partial<NotableMarket>): NotableMarket => ({
    symbol,
    change_24h_pct: 0.5,
    typical_daily_move_pct: 4,
    open_interest_change_24h_pct: 1,
    funding_rate_pct_per_hour: 0.001,
    funding_percentile_30d: 50,
    ...o,
  });

  it('applies the rules, one item per market, held first, at most six', () => {
    const items = notableMarkets(
      [
        m('BTC', { change_24h_pct: -12 }), // 3× typical
        m('ETH', { open_interest_change_24h_pct: 14, change_24h_pct: 0.4 }),
        m('SOL', { funding_percentile_30d: 3, funding_rate_pct_per_hour: -0.002 }),
        m('JUP', {}),
      ],
      [{ market: 'SOL', side: 'short', liq_distance_pct: 30 }],
      15,
    );
    expect(items.map((x) => [x.symbol, x.tag, x.held])).toEqual([
      ['SOL', 'Funding', true],
      ['ETH', 'Market structure', false],
      ['BTC', 'Volatility', false],
    ]);
    expect(items[0]!.body).toBe('SOL funding is −0.0020% an hour, lower than 97% of its last 30 days. Shorts pay longs.');
    expect(items[2]!.title).toBe('A 3.0× typical move');
    expect(notableMarkets([m('JUP', {})], [], null)).toEqual([]);
  });

  it('puts the trader’s own position near liquidation above anything else about that market', () => {
    const items = notableMarkets([m('SOL', { change_24h_pct: 12 })], [{ market: 'SOL', side: 'long', liq_distance_pct: 6 }], 10);
    expect(items).toEqual([{ symbol: 'SOL', tag: 'Your position', title: 'Near liquidation', body: 'Your SOL long is 6.0% from liquidation, inside your 10% alert level.', held: true }]);
  });
});

describe('weekly reflection', () => {
  const rt = (o: Partial<ReflectionTrade>): ReflectionTrade => ({
    market: 'SOL',
    side: 'long',
    closed_at: '2026-12-02T10:00:00.000Z',
    leverage: 5,
    margin_usd: 100,
    realized_pnl_usd: 10,
    fees_usd: 0.5,
    funding_usd: 0.2,
    had_plan: true,
    ...o,
  });
  const start = new Date('2026-11-30T00:00:00.000Z');
  const end = new Date('2026-12-03T00:00:00.000Z');

  it('is null when nothing closed', () => {
    expect(buildReflection({ trades: [], rules: { max_leverage: null, max_margin_usd: null, max_daily_loss_usd: null }, start, end })).toBeNull();
  });

  it('counts, sums and writes three template sentences over the facts', () => {
    const r = buildReflection({
      trades: [rt({}), rt({ market: 'ETH', side: 'short', closed_at: '2026-12-01T09:00:00.000Z', realized_pnl_usd: -25, had_plan: false, leverage: 15 })],
      rules: { max_leverage: 10, max_margin_usd: null, max_daily_loss_usd: null },
      start,
      end,
    })!;
    expect(r).toMatchObject({ trades: 2, plans: 1, net_usd: -15, costs_usd: 1.4 });
    expect(r.consistent).toBe('1 of your 2 closed trades had a plan.');
    expect(r.review).toBe('Your ETH short closed on Tuesday reached 15×, above your 10× limit.');
    expect(r.question).toBe('What led you to close the ETH short when you did?');
    expect(resultCurve([rt({})], start, end).map((p) => p.cumulative_usd)).toEqual([0, 0, 10, 10]);
  });
});

describe('replay', () => {
  it('picks the finest interval whose latest candles reach the open', () => {
    const now = NOW.getTime();
    expect(replayInterval(now - 3600_000, now, now).interval).toBe('1m');
    expect(replayInterval(now - 5 * 86400_000, now - 4 * 86400_000, now).interval).toBe('1h');
  });

  it('draws entry, plan and liquidation lines, best and worst points, and the plan at the close', () => {
    const opened = '2026-12-06T08:00:00.000Z';
    const closed = '2026-12-06T10:00:00.000Z';
    const candles = [7, 8, 9, 10, 11].map((h, i) => ({ t: `2026-12-06T${String(h).padStart(2, '0')}:00:00.000Z`, t_unix: Date.parse(`2026-12-06T${String(h).padStart(2, '0')}:00:00.000Z`) / 1000, o: 100, h: 104 + i, l: 97 - i, c: 100 }));
    const r = buildReplay({
      market: 'SOL',
      side: 'long',
      opened_at: opened,
      closed_at: closed,
      now: NOW,
      entry_price: 100,
      exit_price: 101,
      size: 2,
      liq_price: 80,
      plan: { lines: [{ price: 95, direction: 'below', hit_at: null }], horizon_ends_at: null, target: 110 },
      events: [{ at: opened, kind: 'opened', title: 'Opened', detail: null, price: 100 }],
      candles,
      interval_s: 3600,
      funding_usd: 0.3,
      hidePnl: false,
    });
    expect(r.lines).toEqual([
      { label: 'Entry', price: 100 },
      { label: 'Your line', price: 95 },
      { label: 'Your target', price: 110 },
      { label: 'Liquidation', price: 80 },
    ]);
    expect(r.facts[0]).toEqual({ label: 'Best point', value: '$107.00, +$14.00', pnl: true });
    expect(r.facts[1]).toEqual({ label: 'Worst point', value: '$94.00, −$12.00', pnl: true });
    expect(r.facts.find((f) => f.label === 'Your line at $95.00')!.value).toBe('Not reached, 5.9% away at the close');
    expect(r.markers).toEqual([{ at: opened, price: 100, kind: 'opened', title: 'Opened' }]);
    const hidden = buildReplay({ ...({} as any), market: 'SOL', side: 'long', opened_at: opened, closed_at: closed, now: NOW, entry_price: 100, exit_price: 101, size: 2, liq_price: null, plan: null, events: [], candles, interval_s: 3600, funding_usd: 0.3, hidePnl: true });
    expect(hidden.facts).toEqual([
      { label: 'Best point', value: '$107.00, +7.0% from entry' },
      { label: 'Worst point', value: '$94.00, −6.0% from entry' },
    ]);
    expect(planAtClose({ plan: null, side: 'long', exit_price: 1, closed_at: closed, now: NOW })).toEqual([]);
  });
});

describe('daily brief', () => {
  const snap = (o: Partial<BriefSnapshot>): BriefSnapshot => ({ at: '2026-12-06T02:00:00.000Z', value_usd: 1000, positions: [], ...o });
  const pos = { id: 'p1', market: 'SOL', side: 'long' as const, price: 100, liq_distance_pct: 20, funding_paid_usd: 1, plan_met: [] as string[] };

  it('greets by the trader’s local hour', () => {
    expect(greetingFor(new Date('2026-12-06T06:30:00Z'), 60)).toBe('Good morning.');
    expect(greetingFor(new Date('2026-12-06T06:30:00Z'), -480)).toBe('Good evening.');
    expect(greetingFor(new Date('2026-12-06T13:00:00Z'), 0)).toBe('Good afternoon.');
  });

  it('says only what is true, in sections', () => {
    const b = buildBrief({
      now: NOW,
      tzOffsetMin: 0,
      before: snap({ positions: [pos] }),
      after: snap({ at: NOW.toISOString(), value_usd: 1012.5, positions: [{ ...pos, price: 95, liq_distance_pct: 15, funding_paid_usd: 1.8, plan_met: ['Price at or below $96.00'] }] }),
      opened: [],
      closed: [{ market: 'BTC', side: 'short', liquidated: false }],
      fired: [{ summary: 'SOL funding above the top 10% of its last 30 days' }],
      hidePnl: false,
      hideAll: false,
    });
    expect(b.show).toBe(true);
    expect(b.account).toEqual({ value_usd: 1012.5, change_usd: 12.5 });
    expect(b.sections).toEqual([
      { key: 'positions', title: 'Your positions', body: 'One position closed: BTC short. Your SOL long is 15.0% from liquidation, from 20.0%.' },
      { key: 'market', title: 'Markets you hold', body: 'SOL is down 5.0%, at $95.00.' },
      { key: 'costs', title: 'Funding', body: 'Your open positions paid $0.80 in funding.' },
      { key: 'plan', title: 'Your plan', body: 'A line in your plan was reached: price at or below $96.00 (your SOL long).' },
      { key: 'watch', title: 'Things you asked to watch', body: 'This happened: SOL funding above the top 10% of its last 30 days.' },
    ]);
  });

  it('is quiet when nothing changed, and hides money when asked', () => {
    const b = buildBrief({ now: NOW, tzOffsetMin: 0, before: snap({ positions: [pos] }), after: snap({ positions: [pos] }), opened: [], closed: [], fired: [], hidePnl: true, hideAll: true });
    expect(b).toMatchObject({ show: false, account: null, hidden: true, sections: [{ key: 'positions', title: 'Since your last visit', body: 'Nothing significant has changed.' }] });
  });
});
