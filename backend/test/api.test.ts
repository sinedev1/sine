import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/api/app.js';
import { config } from '../src/config.js';
import { aggregateTickers } from '../src/market/service.js';
import { buildServices, type Services } from '../src/services.js';

let services: Services;
let app: App;

beforeAll(async () => {
  services = await buildServices({ ...config, offline: true, pgliteDir: 'memory' });
  app = createApp(services);
});
afterAll(async () => services?.close());

const get = async (path: string) => {
  const res = await app.request(path);
  return { status: res.status, body: (await res.json()) as any };
};

describe('API (offline, from fixtures)', () => {
  it('GET /health', async () => {
    const { status, body } = await get('/health');
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'ok', mode: 'offline', database: { kind: 'pglite', ok: true } });
    expect(body.attribution.text).toContain('CoinGecko');
  });

  it('GET /markets lists SOL, BTC and ETH with price, funding, OI and volatility', async () => {
    const { status, body } = await get('/markets');
    expect(status).toBe(200);
    expect(body.markets.map((m: any) => m.symbol)).toEqual(['SOL', 'BTC', 'ETH']);
    for (const m of body.markets) {
      expect(m.price_usd).toBeGreaterThan(0);
      expect(typeof m.funding_rate_pct).toBe('number');
      expect(m.open_interest_usd).toBeGreaterThan(0);
      expect(m.volatility_30d_annualized_pct).toBeGreaterThan(0);
    }
    expect(body.source).toMatchObject({ provider: 'CoinGecko', mode: 'offline' });
  });

  for (const symbol of ['SOL', 'BTC', 'ETH']) {
    it(`GET /markets/${symbol} returns price, funding, open interest and volatility context`, async () => {
      const { status, body } = await get(`/markets/${symbol}`);
      expect(status).toBe(200);
      expect(body.symbol).toBe(symbol);
      expect(body.price.usd).toBeGreaterThan(0);
      expect(body.funding.rate_pct).toEqual(expect.any(Number));
      expect(body.funding.percentile_30d.value).toBeNull(); // no recorded history offline, said plainly
      expect(body.funding.percentile_30d.note).toMatch(/no funding-rate history endpoint/);
      expect(body.open_interest.usd).toBeGreaterThan(0);
      expect(body.open_interest.change_24h_pct).toEqual(expect.any(Number));
      expect(body.volatility.realized.map((r: any) => r.window_days)).toEqual([7, 30, 90, 365]);
      for (const r of body.volatility.realized) expect(r.annualized_pct).toBeGreaterThan(0);
      expect(body.volatility.move_24h.sentence).toMatch(new RegExp(`for ${symbol}\\.$`));
      expect(body.volatility.daily_moves.n).toBeGreaterThan(300);
      expect(body.volatility.hourly_moves.n).toBeGreaterThan(2000);
      expect(body.volatility.drawdown.max_drawdown_pct).toBeLessThan(0);
      expect(body.venues.length).toBeGreaterThan(0);
    });
  }

  it('accepts lower case and -PERP suffix', async () => {
    expect((await get('/markets/sol-perp')).body.symbol).toBe('SOL');
  });

  it('stores derived stats in market_stats', async () => {
    await get('/markets/SOL');
    const { rows } = await services.db.query<{ window: string; funding_pctile: unknown; oi_flags: unknown }>(
      `select "window", funding_pctile, oi_flags from market_stats where asset = 'SOL' order by "window"`,
    );
    expect(rows.map((r) => r.window).sort()).toEqual(['30d', '365d', '7d', '90d']);
    const thirty = rows.find((r) => r.window === '30d')!;
    expect(thirty.funding_pctile).toBeTruthy();
    expect(thirty.oi_flags).toBeTruthy();
    const { body } = await get('/markets/SOL/stats');
    expect(body.stats).toHaveLength(4);
  });

  it('404s an unknown market', async () => {
    const { status, body } = await get('/markets/DOGE');
    expect(status).toBe(404);
    expect(body.error.code).toBe('unknown_market');
  });

  it('serves the OpenAPI spec and docs', async () => {
    const { body } = await get('/openapi.json');
    expect(Object.keys(body.paths)).toEqual(expect.arrayContaining(['/health', '/markets', '/markets/{symbol}']));
    expect(body.components.schemas.MarketDetail).toBeTruthy();
    expect((await app.request('/docs')).status).toBe(200);
  });
});

describe('funding percentile from recorded snapshots', () => {
  it('ranks current funding against own history once there are enough samples', async () => {
    const now = Date.now();
    for (let i = 0; i < 30; i++) {
      await services.db.query(
        `insert into market_snapshots (asset, taken_at, funding_rate, source) values ('ETH', $1, $2, 'test')`,
        [new Date(now - i * 3_600_000).toISOString(), i / 1000], // 0.000 .. 0.029
      );
    }
    const p = await services.market.fundingPercentile('ETH', 0.0145);
    // 15 of 30 samples are below 0.0145 (0.000 .. 0.014), none equal -> 50th percentile
    expect(p.value).toBe(50);
    expect(p.samples).toBe(30);
    expect(p.full_window).toBe(false);
    expect(p.note).toMatch(/not the full 30/);
  });
});

describe('ticker fallback when /derivatives/underlyings is unavailable', () => {
  it('OI-weights funding and sums open interest', () => {
    const t = (funding_rate: number, open_interest: number) => ({ funding_rate, open_interest }) as any;
    // (0.01 * 300 + 0.04 * 100) / 400 = 0.0175
    const agg = aggregateTickers([t(0.01, 300), t(0.04, 100), t(0.5, 0)]);
    expect(agg.fundingRatePct).toBeCloseTo(0.0175, 12);
    expect(agg.openInterestUsd).toBe(400);
    expect(agg.oiChange1hPct).toBeNull();
  });
});
