/**
 * Builds UNSIGNED Phoenix transactions live and runs read-only simulations. Never signs, never sends.
 *
 *   npm run phoenix:build-check -- [<registered wallet to simulate against>]
 *
 * 1. A throwaway, unfunded keypair (generated here, never funded, private key discarded): order,
 *    reduce-only close, deposit and registration are built; simulation is expected to fail with
 *    AccountNotFound because the fee payer does not exist on chain.
 * 2. Optionally a registered Phoenix wallet's public address: a tiny order and a reduce-only close
 *    are built for it and simulated (sigVerify off). Nothing is signed; the wallet is not touched.
 */
import { generateKeyPairSigner } from '@solana/kit';
import { config } from '../src/config.js';
import { PhoenixAdapter } from '../src/perps/phoenix/adapter.js';
import { RpcSolanaReader } from '../src/perps/phoenix/chain.js';
import { PhoenixClient } from '../src/perps/phoenix/client.js';
import { PhoenixTxBuilder } from '../src/perps/phoenix/tx.js';
import { PHOENIX_FIXTURES_DIR } from '../src/services.js';

if (!config.solanaRpcUrl) throw new Error('Set HELIUS_RPC_URL (read-only use: blockhash and simulation)');
const reader = new RpcSolanaReader(config.solanaRpcUrl);
const builder = new PhoenixTxBuilder(reader);
const client = new PhoenixClient({ mode: 'live', fixturesDir: PHOENIX_FIXTURES_DIR });
const phoenix = new PhoenixAdapter(client, () => new Date(), builder);

const show = (label: string, signers: string[], sim: { ok: boolean; err: unknown; units_consumed: number | null; logs: string[] }) => {
  const last = sim.logs.filter((l) => l.startsWith('Program log:')).slice(-1)[0] ?? '';
  console.log(`  ${label.padEnd(30)} signers ${signers.length}  simulate ok=${sim.ok} err=${JSON.stringify(sim.err)} CU=${sim.units_consumed ?? '-'} ${last.slice(0, 120)}`);
};

const throwaway = (await generateKeyPairSigner()).address;
console.log(`throwaway unfunded wallet ${throwaway}`);
const builds: Array<[string, () => ReturnType<PhoenixTxBuilder['deposit']>]> = [
  ['market buy 0.01 SOL', () => builder.marketOrder({ authority: throwaway, symbol: 'SOL', side: 'long', baseUnits: '0.01' })],
  ['reduce-only sell 0.01 SOL', () => builder.marketOrder({ authority: throwaway, symbol: 'SOL', side: 'short', baseUnits: '0.01', reduceOnly: true })],
  ['deposit 1 USDC', () => builder.deposit(throwaway, 1_000_000n)],
  ['register (no referral)', () => builder.register(throwaway)],
];
for (const [label, build] of builds) {
  const t = await build();
  if (t.signers[0] !== throwaway) throw new Error(`${label}: fee payer is not the wallet`);
  show(label, t.signers, await builder.simulate(t));
}

const wallet = process.argv[2];
if (wallet) {
  console.log(`\nregistered wallet ${wallet.slice(0, 4)}...${wallet.slice(-4)} (simulation only)`);
  const st = await phoenix.accountState(wallet);
  console.log(`  registered=${st.registered} state=${st.state} free collateral $${st.freeCollateralUsd.toFixed(2)}`);
  const q = await phoenix.quoteOrder({ wallet, market: 'SOL', side: 'long', collateralUsd: 1, leverage: 2 });
  console.log(`  quote: ${q.sizeBase} SOL, notional $${q.notionalUsd.toFixed(2)}, collateral $${q.collateralUsd.toFixed(2)}, fee $${q.feesUsd.toFixed(4)}`);
  const o = await builder.marketOrder({
    authority: wallet,
    symbol: 'SOL',
    side: 'long',
    baseUnits: q.sizeBase.toFixed(2),
    priceLimitUsd: (q.estFillPrice * 1.01).toFixed(4),
  });
  show(`market buy ${q.sizeBase.toFixed(2)} SOL`, o.signers, await builder.simulate(o));
  const p = (await phoenix.getPositions(wallet)).find((x) => x.id.startsWith('phoenix:0:'));
  if (p) {
    const c = await phoenix.buildCloseTx(wallet, p.market, 100, p.id);
    show(`reduce-only close ${p.market} (${p.side})`, c.signers, c.simulation);
  }
}
process.exit(0);
