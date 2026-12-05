/**
 * Records real Phoenix public API responses into backend/fixtures/phoenix so tests and offline
 * mode run with no network. Read-only GET requests; no keys are needed.
 *
 *   npm run fixtures:record:phoenix -- <wallet> [<wallet> ...]
 *
 * Wallet arguments record that wallet's trader state (positions, collateral, margin).
 * Also records the exchange snapshot the Rise SDK reads to build instructions, trimmed to
 * sine's markets, for the offline transaction-building tests.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { ASSETS } from '../src/market/assets.js';
import { PhoenixClient } from '../src/perps/phoenix/client.js';
import { PHOENIX_FIXTURES_DIR } from '../src/services.js';

const wallets = process.argv.slice(2);
const client = new PhoenixClient({ mode: 'live', fixturesDir: PHOENIX_FIXTURES_DIR, record: true });

await client.exchangeStatus();
const listed = new Set((await client.markets()).map((m) => m.symbol));
for (const a of ASSETS) {
  if (!listed.has(a.symbol)) continue; // not on Phoenix: practice only
  await client.marketStats(a.symbol);
  await client.fundingRates(a.symbol, Date.now() - 30 * 86400_000);
  console.log(`recorded ${a.symbol}`);
}
const snapRes = await fetch('https://perp-api.phoenix.trade/v1/exchange/snapshot', { headers: { accept: 'application/json' } });
if (!snapRes.ok) throw new Error(`exchange snapshot ${snapRes.status}`);
const snap = (await snapRes.json()) as { markets: Array<{ symbol: string }> };
const symbols = new Set(ASSETS.map((a) => a.symbol));
snap.markets = snap.markets.filter((m) => symbols.has(m.symbol));
writeFileSync(
  path.join(PHOENIX_FIXTURES_DIR, 'v1_exchange_snapshot.json'),
  JSON.stringify({ request: { path: '/v1/exchange/snapshot', params: {} }, recorded_at: new Date().toISOString(), status: 200, body: snap }) + '\n',
);
console.log('recorded exchange snapshot (sine markets only)');
for (const w of wallets) {
  await client.traderState(w);
  console.log(`recorded trader state for ${w.slice(0, 4)}...${w.slice(-4)}`);
}
console.log(`fixtures written to ${PHOENIX_FIXTURES_DIR}`);
