import { describe, expect, it } from 'vitest';
import { CapabilityUnavailableError, CoinGeckoClient, CoinGeckoError } from '../src/market/coingecko/client.js';
import { FixtureMissingError, FixtureTransport, fixtureName, type CgRequest, type CgResponse, type Transport } from '../src/market/coingecko/transport.js';
import { ASSETS } from '../src/market/assets.js';
import { FIXTURES_DIR } from '../src/services.js';

/** Scripted transport: answers from a queue of responses per path and counts calls. */
class FakeTransport implements Transport {
  readonly mode = 'live' as const;
  calls: CgRequest[] = [];
  constructor(private readonly script: Record<string, CgResponse[] | ((req: CgRequest) => CgResponse)>) {}
  async send(req: CgRequest): Promise<CgResponse> {
    this.calls.push(req);
    const s = this.script[req.path];
    if (!s) return { status: 404, body: { error: 'not scripted' } };
    if (typeof s === 'function') return s(req);
    return s.length > 1 ? s.shift()! : s[0]!;
  }
}

const client = (transport: Transport, tier: 'pro' | 'demo' = 'pro') =>
  new CoinGeckoClient({ fixturesDir: FIXTURES_DIR, transport, transportTier: tier, baseDelayMs: 1, retries: 3 });

describe('CoinGecko client', () => {
  it('caches by endpoint and params within the TTL', async () => {
    const t = new FakeTransport({ '/simple/price': [{ status: 200, body: { solana: { usd: 100 } } }] });
    const cg = client(t);
    await cg.simplePrice(['solana']);
    await cg.simplePrice(['solana']);
    expect(t.calls).toHaveLength(1);
    expect(cg.status().requests).toMatchObject({ upstream: 1, cacheHits: 1 });
    await cg.simplePrice(['bitcoin']); // different params, new upstream call
    expect(t.calls).toHaveLength(2);
  });

  it('de-duplicates concurrent identical requests', async () => {
    const t = new FakeTransport({ '/ping': [{ status: 200, body: { gecko_says: 'ok' } }] });
    const cg = client(t);
    await Promise.all([cg.ping(), cg.ping(), cg.ping()]);
    expect(t.calls).toHaveLength(1);
  });

  it('retries 429 and 5xx with backoff, then succeeds', async () => {
    const t = new FakeTransport({
      '/ping': [
        { status: 429, body: {}, headers: { 'retry-after': '0' } },
        { status: 503, body: {} },
        { status: 200, body: { gecko_says: 'ok' } },
      ],
    });
    await expect(client(t).ping()).resolves.toEqual({ gecko_says: 'ok' });
    expect(t.calls).toHaveLength(3);
  });

  it('does not retry other 4xx errors', async () => {
    const t = new FakeTransport({ '/ping': [{ status: 400, body: { status: { error_message: 'bad' } } }] });
    await expect(client(t).ping()).rejects.toBeInstanceOf(CoinGeckoError);
    expect(t.calls).toHaveLength(1);
  });

  it('gives up after the retry budget', async () => {
    const t = new FakeTransport({ '/ping': [{ status: 500, body: {} }] });
    await expect(client(t).ping()).rejects.toMatchObject({ status: 500 });
    expect(t.calls).toHaveLength(4); // first try + 3 retries
  });

  it('demo tier turns paid capabilities off and refuses them without calling upstream', async () => {
    const t = new FakeTransport({});
    const cg = client(t, 'demo');
    await cg.init();
    expect(cg.has('derivativesUnderlyings')).toBe(false);
    await expect(cg.derivativesUnderlyings(['solana'])).rejects.toBeInstanceOf(CapabilityUnavailableError);
    expect(t.calls).toHaveLength(0);
  });

  it('turns a capability off when the plan refuses the endpoint', async () => {
    const t = new FakeTransport({ '/derivatives/underlyings': [{ status: 401, body: { status: { error_code: 10005, error_message: 'plan' } } }] });
    const cg = client(t, 'pro');
    await cg.init();
    expect(cg.has('derivativesUnderlyings')).toBe(true);
    await expect(cg.derivativesUnderlyings(['solana'])).rejects.toBeInstanceOf(CapabilityUnavailableError);
    expect(cg.has('derivativesUnderlyings')).toBe(false);
  });

  it('drops the paid ohlc interval parameter on demo', async () => {
    const t = new FakeTransport({ '/coins/solana/ohlc': [{ status: 200, body: [] }] });
    await client(t, 'demo').ohlc('solana', 30, 'daily');
    expect(t.calls[0]!.params).not.toHaveProperty('interval');
  });
});

describe('fixtures', () => {
  it('keeps long fixture names under the file name limit, still unique', () => {
    const many = (n: number) => ({ path: '/simple/price', params: { ids: Array.from({ length: n }, (_, i) => `coin-number-${i}`).join(','), vs_currencies: 'usd' } });
    expect(fixtureName(many(30)).length).toBeLessThan(200);
    expect(fixtureName(many(30))).not.toBe(fixtureName(many(31)));
  });

  it('names fixtures deterministically regardless of param order', () => {
    expect(fixtureName({ path: '/simple/price', params: { vs_currencies: 'usd', ids: 'a,b' } })).toBe(
      fixtureName({ path: '/simple/price', params: { ids: 'a,b', vs_currencies: 'usd' } }),
    );
  });

  it('serves recorded responses offline for every request the market module makes', async () => {
    const cg = new CoinGeckoClient({ fixturesDir: FIXTURES_DIR, offline: true });
    const ids = ASSETS.map((a) => a.coingeckoId);
    const price = await cg.simplePrice(ids);
    for (const id of ids) expect(price[id]?.usd, id).toBeGreaterThan(0);
    expect((await cg.derivativesUnderlyings(ids)).length).toBe(ids.length);
    const facts = await cg.coinsMarkets(ids);
    expect(facts.map((f) => f.id).sort()).toEqual([...ids].sort());
    for (const id of ids) {
      expect((await cg.derivativesTickers(id)).length).toBeGreaterThan(0);
      expect((await cg.marketChart(id, 365)).prices.length).toBeGreaterThan(300);
      expect((await cg.marketChart(id, 90)).prices.length).toBeGreaterThan(2000);
    }
    expect(cg.status()).toMatchObject({ mode: 'fixture', tier: 'fixture' });
  });

  it('reports a missing fixture clearly and does not retry', async () => {
    const t = new FixtureTransport(FIXTURES_DIR);
    await expect(t.send({ path: '/coins/dogecoin/market_chart', params: { days: 1 } })).rejects.toBeInstanceOf(
      FixtureMissingError,
    );
  });
});
