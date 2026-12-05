import { describe, expect, it } from 'vitest';
import { demoAllowed, demoEnabledFrom, demoWalletsFrom } from '../src/config.js';
import { DemoOverlayFeed, DEMO_OVERLAY_TTL_MS } from '../src/sim/demo.js';
import { parseDatabaseSsl, pgPoolConfig } from '../src/db/index.js';

describe('demoEnabledFrom (POST /demo/scenario)', () => {
  it('is on outside production and off in production by default', () => {
    expect(demoEnabledFrom({})).toBe(true);
    expect(demoEnabledFrom({ NODE_ENV: 'development' })).toBe(true);
    expect(demoEnabledFrom({ NODE_ENV: 'production' })).toBe(false);
  });

  it('DEMO_ENABLED=1 turns it on in production for the paper adapter only', () => {
    expect(demoEnabledFrom({ NODE_ENV: 'production', DEMO_ENABLED: '1' })).toBe(true);
    expect(demoEnabledFrom({ NODE_ENV: 'production', DEMO_ENABLED: '1', PERP_ADAPTER: 'paper' })).toBe(true);
    expect(demoEnabledFrom({ NODE_ENV: 'production', DEMO_ENABLED: '1', PERP_ADAPTER: 'phoenix' })).toBe(false);
    expect(demoEnabledFrom({ NODE_ENV: 'development', DEMO_ENABLED: 'true', PERP_ADAPTER: 'phoenix' })).toBe(false);
  });

  it('DEMO_ENABLED=0 turns it off anywhere; an empty value falls back to the default', () => {
    expect(demoEnabledFrom({ NODE_ENV: 'development', DEMO_ENABLED: '0' })).toBe(false);
    expect(demoEnabledFrom({ NODE_ENV: 'production', DEMO_ENABLED: '' })).toBe(false);
    expect(demoEnabledFrom({ NODE_ENV: 'development', DEMO_ENABLED: '' })).toBe(true);
  });
});

describe('who may run a demo scenario', () => {
  it('with DEMO_WALLETS only listed wallets may; without it, anyone outside production and nobody in production', () => {
    const wallets = demoWalletsFrom({ DEMO_WALLETS: ' A1 , B2 ,' });
    expect(wallets).toEqual(['A1', 'B2']);
    expect(demoAllowed({ demoWallets: wallets, demoOpen: true }, 'A1')).toBe(true);
    expect(demoAllowed({ demoWallets: wallets, demoOpen: true }, 'C3')).toBe(false);
    expect(demoAllowed({ demoWallets: [], demoOpen: true }, 'C3')).toBe(true);
    expect(demoAllowed({ demoWallets: [], demoOpen: false }, 'C3')).toBe(false);
  });

  it('a price overlay clears itself after its time limit', async () => {
    let t = Date.parse('2026-12-04T00:00:00Z');
    const base = { price: async () => 100, point: async () => ({ price: 100, change24hPct: 0, at: '' }) } as never;
    const feed = new DemoOverlayFeed(base, () => new Date(t));
    feed.set('SOL', 'dip', 0.8, -20);
    expect(await feed.price('SOL')).toBe(80);
    t += DEMO_OVERLAY_TTL_MS - 1000;
    expect(await feed.price('SOL')).toBe(80);
    t += 2000;
    expect(await feed.price('SOL')).toBe(100);
    expect(feed.active()).toEqual({});
  });
});

describe('pgPoolConfig (DATABASE_URL on real Postgres)', () => {
  const url = 'postgresql://u:p%40ss@db.example.com:5432/railway?sslmode=require&application_name=sine';

  it('auto leaves the URL (and its sslmode) alone and sets pool limits', () => {
    const c = pgPoolConfig(url);
    expect(c.connectionString).toBe(url);
    expect(c.ssl).toBeUndefined();
    expect(c.max).toBe(5);
    expect(c.connectionTimeoutMillis).toBeGreaterThan(0);
    expect(pgPoolConfig(url, { max: 12 }).max).toBe(12);
    expect(pgPoolConfig(url, { max: 0 }).max).toBe(5);
  });

  it('an explicit setting removes sslmode from the URL so it cannot override the ssl option', () => {
    const noVerify = pgPoolConfig(url, { ssl: 'no-verify' });
    expect(noVerify.ssl).toEqual({ rejectUnauthorized: false });
    expect(noVerify.connectionString).not.toContain('sslmode');
    expect(noVerify.connectionString).toContain('application_name=sine');
    expect(noVerify.connectionString).toContain('p%40ss');
    expect(pgPoolConfig(url, { ssl: 'require' }).ssl).toEqual({ rejectUnauthorized: true });
    expect(pgPoolConfig(url, { ssl: 'off' }).ssl).toBe(false);
  });

  it('parses DATABASE_SSL and rejects unknown values', () => {
    expect(parseDatabaseSsl(undefined)).toBe('auto');
    expect(parseDatabaseSsl('')).toBe('auto');
    expect(parseDatabaseSsl('disable')).toBe('off');
    expect(parseDatabaseSsl('REQUIRE')).toBe('require');
    expect(parseDatabaseSsl('no-verify')).toBe('no-verify');
    expect(() => parseDatabaseSsl('maybe')).toThrow(/DATABASE_SSL/);
  });
});
