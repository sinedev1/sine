import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkAdvice } from '../src/agent/guard.js';
import { Harness } from '../src/sim/harness.js';

const START = '2026-12-01T12:00:00.000Z';
const markets = { SOL: { price: 100, dailyStdevPct: 4 }, BTC: { price: 50_000, dailyStdevPct: 3 }, ETH: { price: 2_000, dailyStdevPct: 4 } };

describe('reframed portfolio and hide_pnl', () => {
  let h: Harness;
  let sol: string;
  let eth: string;
  beforeAll(async () => {
    h = await new Harness(START).init(markets);
    await h.signIn();
    sol = (await h.trade('SOL', 'long', 100, 3)).position_id;
    await h.call('PUT', `/positions/${sol}/thesis`, { reasoning: 'Two-week range trade.', horizon: { days: 14 }, invalidations: [{ type: 'price_level', params: { price: 85, direction: 'below' } }] });
    eth = (await h.trade('ETH', 'long', 200, 2)).position_id;
    await h.call('PUT', `/positions/${eth}/thesis`, { reasoning: 'Long-term ETH hold through next year.', horizon: { days: 180 } });
    await h.services.engine.drain();
    h.clock.advanceMinutes(48 * 60);
    h.feed.set('SOL', { price: 96 });
    h.feed.set('ETH', { price: 2100 });
  }, 60_000);
  afterAll(async () => h?.shutdown());

  it('reframes P&L over the horizon, moves against typical volatility and liquidation distance', async () => {
    const r = await h.call('GET', '/portfolio');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ hide_pnl: 'show', revealed: false });
    const s = r.body.reframed.positions.find((p: any) => p.position_id === sol);
    expect(s.group).toBe('active');
    expect(s.horizon).toMatchObject({ total_days: 14, reached: false });
    expect(s.horizon.elapsed_days).toBeCloseTo(2, 0);
    expect(s.pnl_over_horizon.pct_of_collateral).toBeLessThan(0);
    expect(s.pnl_over_horizon.sentence).toMatch(/2 of 14 days into your plan/);
    expect(s.move.since_entry_pct).toBeCloseTo(-4.02, 1);
    expect(s.move.within_typical_range).toBe(true); // 4% over 2 days vs 4% * sqrt(2)
    expect(s.liquidation.level).toBe('ok');
    expect(s.liquidation.sentence).toMatch(/typical daily moves/);
    expect(r.body.reframed.portfolio.sentence).toMatch(/whole portfolio/);
    // Long horizon: grouped, P&L hidden at position level even with hide_pnl = show.
    const e = r.body.reframed.positions.find((p: any) => p.position_id === eth);
    expect(e).toMatchObject({ group: 'long_term', hidden: true });
    expect(e.pnl_over_horizon.usd).toBeNull();
    expect(r.body.reframed.long_term.count).toBe(1);
    expect(r.body.reframed.long_term.open_pnl_usd).toBeGreaterThan(0);
    const ethDto = r.body.positions.find((p: any) => p.id === eth);
    expect(ethDto).toMatchObject({ hidden: true, unrealized_pnl_usd: null });
    expect(ethDto.liquidation_price).toBeGreaterThan(0);
    expect(r.body.hidden).toBe(true);
    for (const p of r.body.reframed.positions) {
      if (p.pnl_over_horizon.sentence) expect(checkAdvice(p.pnl_over_horizon.sentence).ok).toBe(true);
      if (p.move.sentence) expect(checkAdvice(p.move.sentence).ok).toBe(true);
    }
  });

  it('hide_pnl = positions nulls per-position P&L and keeps the account', async () => {
    await h.call('PUT', '/settings', { hide_pnl: 'positions' });
    const r = await h.call('GET', '/portfolio');
    expect(r.body.hidden).toBe(true);
    for (const p of r.body.positions) {
      expect(p).toMatchObject({ hidden: true, unrealized_pnl_usd: null, unrealized_pnl_pct: null });
      expect(p.collateral_usd).toBeGreaterThan(0);
      expect(p.liquidation_distance_pct).toBeGreaterThan(0);
      expect(p.margin_health).toBeGreaterThan(0);
    }
    expect(r.body.account.equity_usd).toBeGreaterThan(0);
    const list = await h.call('GET', '/positions');
    expect(list.body.positions.every((p: any) => p.unrealized_pnl_usd === null)).toBe(true);
  });

  it('hide_pnl = all nulls balances too; risk is never hidden; one call reveals', async () => {
    await h.call('PUT', '/settings', { hide_pnl: 'all' });
    const r = await h.call('GET', '/portfolio');
    expect(r.body.account).toMatchObject({ equity_usd: null, cash_balance_usd: null, total_pnl_usd: null, total_pnl_pct: null });
    expect(r.body.account.margin_health).toBeGreaterThan(0);
    // isolated practice margin: the account shows the position closest to liquidation
    expect(r.body.account.margin_health).toBeCloseTo(Math.min(...r.body.positions.map((p: any) => p.margin_health)), 5);
    expect(r.body.positions[0]).toMatchObject({ collateral_usd: null, notional_usd: null, hidden: true });
    expect(r.body.positions[0].liquidation_price).toBeGreaterThan(0);
    expect(r.body.reframed.portfolio).toMatchObject({ hidden: true, equity_usd: null });
    expect(r.body.reframed.risk.never_hidden).toBe(true);
    const one = await h.call('GET', `/positions/${sol}`);
    expect(one.body.collateral_usd).toBeNull();

    const shown = await h.call('GET', '/portfolio?reveal=true');
    expect(shown.body.revealed).toBe(true);
    expect(shown.body.account.equity_usd).toBeGreaterThan(0);
    expect(shown.body.positions.find((p: any) => p.id === eth).unrealized_pnl_usd).toBeGreaterThan(0);
    expect((await h.call('GET', `/positions/${sol}?reveal=true`)).body.collateral_usd).toBeCloseTo(100, 0);
    // The setting is unchanged.
    expect((await h.call('GET', '/settings')).body.hide_pnl).toBe('all');
  });

  it('high-severity alerts show in the risk block even with everything hidden', async () => {
    h.clock.advanceMinutes(60);
    h.feed.set('SOL', { price: 84 }); // invalidation below 85
    await h.tick();
    const r = await h.call('GET', '/portfolio');
    expect(r.body.reframed.risk.high_severity_alerts.map((a: any) => a.kind)).toContain('invalidation_hit');
  });
});

describe('recap digests', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await new Harness(START).init(markets);
    await h.signIn();
    const p = (await h.trade('SOL', 'long', 100, 3)).position_id;
    await h.call('PUT', `/positions/${p}/thesis`, { reasoning: 'Range trade.', horizon: { days: 14 }, invalidations: [{ type: 'price_level', params: { price: 85, direction: 'below' } }] });
    const q = (await h.trade('BTC', 'long', 50, 2)).position_id;
    await h.close(q);
    await h.services.engine.drain();
    h.clock.advanceMinutes(120);
    h.feed.set('SOL', { price: 97 });
  }, 60_000);
  afterAll(async () => h?.shutdown());

  it('has no digest at first, then generates one on demand', async () => {
    expect((await h.call('GET', '/digests/latest')).body.digest).toBeNull();
    const r = await h.call('POST', '/digests');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ cadence: 'on_demand', generator: 'template', hidden: false });
    expect(r.body.data.activity).toMatchObject({ opened: 2, closed: 1 });
    expect(r.body.data.portfolio.result_pct).toBeLessThan(0);
    expect(r.body.data.positions[0].thesis.status).toBe('intact');
    expect(r.body.body).toMatch(/Portfolio result for the period/);
    expect(r.body.body).toMatch(/SOL long: .* thesis intact/);
    expect(checkAdvice(r.body.body, ['Range trade.']).ok).toBe(true);
    const latest = await h.call('GET', '/digests/latest');
    expect(latest.body.digest.id).toBe(r.body.id);
  });

  it('hides the period result when numbers are hidden, reveals on request', async () => {
    await h.call('PUT', '/settings', { hide_pnl: 'all' });
    const d = (await h.call('GET', '/digests/latest')).body.digest;
    expect(d.hidden).toBe(true);
    expect(d.data.portfolio.result_usd).toBeNull();
    expect(d.body).toMatch(/Numbers are hidden/);
    const shown = (await h.call('GET', '/digests/latest?reveal=true')).body.digest;
    expect(shown.data.portfolio.result_pct).toBeLessThan(0);
    expect(shown.body).toMatch(/Portfolio result/);
    await h.call('PUT', '/settings', { hide_pnl: 'show' });
  });

  it('writes scheduled digests on the cadence (daily by default), once per period', async () => {
    h.clock.advanceMinutes(1);
    expect(await h.services.digests.runDue()).toBe(1);
    expect(await h.services.digests.runDue()).toBe(0);
    h.clock.advanceMinutes(25 * 60);
    expect(await h.services.digests.runDue()).toBe(1);
    await h.call('PUT', '/settings', { digest_cadence: 'off' });
    h.clock.advanceMinutes(25 * 60);
    expect(await h.services.digests.runDue()).toBe(0);
    const list = await h.call('GET', '/digests');
    expect(list.body.digests.map((d: any) => d.cadence)).toEqual(['daily', 'daily', 'on_demand']);
  });
});

describe('POST /demo/scenario', () => {
  let h: Harness;
  let pid: string;
  beforeAll(async () => {
    h = await new Harness(START).init({ ...markets, SOL: { price: 100, dailyStdevPct: 5 } });
    await h.signIn();
    pid = (await h.trade('SOL', 'long', 100, 3)).position_id;
    await h.call('PUT', `/positions/${pid}/thesis`, { reasoning: 'Range trade, wrong below 80.', horizon: { days: 14 }, invalidations: [{ type: 'price_level', params: { price: 80, direction: 'below' } }] });
    await h.services.engine.drain();
  }, 60_000);
  afterAll(async () => h?.shutdown());

  it('dip replays the largest recorded 24h SOL drop and returns the alert', async () => {
    const r = await h.call('POST', '/demo/scenario', { scenario: 'dip' });
    expect(r.status).toBe(200);
    expect(r.body.replay.change_pct).toBeLessThan(-10);
    expect(r.body.price).toBeCloseTo(100 * (1 + r.body.replay.change_pct / 100), 1);
    expect(r.body.fired.map((f: any) => f.kind)).toContain('abnormal_move');
    expect(r.body.messages[0]).toMatchObject({ kind: 'abnormal_move', type: 'alert' });
    const pos = (await h.call('GET', `/positions/${pid}`)).body;
    expect(pos.mark_price).toBeCloseTo(r.body.price, 4);
    const ci = (await h.call('GET', `/positions/${pid}/close/checkin`)).body;
    expect(ci.show).toBe(true);
  });

  it('near_liquidation and invalidation move price to the position’s own levels; reset clears', async () => {
    const n = await h.call('POST', '/demo/scenario', { scenario: 'near_liquidation' });
    expect(n.body.fired.map((f: any) => f.kind)).toContain('liq_distance');
    const i = await h.call('POST', '/demo/scenario', { scenario: 'invalidation' });
    expect(i.status).toBe(400); // the 6%-from-liquidation price is already below 80, so the condition was hit
    const r = await h.call('POST', '/demo/scenario', { scenario: 'reset' });
    expect(r.body.price).toBe(100);
    expect((await h.call('POST', '/demo/scenario', { scenario: 'dip', market: 'SHIB' })).status).toBe(400);
  });
});
