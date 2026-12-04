/**
 * Runs the Phoenix adapter's read calls once, live, and prints a summary. Read-only.
 *
 *   npm run phoenix:read -- [<wallet>]
 */
import { ASSETS } from '../src/market/assets.js';
import { PhoenixAdapter } from '../src/perps/phoenix/adapter.js';
import { PhoenixClient } from '../src/perps/phoenix/client.js';
import { PHOENIX_FIXTURES_DIR } from '../src/services.js';

const wallet = process.argv[2];
const offline = process.env.OFFLINE === '1';
const client = new PhoenixClient({ mode: offline ? 'fixture' : 'live', fixturesDir: PHOENIX_FIXTURES_DIR });
const phoenix = new PhoenixAdapter(client);

console.log(`mode: ${client.mode}`);
console.log('exchange status:', await client.exchangeStatus());
console.log('\nlistMarkets():');
for (const m of await phoenix.listMarkets()) {
  console.log(
    `  ${m.symbol.padEnd(4)} mark $${m.markPrice}  max ${m.maxLeverage}x  taker ${(m.takerFee * 100).toFixed(3)}%  funding ${m.fundingRatePct}%/${m.fundingIntervalHours}h  OI $${Math.round(m.openInterestUsd ?? 0).toLocaleString('en-US')}`,
  );
}
console.log('\nvenueMarket() funding vs own 30-day history:');
for (const a of ASSETS) {
  const v = await phoenix.venueMarket(a.symbol);
  console.log(
    `  ${a.symbol.padEnd(4)} ${v.funding_rate_pct}%/h  8h ${v.funding_rate_8h_pct.toFixed(5)}%  annualized ${v.funding_rate_annualized_pct.toFixed(2)}%  percentile ${v.funding_percentile_30d?.toFixed(1) ?? 'n/a'} (${v.funding_history_samples} samples over ${v.funding_history_days} days)`,
  );
}
if (wallet) {
  const acct = await phoenix.getAccount(wallet);
  const positions = await phoenix.getPositions(wallet);
  console.log(`\ngetAccount(${wallet.slice(0, 4)}...${wallet.slice(-4)}):`, acct);
  console.log(`getPositions: ${positions.length} positions`);
  for (const p of positions.filter((x) => ['SOL', 'BTC', 'ETH'].includes(x.market)).concat(positions.filter((x) => x.liqPrice !== null).slice(0, 3))) {
    console.log(
      `  ${p.id} ${p.side} ${p.size} @ ${p.entryPrice} mark ${p.markPrice?.toFixed(4)} liq ${p.liqPrice ?? 'none'} health ${p.marginHealth?.toFixed(3)} tier ${p.riskTier}`,
    );
  }
}
console.log('\nbuildOrderTx():');
await phoenix
  .buildOrderTx({ wallet: wallet ?? '11111111111111111111111111111111', market: 'SOL', side: 'long', collateralUsd: 10, leverage: 2 })
  .catch((e: Error) => console.log(`  ${e.name}: ${e.message}`));
