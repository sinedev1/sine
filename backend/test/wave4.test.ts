import { describe, expect, it } from 'vitest';
import { calcFromText, periodHours } from '../src/agent/calc-intent.js';
import { compareLeverage, fmtPeriod, fundingCostTable, partialClose, stressTest, type StressPosition } from '../src/agent/calc.js';
import { asksToChallenge, challengePlan, challengeText, draftFromWords, NOTHING_STANDS_OUT, planWords, type ChallengeInput } from '../src/agent/challenge.js';
import { buildOverview, watchItem } from '../src/agent/insights.js';
import { cleanNote, looksSecret, rememberRequest } from '../src/agent/memory.js';
import { notableMarkets, type NotableMarket } from '../src/agent/notable.js';
import { defaultRules, defaultTriggerSettings } from '../src/agent/settings.js';
import { fmtPrice } from '../src/agent/templates.js';
import { RuleBasedThesisDrafter } from '../src/agent/thesis.js';

const rules = (r: Partial<ReturnType<typeof defaultRules>> = {}) => ({ ...defaultRules(), ...r });

describe('compare leverage', () => {
  const quotes = [
    { leverage: 10, notional_usd: 1000, fill_price: 100, liq_price: 92.68, fee_usd: 0.5 },
    { leverage: 2, notional_usd: 200, fill_price: 100, liq_price: 51.28, fee_usd: 0.1 },
  ];
  it('lays out each leverage as a column, computed in code', () => {
    const { table, summary } = compareLeverage({ market: 'SOL', side: 'long', margin_usd: 100, mark: 100, quotes, funding_rate_pct_per_hour: 0.001, rules: rules({ max_leverage: 5 }), hidePnl: false });
    expect(table.title).toBe('SOL long with $100 margin');
    expect(table.columns).toEqual(['2×', '10×']);
    expect(table.rows).toEqual([
      { label: 'Position size', cells: ['$200', '$1,000'] },
      { label: 'Liquidation price', cells: ['$51.28', '$92.68'] },
      { label: 'Move to liquidation', cells: ['48.7%', '7.3%'] },
      { label: '1% against you', cells: ['−$2', '−$10'], pnl: true },
      { label: '5% against you', cells: ['−$10', '−$50'], pnl: true },
      { label: 'Funding a day', cells: ['Pays $0.05', 'Pays $0.24'] },
      { label: 'Fee to open', cells: ['$0.10', '$0.50'] },
    ]);
    expect(table.note).toBe('At SOL $100.00 now, before fees and funding unless shown. Funding uses the current rate, which changes every hour. You set a maximum of 5× for yourself; 10× is above it.');
    expect(summary).toBe('At 2× the price can move 48.7% against you before liquidation; at 10×, 7.3%.');
  });

  it('says liquidated past the liquidation move, and leaves out results while P&L is hidden', () => {
    const q = [{ leverage: 20, notional_usd: 2000, fill_price: 100, liq_price: 96.3, fee_usd: 1 }];
    const shown = compareLeverage({ market: 'SOL', side: 'long', margin_usd: 100, mark: 100, quotes: q, funding_rate_pct_per_hour: null, rules: rules(), hidePnl: false }).table;
    expect(shown.rows.find((r) => r.label === '5% against you')!.cells).toEqual(['Liquidated']);
    expect(shown.rows.some((r) => r.label === 'Funding a day')).toBe(false);
    const hidden = compareLeverage({ market: 'SOL', side: 'long', margin_usd: 100, mark: 100, quotes: q, funding_rate_pct_per_hour: null, rules: rules(), hidePnl: true }).table;
    expect(hidden.rows.some((r) => r.pnl)).toBe(false);
  });
});

describe('partial close', () => {
  const pos = { market: 'SOL', side: 'long' as const, size: 10, entry: 100, mark: 110, collateral_usd: 100, liq_price: 92.41, funding_paid_usd: 1 };
  it('shows what remains and the realized result of the part closed (practice)', () => {
    const { table, summary } = partialClose({ position: pos, close_pct: 50, fee_rate: 0.0005, mmr: 0.025, account: 'practice', hidePnl: false });
    expect(table.title).toBe('Close 50% of your SOL long');
    expect(table.columns).toEqual(['Now', 'After']);
    expect(table.rows).toEqual([
      { label: 'Size', cells: ['10 SOL', '5 SOL'] },
      { label: 'Margin', cells: ['$100', '$50'] },
      { label: 'Position value', cells: ['$1,100', '$550'] },
      { label: 'Liquidation price', cells: ['$92.41', '$92.41'] },
      { label: 'Move to liquidation', cells: ['16.0%', '16.0%'] },
      { label: 'Open result', cells: ['+$100', '+$50'], pnl: true },
      // 5 × (110 − 100) − fee 5 × 110 × 0.0005 − funding 0.5
      { label: 'Realized on the part closed', cells: ['', '+$49.23'], pnl: true },
    ]);
    expect(table.note).toBe('At the current price, $110.00; the fill can differ slightly. The realized figure is after a closing fee of about $0.28 and $0.50 of funding the closed part has paid.');
    expect(summary).toBe('Closing 50% leaves 5 SOL on $50 of margin; the liquidation price would be $92.41. The part closed would realize a gain of about $49.23 after the closing fee.');
  });

  it('leaves the new liquidation price to Phoenix on a live position, and hides results', () => {
    const { table } = partialClose({ position: pos, close_pct: 50, fee_rate: null, mmr: null, account: 'live', hidePnl: true });
    expect(table.rows.find((r) => r.label === 'Liquidation price')!.cells).toEqual(['$92.41', 'Set by Phoenix']);
    expect(table.rows.some((r) => r.pnl)).toBe(false);
    expect(table.note).toMatch(/Before Phoenix's closing fee/);
  });

  it('closing all of it says closed', () => {
    const { table } = partialClose({ position: pos, close_pct: 100, fee_rate: 0.0005, mmr: 0.025, account: 'practice', hidePnl: false });
    expect(table.columns).toEqual(['Now', 'After closing']);
    expect(table.rows[0]).toEqual({ label: 'Size', cells: ['10 SOL', 'Closed'] });
  });
});

describe('funding cost', () => {
  it('at the current rate and at the 30-day median, held fixed over the period', () => {
    const { table, summary } = fundingCostTable({ market: 'SOL', side: 'long', notional_usd: 1000, margin_usd: 100, hours: 72, rate_now: 0.001, median: { rate: 0.0005, samples: 300, coverage_days: 29.5 }, subject: 'your SOL long' });
    expect(table.title).toBe('Funding on your SOL long over 3 days');
    expect(table.columns).toEqual(['Now', '30-day median']);
    expect(table.rows).toEqual([
      { label: 'Rate', cells: ['0.0010% an hour', '0.0005% an hour'] },
      { label: 'Over 3 days', cells: ['Pays $0.72', 'Pays $0.36'] },
      { label: 'Share of margin', cells: ['0.7% of margin', '0.4% of margin'] },
    ]);
    expect(table.note).toMatch(/^Funding is a rate that changes every hour/);
    expect(summary).toBe('At the current rate your SOL long pays about $0.72 in funding over 3 days; at the 30-day median it would pay about $0.36. The rate changes every hour.');
  });

  it('a short receives positive funding; without history the median says so', () => {
    const { table } = fundingCostTable({ market: 'SOL', side: 'short', notional_usd: 1000, margin_usd: null, hours: 24, rate_now: 0.001, median: null, subject: 'a $1,000 SOL short' });
    expect(table.rows).toEqual([
      { label: 'Rate', cells: ['0.0010% an hour', 'Not enough history'] },
      { label: 'Over 1 day', cells: ['Receives $0.24', 'Not enough history'] },
    ]);
  });

  it('formats periods', () => {
    expect([fmtPeriod(1), fmtPeriod(12), fmtPeriod(24), fmtPeriod(36), fmtPeriod(168)]).toEqual(['1 hour', '12 hours', '1 day', '36 hours', '7 days']);
  });
});

describe('stress test', () => {
  const sol: StressPosition = { label: 'SOL long', market: 'SOL', side: 'long', size: 10, entry: 100, mark: 110, collateral_usd: 100, liq_price: 92.5, funding_paid_usd: 0 };
  const btc: StressPosition = { label: 'BTC short', market: 'BTC', side: 'short', size: 0.02, entry: 50000, mark: 50000, collateral_usd: 200, liq_price: 54000, funding_paid_usd: 0 };

  it('one position: price, result and distance to liquidation after each move', () => {
    const { table, summary } = stressTest({ positions: [sol], moves: [5, -20, -5], hidePnl: false, liqWarnPct: 15, scope: 'position' });
    expect(table.title).toBe('Your SOL long if SOL moves');
    expect(table.columns).toEqual(['Price', 'Open result', 'To liquidation']);
    expect(table.rows).toEqual([
      { label: 'Now', cells: ['$110.00', '+$100', '15.9%'] },
      { label: '−20%', cells: ['$88.00', '−$100', 'Liquidated'], tone: 'warn' },
      { label: '−5%', cells: ['$104.50', '+$45', '11.5%'], tone: 'notice' },
      { label: '+5%', cells: ['$115.50', '+$155', '19.9%'] },
    ]);
    expect(summary).toBe('A move of −20% in SOL would liquidate your SOL long.');
    const hidden = stressTest({ positions: [sol], moves: [-5], hidePnl: true, liqWarnPct: null, scope: 'position' }).table;
    expect(hidden.columns).toEqual(['Price', 'To liquidation']);
    expect(hidden.rows[1]).toEqual({ label: '−5%', cells: ['$104.50', '11.5%'] });
  });

  it('account-wide: every market moves at once, total result and the nearest liquidation', () => {
    const { table, summary } = stressTest({ positions: [sol, btc], moves: [-10, 10], hidePnl: false, liqWarnPct: 10, scope: 'account' });
    expect(table.title).toBe('Your 2 open positions if prices move');
    expect(table.columns).toEqual(['Open result, all', 'Nearest liquidation']);
    expect(table.rows).toEqual([
      { label: 'Now', cells: ['+$100', 'BTC short, 8.0%'], tone: 'notice' },
      { label: '−10%', cells: ['+$90', 'SOL long, 6.6%'], tone: 'notice' },
      { label: '+10%', cells: ['+$10', 'BTC short liquidated'], tone: 'warn' },
    ]);
    expect(summary).toBe('At −10% none would be liquidated; at +10% 1 of 2 would be liquidated.');
    expect(stressTest({ positions: [], moves: [-10], hidePnl: false, liqWarnPct: null, scope: 'account' }).table.rows).toEqual([]);
  });
});

describe('calculator questions in chat', () => {
  const positions = [{ position_id: 'p1', market: 'SOL', side: 'long', leverage: 10, collateral_usd: 100 }];
  const ctx = { focus: null, positions, market: null };
  it('recognises the calculator questions and fills them from the position', () => {
    expect(calcFromText('What if I close half?', ctx)).toEqual({ kind: 'partial_close', position_id: 'p1', close_pct: 50 });
    expect(calcFromText('close 25% of my SOL', ctx)).toEqual({ kind: 'partial_close', position_id: 'p1', close_pct: 25 });
    expect(calcFromText('Compare leverage', ctx)).toEqual({ kind: 'compare_leverage', market: 'SOL', side: 'long', margin_usd: 100, leverages: [2, 5, 10, 20] });
    expect(calcFromText('2x vs 5x on ETH short with $50', ctx)).toEqual({ kind: 'compare_leverage', market: 'ETH', side: 'short', margin_usd: 50, leverages: [2, 5] });
    expect(calcFromText('What will funding cost me over 3 days?', ctx)).toEqual({ kind: 'funding_cost', position_id: 'p1', hours: 72 });
    expect(calcFromText('Stress test', ctx)).toEqual({ kind: 'stress', position_id: 'p1', moves_pct: [-10, -5, -2, 2, 5, 10] });
    expect(calcFromText('what if everything drops 15%', ctx)).toEqual({ kind: 'stress', moves_pct: [-15] });
  });

  it('leaves other questions alone', () => {
    expect(calcFromText('How much am I paying in funding?', ctx)).toBeNull();
    expect(calcFromText('What is leverage?', ctx)).toBeNull();
    expect(calcFromText('What if I close half?', { focus: null, positions: [], market: null })).toBeNull();
    expect(periodHours('over a week')).toBe(168);
    expect(periodHours('for 12h')).toBe(12);
  });
});

describe('challenge my plan', () => {
  const base: ChallengeInput = {
    market: 'SOL',
    side: 'long',
    leverage: 10,
    margin_usd: 100,
    notional_usd: 1000,
    entry: 100,
    mark: 100,
    liq_price: 92.5,
    plan: { wrong_if: [{ type: 'price_level', params: { price: 95, direction: 'below' } }], hold_hours: 24, hours_left: 24, target: 120 },
    rules: rules(),
    funding_rate_pct_per_hour: 0.001,
    hideMoney: false,
  };

  it('a complete plan within the rules: nothing stands out', () => {
    expect(challengePlan(base)).toEqual([]);
    expect(challengeText([])).toBe(NOTHING_STANDS_OUT);
  });

  it('asks about a missing line and time limit, a line past liquidation, rules and funding', () => {
    expect(challengePlan({ ...base, plan: { wrong_if: [], hold_hours: null, hours_left: null, target: null } }).map((q) => q.id)).toEqual(['no_line', 'no_time']);
    const q = challengePlan({
      ...base,
      plan: { wrong_if: [{ type: 'price_level', params: { price: 90, direction: 'below' } }], hold_hours: 72, hours_left: 72, target: 95 },
      rules: rules({ max_leverage: 5, max_margin_usd: 50 }),
    });
    expect(q).toEqual([
      { id: 'line_beyond_liquidation', text: 'Your line at $90.00 is past the liquidation price of $92.50, so the position would be liquidated before price got there. Is that the line you meant?' },
      { id: 'target_wrong_side', text: 'Your target of $95.00 is below your entry of $100.00 for a long. Is that the target you meant?' },
      { id: 'above_leverage_rule', text: 'This position is at 10×, above the maximum of 5× you set for yourself. Was that a choice you made on purpose?' },
      { id: 'above_margin_rule', text: 'This position uses $100 of margin, above the $50 per trade you set for yourself. Did you mean to go over it?' },
      {
        id: 'funding_over_horizon',
        text: 'At the current rate, funding over the 3 days left in your plan comes to about $0.72 (0.7% of the margin). The rate changes every hour; does the plan allow for that cost?',
      },
    ]);
    expect(challengeText(q)).toMatch(/^A few things your plan does not say yet\. Your line at \$90\.00/);
    // A line already reached.
    expect(challengePlan({ ...base, mark: 94 }).map((x) => x.id)).toEqual(['line_reached']);
  });

  it('without a plan, one question instead of the plan checks; never a word of advice', () => {
    const q = challengePlan({ ...base, plan: null });
    expect(q).toEqual([{ id: 'no_plan', text: 'There is no plan for this SOL long. What would tell you the idea is wrong, and how long will you give it?' }]);
    expect(challengeText(q)).toBe(q[0]!.text);
    for (const x of challengePlan({ ...base, plan: { wrong_if: [{ type: 'price_level', params: { price: 90, direction: 'below' } }], hold_hours: null, hours_left: null, target: 95 }, rules: rules({ max_leverage: 5 }) })) {
      expect(x.text).not.toMatch(/\b(should|consider|recommend|suggest)\b/i);
      expect(x.text.trim().endsWith('?')).toBe(true);
    }
  });

  it('recognises the request and drafts a plan from the trader’s own words only', async () => {
    expect(asksToChallenge('Challenge my plan')).toBe(true);
    expect(asksToChallenge('what am I missing?')).toBe(true);
    expect(asksToChallenge('stress test my plan')).toBe(true);
    expect(asksToChallenge('What is a plan?')).toBe(false);
    const words = planWords('Challenge my plan: wrong if it loses 90, holding for 3 days');
    expect(words).toBe('wrong if it loses 90, holding for 3 days');
    const d = await new RuleBasedThesisDrafter().draft({ text: words, market: 'SOL', side: 'long', entryPrice: 100, markPrice: 100, liqPrice: 92.5, dailyStdevPct: 5 });
    expect(draftFromWords(d)).toEqual({ text: words, wrong_if: [{ type: 'price_level', params: { price: 90, direction: 'below' } }], hold_hours: 72 });
    const none = await new RuleBasedThesisDrafter().draft({ text: 'I like it', market: 'SOL', side: 'long', entryPrice: 100, markPrice: 100, liqPrice: 92.5, dailyStdevPct: 5 });
    expect(draftFromWords(none)).toBeNull(); // the suggested level is not the trader's words
  });
});

describe('memory helpers', () => {
  it('reads "remember that ..." and refuses secrets', () => {
    expect(rememberRequest('Remember that I only trade majors.')).toBe('I only trade majors');
    expect(rememberRequest('please remember I never hold over the weekend')).toBe('I never hold over the weekend');
    expect(rememberRequest('Do you remember my SOL trade?')).toBeNull();
    expect(cleanNote('  i only   trade majors ')).toBe('I only trade majors');
    expect(looksSecret('my seed phrase is ...')).toBe(true);
    expect(looksSecret('I only trade majors')).toBe(false);
  });
});

describe('small fixes', () => {
  it('prices from $1 to $10 drop trailing zeros past the cents', () => {
    expect(fmtPrice(1)).toBe('1.00');
    expect(fmtPrice(1.2345)).toBe('1.2345');
    expect(fmtPrice(1.5)).toBe('1.50');
    expect(fmtPrice(0.5)).toBe('0.50');
    expect(fmtPrice(0.00001234)).toBe('0.00001234');
    expect(fmtPrice(94.1)).toBe('94.10');
  });

  it('notable markets: at most 4, at most 2 volatility items about markets not held', () => {
    const m = (symbol: string, x: Partial<NotableMarket>): NotableMarket => ({ symbol, change_24h_pct: null, typical_daily_move_pct: null, open_interest_change_24h_pct: null, funding_rate_pct_per_hour: null, funding_percentile_30d: null, ...x });
    const vol = (s: string, k: number) => m(s, { change_24h_pct: 3 * k, typical_daily_move_pct: 1 });
    const items = notableMarkets([vol('A', 5), vol('B', 4), vol('C', 3), vol('D', 6), m('E', { funding_rate_pct_per_hour: 0.01, funding_percentile_30d: 99 }), m('F', { funding_rate_pct_per_hour: 0.01, funding_percentile_30d: 98 })], [{ market: 'D', side: 'long', liq_distance_pct: 50 }], null);
    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({ symbol: 'D', tag: 'Volatility', held: true });
    expect(items.filter((x) => x.tag === 'Volatility' && !x.held).map((x) => x.symbol)).toEqual(['A', 'B']);
  });

  it('a fired watch is an overview item with kind watch', () => {
    const item = watchItem({ id: 'w1', summary: 'SOL price above $120.00', market: 'SOL', body: 'SOL is at $121.00, above the $120.00 you set.' });
    expect(item).toEqual({ id: 'watch:w1', kind: 'watch', tone: 'notice', title: 'Something you asked to watch', body: 'SOL is at $121.00, above the $120.00 you set.', action: { type: 'open_market', symbol: 'SOL', label: 'Open SOL' } });
    const o = buildOverview({ agentEnabled: true, checkinsEnabled: true, triggers: defaultTriggerSettings(), rules: rules(), positions: [], pattern: null, hideMoney: false, fired: [{ id: 'w1', summary: 's', market: null, body: 'b' }] });
    expect(o.quiet).toBe(false);
    expect(o.items.map((x) => x.kind)).toEqual(['watch']);
  });
});
