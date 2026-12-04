import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/api/app.js';
import { config } from '../src/config.js';
import { nextFundingAt } from '../src/perps/phoenix/adapter.js';
import { buildServices, type Services } from '../src/services.js';

let services: Services;
let app: App;

beforeAll(async () => {
  services = await buildServices({ ...config, offline: true, pgliteDir: 'memory' });
  app = createApp(services);
});
afterAll(async () => services?.close());

const get = async (path: string, init?: RequestInit) => {
  const res = await app.request(path, init);
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
};

describe('GET /markets/{symbol}/history', () => {
  it('1d returns about 288 five-minute points, oldest first', async () => {
    const r = await get('/markets/SOL/history?window=1d');
    expect(r.status).toBe(200);
    expect(r.body.points.length).toBeGreaterThan(270);
    expect(r.body.coarser_than_requested).toBe(false);
    expect(r.body.note).toBeNull();
    const ts = r.body.points.map((p: any) => Date.parse(p.t));
    expect([...ts].sort((a, b) => a - b)).toEqual(ts);
    expect(r.body.points[0]).toMatchObject({ index: null });
    expect(r.body.points[0].price).toBeGreaterThan(0);
    expect(r.body.source.attribution).toContain('CoinGecko');
  });

  it('1h and 15m say plainly that the data is coarser than requested', async () => {
    for (const [w, want] of [['1h', 240], ['15m', 180]] as const) {
      const r = await get(`/markets/sol/history?window=${w}`);
      expect(r.status).toBe(200);
      expect(r.body.requested_points).toBe(want);
      expect(r.body.coarser_than_requested).toBe(true);
      expect(r.body.note).toMatch(/not interpolated/);
      expect(r.body.points.length).toBeLessThan(20);
      expect(r.body.points.length).toBeGreaterThan(1);
      expect(r.body.interval_s).toBeGreaterThan(200);
    }
  });

  it('defaults to 1d and rejects unknown windows and markets', async () => {
    expect((await get('/markets/BTC/history')).body.window).toBe('1d');
    expect((await get('/markets/SOL/history?window=5m')).status).toBe(400);
    expect((await get('/markets/DOGE/history')).status).toBe(404);
  });
});

describe('CORS and venue funding schedule', () => {
  it('answers a preflight with Authorization allowed', async () => {
    const res = await app.request('/positions', {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:8081', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('authorization');
    const g = await get('/health', { headers: { origin: 'http://localhost:8081' } });
    expect(g.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('venue block carries the funding interval and next funding time', async () => {
    const r = await get('/markets/SOL');
    expect(r.body.venue.funding_interval_hours).toBe(1);
    const next = Date.parse(r.body.venue.next_funding_at);
    expect(next).toBeGreaterThan(Date.now() - 1000);
    expect(next - Date.now()).toBeLessThanOrEqual(3600_000);
    expect(new Date(next).getUTCMinutes()).toBe(0);
    const list = await get('/markets');
    expect(list.body.markets[0].venue.next_funding_at).toBeTruthy();
  });

  it('nextFundingAt rolls the last funding forward by the interval', () => {
    const last = Date.parse('2026-12-04T00:00:01Z') / 1000;
    expect(nextFundingAt(Date.parse('2026-12-04T02:30:00Z'), 3600, last)).toBe('2026-12-04T03:00:00.000Z');
    expect(nextFundingAt(Date.parse('2026-12-04T03:00:00Z'), 3600, last)).toBe('2026-12-04T04:00:00.000Z');
    expect(nextFundingAt(Date.parse('2026-12-04T05:10:00Z'), 8 * 3600, null)).toBe('2026-12-04T08:00:00.000Z');
  });
});
