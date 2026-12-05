import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/api/app.js';
import { config } from '../src/config.js';
import { AuthService } from '../src/auth/service.js';
import { ASSETS } from '../src/market/assets.js';
import { aggregateTickers } from '../src/market/service.js';
import { FixtureTransport, type Transport } from '../src/market/coingecko/transport.js';
import { FIXTURES_DIR, buildServices, type Services } from '../src/services.js';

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
  it('GET /health is public and shows no running figures', async () => {
    const { status, body } = await get('/health');
    expect(status).toBe(200);
    expect(body).toEqual({
      status: 'ok',
      version: expect.any(String),
      mode: 'offline',
      adapter: 'paper',
      agent_model: false,
      attribution: { text: expect.stringContaining('CoinGecko'), url: expect.any(String) },
    });
  });

  it('GET /health shows details only with the right x-admin-token, and never when ADMIN_TOKEN is unset', async () => {
    const h = async (a: App, token?: string) => (await (await a.request('/health', { headers: token ? { 'x-admin-token': token } : {} })).json()) as any;
    expect((await h(app, 'anything')).details).toBeUndefined(); // ADMIN_TOKEN unset
    const withToken = createApp({ ...services, config: { ...services.config, adminToken: 'test-admin-token' } });
    expect((await h(withToken)).details).toBeUndefined();
    expect((await h(withToken, 'wrong')).details).toBeUndefined();
    const d = (await h(withToken, 'test-admin-token')).details;
    expect(d).toMatchObject({ database: { kind: 'pglite', ok: true }, llm: { mode: 'off', cost_usd: 0 }, coingecko: { capabilities: expect.any(Object) } });
  });

  it('limits sign-in calls per client IP (429), reading the IP behind the proxy', async () => {
    const limited = createApp({ ...services, config: { ...services.config, authRatePerMinute: 3 } });
    const wallet = '11111111111111111111111111111111';
    const nonce = (ip: string, xff?: string) =>
      limited.request('/auth/nonce', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': xff ?? `9.9.9.9, ${ip}` }, body: JSON.stringify({ wallet }) });
    for (let i = 0; i < 3; i++) expect((await nonce('1.2.3.4')).status).toBe(200);
    const r = await nonce('1.2.3.4');
    expect(r.status).toBe(429);
    expect(((await r.json()) as any).error.code).toBe('rate_limited');
    // A made-up first x-forwarded-for entry does not dodge the limit; another client is not affected.
    expect((await nonce('1.2.3.4', '5.5.5.5, 1.2.3.4')).status).toBe(429);
    expect((await nonce('4.3.2.1')).status).toBe(200);
    // Reads are not limited.
    expect((await limited.request('/auth/me')).status).toBe(401);
  });

  it('deletes expired sign-in nonces when new ones are made', async () => {
    await services.db.query(
      `insert into auth_nonces (nonce, wallet_address, message, created_at, expires_at) values ('old-nonce', 'w', 'm', now() - interval '2 hours', now() - interval '1 hour')`,
    );
    const auth = new AuthService(services.db, { domain: 'test' });
    await auth.createNonce('11111111111111111111111111111111');
    const { rows } = await services.db.query(`select 1 from auth_nonces where nonce = 'old-nonce'`);
    expect(rows).toHaveLength(0);
  });

  it('GET /markets lists every market with price, funding, OI, volatility and coin facts', async () => {
    const { status, body } = await get('/markets');
    expect(status).toBe(200);
    expect(body.markets.map((m: any) => m.symbol)).toEqual(ASSETS.map((a) => a.symbol));
    expect(body.markets.length).toBeGreaterThanOrEqual(15);
    for (const m of body.markets) {
      expect(m.price_usd).toBeGreaterThan(0);
      expect(typeof m.funding_rate_pct).toBe('number');
      expect(m.open_interest_usd).toBeGreaterThan(0);
      expect(m.volatility_30d_annualized_pct).toBeGreaterThan(0);
      expect(typeof m.live_tradable).toBe('boolean');
      expect(m.facts.market_cap_usd).toBeGreaterThan(0);
      expect(m.facts.market_cap_rank).toBeGreaterThan(0);
      expect(m.facts.volume_24h_usd).toBeGreaterThan(0);
      expect(m.facts.high_24h_usd).toBeGreaterThanOrEqual(m.facts.low_24h_usd);
      expect(m.facts.ath_usd).toBeGreaterThan(0);
      expect(m.facts.ath_change_pct).toBeLessThanOrEqual(0);
      expect(m.facts.circulating_supply).toBeGreaterThan(0);
    }
    const bySymbol = Object.fromEntries(body.markets.map((m: any) => [m.symbol, m]));
    expect(bySymbol.SOL.live_tradable).toBe(true); // Phoenix lists SOL
    expect(bySymbol.PENGU.live_tradable).toBe(false); // Phoenix does not: practice only
    expect(bySymbol.PENGU.venue).toBeNull();
    expect(body.source).toMatchObject({ provider: 'CoinGecko', mode: 'offline' });
  });

  for (const symbol of ['SOL', 'BTC', 'ETH', 'JUP', 'BONK', 'XRP']) {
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
      expect(body.volatility.move_24h.sentence).toMatch(new RegExp(`for ${symbol}( in the last \\d+ days)?\\.$`));
      expect(body.facts.market_cap_usd).toBeGreaterThan(0);
      expect(typeof body.live_tradable).toBe('boolean');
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
    const { status, body } = await get('/markets/SHIB');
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

describe('a coin CoinGecko has no perp data or facts for', () => {
  it('comes back with null funding, open interest and facts, not an error', async () => {
    // Recorded responses with POPCAT taken out of the perp and facts endpoints.
    const fixtures = new FixtureTransport(FIXTURES_DIR);
    const transport: Transport = {
      mode: 'fixture',
      async send(req) {
        const res = await fixtures.send(req);
        if (req.path === '/derivatives/underlyings' || req.path === '/coins/markets') {
          return { ...res, body: (res.body as Array<{ id: string }>).filter((r) => r.id !== 'popcat') };
        }
        if (req.path === '/derivatives' && req.params?.coin_ids === 'popcat') return { ...res, body: [] };
        return res;
      },
    };
    const s = await buildServices({ ...config, offline: true, pgliteDir: 'memory' }, { transport });
    try {
      const a = createApp(s);
      const list = (await (await a.request('/markets')).json()) as any;
      const pop = list.markets.find((m: any) => m.symbol === 'POPCAT');
      expect(pop).toMatchObject({ funding_rate_pct: null, open_interest_usd: null, open_interest_change_24h_pct: null, facts: null });
      expect(pop.price_usd).toBeGreaterThan(0);
      const d = await a.request('/markets/POPCAT');
      expect(d.status).toBe(200);
      const body = (await d.json()) as any;
      expect(body).toMatchObject({ funding: null, open_interest: null, facts: null, venues: [] });
    } finally {
      await s.close();
    }
  });
});
