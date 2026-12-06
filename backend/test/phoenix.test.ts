import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/api/app.js';
import { config } from '../src/config.js';
import { PhoenixAdapter } from '../src/perps/phoenix/adapter.js';
import { PhoenixClient } from '../src/perps/phoenix/client.js';
import { AdapterNotEnabledError } from '../src/perps/types.js';
import { PHOENIX_FIXTURES_DIR, buildServices, type Services } from '../src/services.js';

// Recorded from the live Phoenix API on 4 Dec 2026 (see fixtures/phoenix).
const ACTIVE = 'DuyJffWSmNtaauW2UDiULLUeT1J57UQWphUoZCwvvDdm';
const EMPTY = '3jay2ZmjfQPP9ifSeM9EDh7uTqjuTKoSP5myxu4tDYbZ';
const RECORDED_AT = new Date('2026-12-04T00:45:20Z');

const phoenix = new PhoenixAdapter(new PhoenixClient({ mode: 'fixture', fixturesDir: PHOENIX_FIXTURES_DIR }), () => RECORDED_AT);

describe('Phoenix adapter (read-only, from recorded fixtures)', () => {
  it('lists the markets Phoenix carries with max leverage, fees, funding and open interest; leaves out the rest', async () => {
    const m = await phoenix.listMarkets();
    expect(m.map((x) => x.symbol).slice(0, 3)).toEqual(['SOL', 'BTC', 'ETH']);
    expect(m.map((x) => x.symbol)).toEqual(expect.arrayContaining(['XRP', 'HYPE', 'JUP', 'FARTCOIN']));
    expect(m.map((x) => x.symbol)).not.toContain('PENGU'); // not on Phoenix: practice only
    expect(m.map((x) => x.symbol)).not.toContain('BONK'); // Phoenix lists kBONK (1000 BONK), a different unit
    expect(await phoenix.listsMarket('JUP')).toBe(true);
    expect(await phoenix.listsMarket('WIF')).toBe(false);
    const sol = m[0]!;
    expect(sol).toMatchObject({ maxLeverage: 25, takerFee: 0.00035, fundingIntervalHours: 1, source: 'phoenix' });
    expect(sol.markPrice).toBeGreaterThan(0);
    expect(sol.openInterestUsd).toBeGreaterThan(0);
    expect(m[1]!.maxLeverage).toBe(40);
  });

  it("ranks current funding within Phoenix's own 30-day hourly history", async () => {
    const v = await phoenix.venueMarket('SOL');
    expect(v.funding_history_samples).toBeGreaterThan(600);
    expect(v.funding_percentile_30d).toBeGreaterThanOrEqual(0);
    expect(v.funding_percentile_30d).toBeLessThanOrEqual(100);
    expect(v.funding_rate_8h_pct).toBeCloseTo(v.funding_rate_pct * 8, 3);
  });

  it("reads a wallet's positions with liquidation price and margin health", async () => {
    const positions = await phoenix.getPositions(ACTIVE);
    expect(positions.length).toBeGreaterThan(10);
    const sol = positions.find((p) => p.id === 'phoenix:0:SOL')!;
    expect(sol).toMatchObject({ market: 'SOL', side: 'long', size: 0.07, entryPrice: 69.54 });
    for (const p of positions) {
      expect(p.marginHealth).toBeGreaterThanOrEqual(0);
      expect(p.marginHealth).toBeLessThanOrEqual(1);
      expect(p.liqPrice === null || p.liqPrice > 0).toBe(true);
    }
    const isolated = positions.find((p) => p.id.startsWith('phoenix:1:'))!;
    expect(isolated.liqPrice).toBeGreaterThan(0);
    expect(isolated.liqDistancePct).toBeGreaterThan(0);
    const a = await phoenix.getAccount(ACTIVE);
    expect(a.collateralUsd).toBeGreaterThan(0);
    expect(a.health).toBeGreaterThan(0);
    expect(a.riskTier).toBe('safe');
    // liquidation is per margin account, so the account's health is the account closest to it, not a sum
    expect(a.health).toBeCloseTo(Math.min(...positions.map((p) => p.marginHealth ?? 1)), 9);
  });

  it('returns an empty account for a wallet with no trader account', async () => {
    expect(await phoenix.getPositions(EMPTY)).toEqual([]);
    expect(await phoenix.getAccount(EMPTY)).toMatchObject({ collateralUsd: 0, health: 1 });
  });

  it('does not build transactions without a Solana RPC (offline)', async () => {
    await expect(phoenix.buildOrderTx({ wallet: EMPTY, market: 'SOL', side: 'long', collateralUsd: 5, leverage: 2 })).rejects.toBeInstanceOf(AdapterNotEnabledError);
    await expect(phoenix.buildCloseTx(EMPTY, 'SOL', 100)).rejects.toThrow(/needs a Solana RPC/);
  });
});

describe('markets carry the venue funding next to CoinGecko, labelled by source', () => {
  let services: Services;
  let app: App;
  beforeAll(async () => {
    services = await buildServices({ ...config, offline: true, pgliteDir: 'memory' }, { now: () => RECORDED_AT });
    app = createApp(services);
  });
  afterAll(async () => services?.close());

  it('GET /markets/SOL has funding (CoinGecko aggregate) and venue (Phoenix)', async () => {
    const body = (await (await app.request('/markets/SOL')).json()) as any;
    expect(body.funding.source).toBe('derivatives_underlyings');
    expect(body.venue).toMatchObject({ venue: 'phoenix', funding_interval_hours: 1, max_leverage: 25 });
    expect(body.venue.source).toMatch(/^phoenix:/);
    expect(typeof body.venue.funding_rate_pct).toBe('number');
  });

  it('GET /markets lists venue funding for every market Phoenix carries, and none for practice-only ones', async () => {
    const body = (await (await app.request('/markets')).json()) as any;
    expect(body.markets.filter((m: any) => m.live_tradable).length).toBeGreaterThanOrEqual(10);
    for (const m of body.markets) {
      if (m.live_tradable) expect(m.venue.venue).toBe('phoenix');
      else expect(m.venue).toBeNull();
    }
  });

  it('with PERP_ADAPTER=phoenix and offline, building is off (501 not_enabled)', async () => {
    const s = await buildServices({ ...config, offline: true, pgliteDir: 'memory', perpAdapter: 'phoenix' });
    try {
      expect(s.execution.id).toBe('phoenix');
      await expect(s.execution.buildOrderTx({ wallet: EMPTY, market: 'SOL', side: 'long', collateralUsd: 5, leverage: 2 })).rejects.toThrow(/needs a Solana RPC/);
      expect(s.solana).toBeNull();
    } finally {
      await s.close();
    }
  });
});
