/**
 * Records real Phoenix public API responses into backend/fixtures/phoenix so tests and offline
 * mode run with no network. Read-only GET requests; no keys are needed.
 *
 *   npm run fixtures:record:phoenix -- <wallet> [<wallet> ...]
 *
 * Wallet arguments record that wallet's trader state (positions, collateral, margin).
 */
import { ASSETS } from '../src/market/assets.js';
import { PhoenixClient } from '../src/perps/phoenix/client.js';
import { PHOENIX_FIXTURES_DIR } from '../src/services.js';

const wallets = process.argv.slice(2);
const client = new PhoenixClient({ mode: 'live', fixturesDir: PHOENIX_FIXTURES_DIR, record: true });

await client.exchangeStatus();
await client.markets();
for (const a of ASSETS) {
  await client.marketStats(a.symbol);
  await client.fundingRates(a.symbol, Date.now() - 30 * 86400_000);
  console.log(`recorded ${a.symbol}`);
}
for (const w of wallets) {
  await client.traderState(w);
  console.log(`recorded trader state for ${w.slice(0, 4)}...${w.slice(-4)}`);
}
console.log(`fixtures written to ${PHOENIX_FIXTURES_DIR}`);
