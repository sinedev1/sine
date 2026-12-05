import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/api/app.js';
import { config } from '../src/config.js';
import { ASSETS } from '../src/market/assets.js';
import { CANDLE_INTERVALS } from '../src/market/dto.js';
import { countMissing, toCandles } from '../src/market/service.js';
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
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};

const SECONDS: Record<string, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14_400, '1d': 86_400 };

describe('GET /markets/{symbol}/candles (from recorded fixtures)', () => {
  it('serves every interval for every market: real OHLC on the interval grid, oldest first', async () => {
    for (const symbol of ASSETS.map((a) => a.symbol)) {
      for (const interval of CANDLE_INTERVALS) {
        const r = await get(`/markets/${symbol}/candles?interval=${interval}`);
        expect(r.status, `${symbol} ${interval}`).toBe(200);
        const b = r.body;
        expect(b.interval).toBe(interval);
        expect(b.interval_s).toBe(SECONDS[interval]);
        expect(b.requested).toBe(60);
        expect(b.returned).toBe(b.candles.length);
        expect(b.candles.length).toBeGreaterThan(0);
        expect(b.candles.length).toBeLessThanOrEqual(60);
        expect(b.price_basis).toBe('dex_pool_trades');
        expect(b.pool.address).toBeTruthy();
        expect(b.price_source).toContain('/onchain/networks/');
        expect(b.source.attribution).toContain('CoinGecko');
        expect(b.last_candle_forming).toBe(false); // offline data is a frozen moment
        let prev = -Infinity;
        for (const c of b.candles) {
          expect(c.t_unix % SECONDS[interval]!).toBe(0);
          expect(Date.parse(c.t) / 1000).toBe(c.t_unix);
          expect(c.t_unix).toBeGreaterThan(prev);
          prev = c.t_unix;
          expect(c.h).toBeGreaterThanOrEqual(Math.max(c.o, c.c) - 1e-9);
          expect(c.l).toBeLessThanOrEqual(Math.min(c.o, c.c) + 1e-9);
          expect(c.l).toBeGreaterThan(0);
        }
        const span = (b.candles.at(-1).t_unix - b.candles[0].t_unix) / SECONDS[interval]! + 1;
        expect(span - b.candles.length).toBe(b.missing_intervals);
        if (b.missing_intervals > 0 || b.returned < b.requested) expect(b.note).toBeTruthy();
      }
    }
  });

  it('honours limit up to 200 and says when the pool has less history', async () => {
    const r = await get('/markets/SOL/candles?interval=1m&limit=200');
    expect(r.body.returned).toBeGreaterThan(150);
    const d = await get('/markets/SOL/candles?interval=1d&limit=200');
    expect(d.body.returned).toBeLessThan(200);
    expect(d.body.note).toMatch(/fewer than the 200 asked for/);
    const small = await get('/markets/eth/candles?interval=5m&limit=10');
    expect(small.body.candles).toHaveLength(10);
  });

  it('defaults to 15m and 60 candles, rejects bad input', async () => {
    const r = await get('/markets/BTC/candles');
    expect(r.body.interval).toBe('15m');
    expect(r.body.requested).toBe(60);
    expect((await get('/markets/SOL/candles?interval=2h')).status).toBe(400);
    expect((await get('/markets/SOL/candles?limit=201')).status).toBe(400);
    expect((await get('/markets/SOL/candles?limit=0')).status).toBe(400);
    expect((await get('/markets/SHIB/candles')).status).toBe(404);
  });

  it('leaves /history unchanged', async () => {
    const r = await get('/markets/SOL/history?window=1h');
    expect(r.body.price_source).toContain('market_chart');
    expect(r.body.coarser_than_requested).toBe(true);
  });
});

describe('candle helpers', () => {
  it('keeps upstream candles as they are, drops bad and off-grid rows, never fills gaps', () => {
    const rows = [
      [240, 4, 5, 3, 4.5, 10],
      [120, 2, 2, 2, 2, 1],
      [60, 1, 2, 1, 2, 5],
      [90, 1, 1, 1, 1, 1], // off the 60 s grid
      [180, Number.NaN, 1, 1, 1, 1],
    ];
    const c = toCandles(rows, 60);
    expect(c.map((x) => x.t_unix)).toEqual([60, 120, 240]);
    expect(c[2]).toMatchObject({ o: 4, h: 5, l: 3, c: 4.5, v: 10 });
    // 60, 120, (180 missing), 240; current slot 300 is not counted (may not be indexed yet)
    expect(countMissing(c, 60, 300)).toBe(1);
    // two slots later with no new candle: 300 now counts too
    expect(countMissing(c, 60, 360)).toBe(2);
  });
});
