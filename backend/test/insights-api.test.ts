import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness } from '../src/sim/harness.js';

let h: Harness;

beforeAll(async () => {
  h = await new Harness('2026-12-01T12:00:00.000Z').init({
    SOL: { price: 100, dailyStdevPct: 5, fundingRatePctPerHour: 0.001 },
    BTC: { price: 50_000, dailyStdevPct: 3 },
  });
  await h.signIn();
}, 60_000);
afterAll(async () => h?.shutdown());

describe('GET /agent/overview', () => {
  it('is quiet with no positions and lists what it watches', async () => {
    const r = await h.call('GET', '/agent/overview');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ quiet: true, headline: 'Nothing significant has changed.', items: [] });
    expect(r.body.as_of).toBe('2026-12-01T12:00:00.000Z');
    expect(r.body.watching.length).toBeGreaterThan(0);
  });

  it('shows a position inside the liquidation level, and the agent switch turns it off', async () => {
    const c = await h.trade('SOL', 'long', 100, 15);
    const r = await h.call('GET', '/agent/overview');
    expect(r.body.quiet).toBe(false);
    expect(r.body.items[0]).toMatchObject({ kind: 'position_risk', tone: 'warn', action: { type: 'open_market', symbol: 'SOL' } });
    expect(r.body.items[0].body).toMatch(/^Your SOL long is 4\.\d% from liquidation, inside your 7% alert level\.$/);
    await h.call('PUT', '/settings', { agent_enabled: false });
    expect((await h.call('GET', '/agent/overview')).body).toMatchObject({ quiet: true, items: [], watching: [] });
    await h.call('PUT', '/settings', { agent_enabled: true });
    await h.close(c.position_id);
  });
});

describe('since you last looked and plan status', () => {
  let id = '';

  it('first look has no baseline; seen stores one; small moves say nothing', async () => {
    id = (await h.trade('SOL', 'long', 200, 5)).position_id;
    const first = await h.call('GET', `/positions/${id}/changes`);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ since: null, changed: false, rows: [], plan: [] });
    const seen = await h.call('POST', `/positions/${id}/seen`);
    expect(seen.status).toBe(204);
    h.clock.advanceMinutes(60);
    h.feed.set('SOL', { price: 100.2 });
    const quiet = await h.call('GET', `/positions/${id}/changes`);
    expect(quiet.body).toMatchObject({ since: '2026-12-01T12:00:00.000Z', changed: false, rows: [], summary: 'Nothing significant has changed.' });
  });

  it('reports a material move and the plan rows', async () => {
    await h.call('PUT', `/positions/${id}/thesis`, {
      reasoning: 'Range breakout',
      target: 120,
      invalidations: [
        { type: 'price_level', params: { price: 96, direction: 'below' } },
        { type: 'custom_text', params: { text: 'volume dries up' } },
      ],
    });
    h.clock.advanceMinutes(120);
    h.feed.set('SOL', { price: 97 });
    const r = await h.call('GET', `/positions/${id}/changes`);
    expect(r.body.changed).toBe(true);
    expect(r.body.rows.map((x: any) => x.key)).toEqual(['mark', 'pnl', 'liq_distance']);
    expect(r.body.rows[0]).toMatchObject({ label: 'Price', before: '$100.00', after: '$97.00', direction: 'worse' });
    expect(r.body.summary).toMatch(/^Since you last looked 3 hours ago, SOL is down 3\.0%\. Liquidation is now/);
    expect(r.body.plan).toEqual([
      { label: 'Price at or below $96.00', status: 'not_met', detail: 'Price is 1.0% away' },
      { label: 'Volume dries up', status: 'manual', detail: 'Not checked automatically' },
      { label: 'Target $120.00', status: 'not_met', detail: 'Price is 23.7% from your target' },
    ]);
    // Reading does not move the baseline.
    expect((await h.call('GET', `/positions/${id}/changes`)).body.since).toBe('2026-12-01T12:00:00.000Z');
  });

  it('hides the P&L row while P&L is hidden, unless revealed', async () => {
    await h.call('PUT', '/settings', { hide_pnl: 'positions' });
    expect((await h.call('GET', `/positions/${id}/changes`)).body.rows.map((x: any) => x.key)).toEqual(['mark', 'liq_distance']);
    expect((await h.call('GET', `/positions/${id}/changes?reveal=true`)).body.rows.map((x: any) => x.key)).toContain('pnl');
    await h.call('PUT', '/settings', { hide_pnl: 'show' });
  });

  it('the overview mentions a newly met line once, not after it was seen', async () => {
    h.feed.set('SOL', { price: 95.5 });
    const o = await h.call('GET', '/agent/overview');
    expect(o.body.items.map((x: any) => x.kind)).toContain('plan');
    expect(o.body.items.find((x: any) => x.kind === 'plan').body).toBe('A line you set for your SOL long was reached: price at or below $96.00.');
    await h.call('POST', `/positions/${id}/seen`);
    expect((await h.call('GET', '/agent/overview')).body.items.map((x: any) => x.kind)).not.toContain('plan');
  });

  it('404s for a position that is not yours or not open', async () => {
    expect((await h.call('GET', '/positions/00000000-0000-4000-8000-000000000000/changes')).status).toBe(404);
    expect((await h.call('POST', '/positions/not-an-id/seen')).status).toBe(404);
    await h.close(id);
    expect((await h.call('GET', `/positions/${id}/changes`)).status).toBe(404);
    h.feed.set('SOL', { price: 100 });
  });
});

describe('POST /orders/preview and rules', () => {
  it('settings carry rules, null by default, and accept a partial update', async () => {
    expect((await h.call('GET', '/settings')).body.rules).toEqual({ max_leverage: null, max_margin_usd: null, max_daily_loss_usd: null });
    const u = await h.call('PUT', '/settings', { rules: { max_leverage: 10 } });
    expect(u.body.rules).toEqual({ max_leverage: 10, max_margin_usd: null, max_daily_loss_usd: null });
    expect((await h.call('PUT', '/settings', { rules: { max_leverage: -1 } })).status).toBe(400);
  });

  it('previews scenarios, liquidation and the account effect, with a reminder of the trader’s own rule', async () => {
    const r = await h.call('POST', '/orders/preview', { market: 'SOL', side: 'long', margin_usd: 100, leverage: 20 });
    expect(r.status).toBe(200);
    expect(r.body.notional_usd).toBe(2000);
    expect(r.body.liq_move_pct).toBeCloseTo(2.6, 0);
    expect(r.body.scenarios.find((s: any) => s.move_pct === -5)).toEqual({ move_pct: -5, pnl_usd: -100, roe_pct: -100, beyond_liquidation: true });
    expect(r.body.scenarios.find((s: any) => s.move_pct === 1)).toEqual({ move_pct: 1, pnl_usd: 20, roe_pct: 20, beyond_liquidation: false });
    expect(r.body.sentence).toBe('At 20× a 1% move against you is about 20% of your margin, before fees and funding.');
    expect(r.body.reminders).toEqual([{ id: 'max_leverage', text: 'You set a maximum of 10× for yourself. This order is 20×.' }]);
    expect(r.body.account.line).toBeNull();
    expect(r.body.account.free_collateral_after_usd).toBeGreaterThan(0);
  });

  it('includes other open positions in the account line', async () => {
    const c = await h.trade('BTC', 'long', 300, 2);
    const r = await h.call('POST', '/orders/preview', { market: 'SOL', side: 'long', margin_usd: 100, leverage: 2 });
    expect(r.body.account.exposure_before_usd).toBeCloseTo(600, 0);
    expect(r.body.account.line).toBe('Your long exposure would go from $600 to $800; 75% would be in BTC.');
    expect(r.body.reminders).toEqual([]);
    await h.close(c.position_id);
  });

  it('rejects an order the adapter would reject', async () => {
    expect((await h.call('POST', '/orders/preview', { market: 'SOL', side: 'long', margin_usd: 100, leverage: 80 })).body.error.code).toBe('leverage_out_of_range');
  });
});

describe('chat with a chart selection (model off)', () => {
  it('loads the selected candles and answers from them', async () => {
    const k = await h.call('GET', '/markets/SOL/candles?interval=1h&limit=30');
    const last = k.body.candles.at(-2);
    const r = await h.call('POST', '/agent/chat', {
      message: 'What happened during this candle?',
      market: 'SOL',
      chart: { interval: '1h', from: last.t, to: new Date(new Date(last.t).getTime() + 3599_000).toISOString() },
    });
    expect(r.status).toBe(200);
    expect(r.body.reply.generator).toBe('template');
    expect(r.body.reply.text).toMatch(/^In that 1h candle SOL went from \$/);
    expect(r.body.reply.text).toContain('not why');
    expect((await h.call('POST', '/agent/chat', { message: 'x', market: 'SOL', chart: { interval: '1h', from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' } })).status).toBe(400);
  });
});

describe('chat tools quote the same figures as the cards', () => {
  it('get_overview and get_position_changes return what the routes return', async () => {
    const { ToolSession } = await import('../src/agent/tools.js');
    const me = (await h.call('GET', '/auth/me')).body;
    const s = h.services;
    const session = new ToolSession({ db: s.db, feed: s.feed, market: s.market, paper: s.paper, now: s.now }, me.id);
    const c = await h.trade('SOL', 'long', 100, 15);
    const o = (await session.run('get_overview', {})) as any;
    const route = (await h.call('GET', '/agent/overview')).body;
    expect(o.items).toEqual(route.items);
    expect(o.watching[0]).toEqual({ title: route.watching[0].title, detail: route.watching[0].detail });
    await h.call('POST', `/positions/${c.position_id}/seen`);
    h.feed.set('SOL', { price: 98 });
    const ch = (await session.run('get_position_changes', { position_id: c.position_id })) as any;
    expect(ch).toEqual((await h.call('GET', `/positions/${c.position_id}/changes`)).body);
    expect(ch.changed).toBe(true);
    const cr = (await session.run('get_chart_range', { market: 'SOL', interval: '1h', from: '2020-01-01T00:00:00Z', to: '2020-01-01T03:00:00Z' })) as any;
    expect(cr).toMatchObject({ market: 'SOL', covered: false });
    h.feed.set('SOL', { price: 100 });
    await h.close(c.position_id);
  });
});
