/**
 * Builds Phoenix's registration and a small deposit for one wallet and simulates them read-only.
 * Nothing is signed or sent.
 *
 *   npx tsx scripts/phoenix-register-check.ts <wallet> [deposit usd]
 */
import { config } from '../src/config.js';
import { RpcSolanaReader } from '../src/perps/phoenix/chain.js';
import { PhoenixTxBuilder } from '../src/perps/phoenix/tx.js';

const wallet = process.argv[2];
if (!wallet) throw new Error('Pass a wallet address');
if (!config.solanaRpcUrl) throw new Error('Set HELIUS_RPC_URL (read-only use: blockhash and simulation)');
const builder = new PhoenixTxBuilder(new RpcSolanaReader(config.solanaRpcUrl));

const reg = await builder.register(wallet);
const sim = await builder.simulate(reg);
console.log(`register: signers ${reg.signers.length}, fee payer is wallet: ${reg.signers[0] === wallet}`);
console.log(`  simulate ok=${sim.ok} err=${JSON.stringify(sim.err)} CU=${sim.units_consumed ?? '-'}`);
for (const l of sim.logs.slice(-12)) console.log(`  ${l.slice(0, 160)}`);

const usd = Number(process.argv[3] ?? 1);
const dep = await builder.deposit(wallet, BigInt(Math.round(usd * 1_000_000)));
const dsim = await builder.simulate(dep);
console.log(`deposit $${usd}: simulate ok=${dsim.ok} err=${JSON.stringify(dsim.err)} (expected to fail until the wallet is registered)`);
for (const l of dsim.logs.slice(-4)) console.log(`  ${l.slice(0, 160)}`);
