/**
 * Records real CoinGecko responses into backend/fixtures/coingecko so tests and offline
 * mode run with no key. Needs COINGECKO_API_KEY in the root .env. The key is sent only
 * as a request header and is never written to the fixture files.
 *
 *   npm run fixtures:record              # everything
 *   npm run fixtures:record -- history   # only the 1-day chart history (5-minute points)
 */
import path from 'node:path';
import { BACKEND_ROOT, config } from '../src/config.js';
import { ASSETS, DAILY_HISTORY_DAYS, HOURLY_HISTORY_DAYS } from '../src/market/assets.js';
import { CoinGeckoClient, PRO_BASE_URL, DEMO_BASE_URL } from '../src/market/coingecko/client.js';
import { LiveTransport, RecordingTransport } from '../src/market/coingecko/transport.js';

const FIXTURES_DIR = path.join(BACKEND_ROOT, 'fixtures', 'coingecko');

async function main() {
  const apiKey = config.coingecko.apiKey;
  if (!apiKey) throw new Error('COINGECKO_API_KEY is not set; cannot record fixtures');

  // Detect the tier with a throwaway client, then record through the matching base URL.
  const probe = new CoinGeckoClient({ apiKey, tier: config.coingecko.tier, fixturesDir: FIXTURES_DIR });
  await probe.init();
  const tier = probe.status().tier;
  const live =
    tier === 'pro'
      ? new LiveTransport({ baseUrl: PRO_BASE_URL, keyHeader: 'x-cg-pro-api-key', apiKey })
      : new LiveTransport({ baseUrl: DEMO_BASE_URL, keyHeader: 'x-cg-demo-api-key', apiKey });
  const client = new CoinGeckoClient({
    fixturesDir: FIXTURES_DIR,
    transport: new RecordingTransport(live, FIXTURES_DIR),
    transportTier: tier === 'demo' ? 'demo' : 'pro',
    logger: console.log,
  });

  const ids = ASSETS.map((a) => a.coingeckoId);
  if (process.argv[2] === 'history') {
    for (const a of ASSETS) {
      await client.marketChart(a.coingeckoId, 1);
      console.log(`recorded 1-day history for ${a.symbol}`);
    }
    return;
  }
  await client.ping();
  await client.simplePrice(ids);
  if (client.has('derivativesUnderlyings')) await client.derivativesUnderlyings(ids);
  for (const a of ASSETS) {
    await client.derivativesTickers(a.coingeckoId);
    await client.marketChart(a.coingeckoId, DAILY_HISTORY_DAYS);
    await client.marketChart(a.coingeckoId, HOURLY_HISTORY_DAYS);
    await client.marketChart(a.coingeckoId, 1);
    console.log(`recorded ${a.symbol}`);
  }
  console.log(`fixtures written to ${path.relative(process.cwd(), FIXTURES_DIR) || FIXTURES_DIR} (tier: ${tier})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
