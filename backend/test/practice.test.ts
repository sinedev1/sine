import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planScore } from '../src/agent/portfolio.js';
import { welcomeText } from '../src/agent/welcome.js';
import { Harness } from '../src/sim/harness.js';

let h: Harness;

beforeAll(async () => {
  h = await new Harness('2026-12-01T12:00:00.000Z').init({
    SOL: { price: 100, dailyStdevPct: 5 },
    BTC: { price: 50_000, dailyStdevPct: 3 },
    ETH: { price: 2_000, dailyStdevPct: 4 },
  });
}, 60_000);
afterAll(async () => h?.shutdown());

const chat = async () => (await h.call('GET', '/agent/chat')).body.messages as Array<{ role: string; text: string; generator: string | null; position_id: string | null }>;

describe('demo overlay on market endpoints', () => {
  it('shows the overlaid price on /markets, /markets/{symbol}, history and candles while it is live, and the real one after', async () => {
    await h.signIn();
    await h.trade('SOL', 'long', 100, 5);
    const before = (await h.call('GET', '/markets/SOL')).body;
    const listBefore = (await h.call('GET', '/markets')).body.markets;
    const candlesBefore = (await h.call('GET', '/markets/SOL/candles?interval=1h&limit=5')).body.candles;
    const histBefore = (await h.call('GET', '/markets/SOL/history?window=1d')).body.points;

    const d = await h.call('POST', '/demo/scenario', { scenario: 'dip', market: 'SOL' });
    expect(d.status).toBe(200);
    const mult = d.body.price / d.body.base_price;
    expect(mult).toBeLessThan(1);

    const after = (await h.call('GET', '/markets/SOL')).body;
    expect(after.price.usd).toBeCloseTo(before.price.usd * mult, 6);
    expect(after.price.change_24h_pct).toBeCloseTo(d.body.change_24h_pct, 6);
    const list = (await h.call('GET', '/markets')).body.markets;
    const sol = list.find((m: any) => m.symbol === 'SOL');
    expect(sol.price_usd).toBeCloseTo(listBefore.find((m: any) => m.symbol === 'SOL').price_usd * mult, 6);
    expect(list.find((m: any) => m.symbol === 'BTC').price_usd).toBe(listBefore.find((m: any) => m.symbol === 'BTC').price_usd);

    const candles = (await h.call('GET', '/markets/SOL/candles?interval=1h&limit=5')).body.candles;
    const last = candles[candles.length - 1];
    expect(last.c).toBeCloseTo(candlesBefore[candlesBefore.length - 1].c * mult, 6);
    expect(last.l).toBeLessThanOrEqual(last.c);
    expect(last.h).toBeGreaterThanOrEqual(last.c);
    expect(candles[0]).toEqual(candlesBefore[0]); // older candles untouched
    const hist = (await h.call('GET', '/markets/SOL/history?window=1d')).body.points;
    expect(hist[hist.length - 1].price).toBeCloseTo(histBefore[histBefore.length - 1].price * mult, 6);

    // The paper position is marked at the same overlaid move.
    const pos = (await h.call('GET', '/positions')).body.positions[0];
    expect(pos.mark_price).toBeCloseTo(100 * mult, 6);

    await h.call('POST', '/demo/scenario', { scenario: 'reset', market: 'SOL' });
    expect((await h.call('GET', '/markets/SOL')).body.price.usd).toBe(before.price.usd);
  });
});

describe('demo access', () => {
  it('says allowed for a wallet that may run demos, and 403 / allowed false for one not on DEMO_WALLETS', async () => {
    await h.signIn();
    expect((await h.call('GET', '/demo/access')).body).toEqual({ allowed: true });
    const cfg = h.services.config;
    const saved = cfg.demoWallets;
    try {
      cfg.demoWallets = ['SomeOtherWa11et1111111111111111111111111111'];
      expect((await h.call('GET', '/demo/access')).body).toEqual({ allowed: false });
      const r = await h.call('POST', '/demo/scenario', { scenario: 'dip', market: 'SOL' });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('demo_not_allowed');
      cfg.demoWallets = [h.wallet];
      expect((await h.call('GET', '/demo/access')).body).toEqual({ allowed: true });
      cfg.demoEnabled = false;
      expect((await h.call('GET', '/demo/access')).body).toEqual({ allowed: false });
    } finally {
      cfg.demoWallets = saved;
      cfg.demoEnabled = true;
    }
  });
});

describe('POST /paper/reset', () => {
  it('removes open practice positions and their plans, restores the starting balance and keeps history', async () => {
    await h.signIn();
    const first = await h.trade('ETH', 'long', 200, 2);
    await h.close(first.position_id); // history that stays
    const open = await h.trade('SOL', 'short', 300, 3);
    expect((await h.call('PUT', `/positions/${open.position_id}/thesis`, { reasoning: 'SOL fades', invalidations: [{ type: 'price_level', params: { price: 130, direction: 'above' } }] })).status).toBe(200);
    // A built but unconfirmed order is dropped too.
    const built = await h.call('POST', '/orders/build', { market: 'BTC', side: 'long', collateral_usd: 50, leverage: 2 });

    const r = await h.call('POST', '/paper/reset');
    expect(r.status).toBe(200);
    expect(r.body.removed_positions).toBe(1);
    expect(r.body.resets_left_today).toBe(4);
    expect(r.body.account).toMatchObject({
      starting_balance_usd: 10_000,
      cash_balance_usd: 10_000,
      equity_usd: 10_000,
      margin_used_usd: 0,
      realized_pnl_usd: 0,
      fees_paid_usd: 0,
      funding_paid_usd: 0,
      total_pnl_usd: 0,
    });

    expect((await h.call('GET', '/positions')).body.positions).toEqual([]);
    const closed = (await h.call('GET', '/positions?status=closed')).body.positions;
    expect(closed.map((p: any) => p.id)).toEqual([first.position_id]);
    const { rows } = await h.services.db.query(`select 1 from theses where position_id = $1`, [open.position_id]);
    expect(rows).toHaveLength(0);
    expect((await h.call('POST', '/tx/confirm', { reference: built.body.reference })).status).toBe(404);
    expect((await h.call('GET', '/portfolio')).body.account.equity_usd).toBe(10_000);
    // Nothing is left for the trigger engine to watch.
    expect(await h.services.engine.evaluateUser((await h.call('GET', '/auth/me')).body.id)).toEqual([]);
  });

  it('allows five resets a day, then 429 reset_limit', async () => {
    await h.signIn();
    for (let i = 0; i < 5; i++) expect((await h.call('POST', '/paper/reset')).status).toBe(200);
    const r = await h.call('POST', '/paper/reset');
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('reset_limit');
    h.clock.advanceMinutes(24 * 60 + 1);
    expect((await h.call('POST', '/paper/reset')).status).toBe(200);
  });
});

describe('kept to plan', () => {
  it('is empty and null-safe before any close with a plan', async () => {
    await h.signIn();
    expect((await h.call('GET', '/portfolio')).body.reframed.plan_score).toEqual({ window_days: 30, closes_with_plan: 0, followed: 0, sentence: null });
  });

  it('counts closes with a plan and how many followed it, on the portfolio and in the recap', async () => {
    await h.signIn();
    // 1: a line is hit, then closed -> followed.
    const a = await h.trade('SOL', 'long', 100, 2);
    await h.call('PUT', `/positions/${a.position_id}/thesis`, { reasoning: 'Range holds', invalidations: [{ type: 'price_level', params: { price: 95, direction: 'below' } }] });
    h.feed.set('SOL', { price: 94 });
    await h.tick();
    await h.close(a.position_id);
    // 2: plan intact, closed anyway -> not followed.
    h.feed.set('SOL', { price: 100 });
    const b = await h.trade('SOL', 'long', 100, 2);
    await h.call('PUT', `/positions/${b.position_id}/thesis`, { reasoning: 'Still holds', invalidations: [{ type: 'price_level', params: { price: 50, direction: 'below' } }] });
    await h.close(b.position_id);
    // 3: no plan -> not counted.
    const c = await h.trade('ETH', 'long', 100, 2);
    await h.close(c.position_id);

    const score = (await h.call('GET', '/portfolio')).body.reframed.plan_score;
    expect(score).toEqual({ window_days: 30, closes_with_plan: 2, followed: 1, sentence: 'You followed your plan on 1 of 2 closes.' });

    const d = await h.call('POST', '/digests');
    expect(d.status).toBe(200);
    expect(d.body.body).toContain('You followed your plan on 1 of 2 closes.');
    expect(d.body.data.plan_score).toEqual(score);

    // Out of the 30-day window it no longer counts.
    const me = (await h.call('GET', '/auth/me')).body.id;
    const later = new Date(h.clock.now().getTime() + 31 * 86400_000);
    expect(await planScore(h.services.db.asUser(me), me, later)).toMatchObject({ closes_with_plan: 0, sentence: null });
  });
});

describe('first-run message', () => {
  it('after the first practice position opens, the agent says once in the chat what it now watches', async () => {
    await h.signIn();
    await h.tick();
    expect(await chat()).toEqual([]); // nothing before a position
    const p = await h.trade('BTC', 'long', 100, 3);
    await h.tick();
    let msgs = await chat();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ role: 'assistant', generator: 'template', position_id: p.position_id });
    expect(msgs[0]!.text).toBe(welcomeText('BTC', 'long', null));
    expect(msgs[0]!.text).toMatch(/liquidation price.*Write a plan/);
    await h.tick();
    await h.trade('ETH', 'short', 100, 2);
    await h.tick();
    msgs = await chat();
    expect(msgs).toHaveLength(1); // once per user
    // Clearing the chat does not bring it back.
    await h.call('DELETE', '/agent/chat');
    await h.tick();
    expect(await chat()).toEqual([]);
  });

  it('names the plan when the first position has one', async () => {
    await h.signIn();
    const p = await h.trade('SOL', 'short', 100, 2);
    await h.call('PUT', `/positions/${p.position_id}/thesis`, { reasoning: 'Fade the bounce', horizon: { days: 3 }, invalidations: [{ type: 'price_level', params: { price: 140, direction: 'above' } }] });
    await h.tick();
    const msgs = await chat();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.text).toBe('I\'m now watching your SOL short: how close it gets to its liquidation price, and the lines in your plan.');
  });

  it('says nothing when the agent is switched off', async () => {
    await h.signIn();
    await h.call('PUT', '/settings', { agent_enabled: false });
    await h.trade('ETH', 'long', 100, 2);
    await h.tick();
    expect(await chat()).toEqual([]);
  });
});
