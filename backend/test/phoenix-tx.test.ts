/**
 * Phoenix transaction building, offline. The Rise SDK's one HTTP read (the exchange snapshot)
 * and Phoenix's register builder are served from recorded fixtures through a fetch stub that
 * refuses every other URL; the Solana RPC is a fake reader. Nothing here signs or sends.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getTransactionDecoder } from '@solana/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from '../src/api/app.js';
import { base58Decode, base58Encode } from '../src/auth/base58.js';
import { config } from '../src/config.js';
import { PhoenixAdapter } from '../src/perps/phoenix/adapter.js';
import type { ChainTx, SolanaReader } from '../src/perps/phoenix/chain.js';
import { PhoenixClient } from '../src/perps/phoenix/client.js';
import { PHOENIX_PROGRAM, PhoenixTxBuilder } from '../src/perps/phoenix/tx.js';
import { PHOENIX_FIXTURES_DIR, buildServices, type Services } from '../src/services.js';

const RECORDED_AT = new Date('2026-12-04T00:45:20Z');
const ACTIVE = 'DuyJffWSmNtaauW2UDiULLUeT1J57UQWphUoZCwvvDdm';
const EMPTY = '3jay2ZmjfQPP9ifSeM9EDh7uTqjuTKoSP5myxu4tDYbZ';
const REGISTER_FIXTURE = JSON.parse(readFileSync(path.join(PHOENIX_FIXTURES_DIR, 'v1_exchange_build-register-ixs.json'), 'utf8'));
const SNAPSHOT_FIXTURE = JSON.parse(readFileSync(path.join(PHOENIX_FIXTURES_DIR, 'v1_exchange_snapshot.json'), 'utf8'));
const BLOCKHASH = base58Encode(new Uint8Array(32).fill(7));

/** Fake read-only RPC: fixed blockhash, every simulation succeeds, transactions from a map. */
class FakeReader implements SolanaReader {
  txs = new Map<string, ChainTx>();
  simulated: string[] = [];
  async latestBlockhash() {
    return { blockhash: BLOCKHASH, lastValidBlockHeight: 1000n };
  }
  async simulate(b64: string) {
    this.simulated.push(b64);
    return { ok: true, err: null, logs: ['Program log: simulated'], units_consumed: 300_000 };
  }
  async signatureState(sig: string) {
    return { state: this.txs.has(sig) ? ('confirmed' as const) : ('not_found' as const), err: null };
  }
  async getTransaction(sig: string) {
    return this.txs.get(sig) ?? null;
  }
}

const fetchCalls: string[] = [];
beforeAll(() => {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    fetchCalls.push(`${method} ${url}`);
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/v1/exchange/snapshot')) return reply(SNAPSHOT_FIXTURE.body);
    if (url.endsWith('/v1/exchange/build-register-ixs') && method === 'POST') return reply(REGISTER_FIXTURE.body);
    throw new Error(`offline test: unexpected fetch ${method} ${url}`);
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** Decode a built wire transaction: signer slots and the static account keys. */
function decode(b64: string) {
  const tx = getTransactionDecoder().decode(Buffer.from(b64, 'base64'));
  const signers = Object.entries(tx.signatures);
  return { signers: signers.map(([k]) => k), allEmpty: signers.every(([, v]) => v === null), messageBytes: tx.messageBytes };
}

describe('PhoenixTxBuilder (unsigned, offline)', () => {
  const reader = new FakeReader();
  const builder = new PhoenixTxBuilder(reader);

  it('builds a market order with the wallet as fee payer and only signer, signatures empty', async () => {
    const built = await builder.marketOrder({ authority: ACTIVE, symbol: 'SOL', side: 'long', baseUnits: '0.01', priceLimitUsd: '200' });
    const d = decode(built.transaction);
    expect(d.signers).toEqual([ACTIVE]);
    expect(built.signers).toEqual([ACTIVE]);
    expect(d.allEmpty).toBe(true);
    expect(built.blockhash).toBe(BLOCKHASH);
    expect(built.phoenixIxData).toHaveLength(1);
  });

  it('builds a reduce-only close whose Phoenix instruction differs from the plain order', async () => {
    const open = await builder.marketOrder({ authority: ACTIVE, symbol: 'SOL', side: 'short', baseUnits: '0.01' });
    const close = await builder.marketOrder({ authority: ACTIVE, symbol: 'SOL', side: 'short', baseUnits: '0.01', reduceOnly: true });
    expect(close.phoenixIxData[0]).not.toBe(open.phoenixIxData[0]);
    expect(decode(close.transaction).signers).toEqual([ACTIVE]);
  });

  it('builds a USDC deposit signed only by the wallet', async () => {
    const built = await builder.deposit(ACTIVE, 5_000_000n);
    expect(decode(built.transaction).signers).toEqual([ACTIVE]);
    expect(built.phoenixIxData.length).toBeGreaterThanOrEqual(1);
  });

  it("builds registration with the wallet as fee payer; Phoenix's onboarder is the only other signer", async () => {
    const wallet = REGISTER_FIXTURE.request.params.traderAuthority as string;
    const built = await builder.register(wallet);
    expect(built.signers[0]).toBe(wallet);
    expect(built.signers).toHaveLength(2);
    expect(decode(built.transaction).allEmpty).toBe(true);
  });
});

describe('PhoenixAdapter building rules (offline)', () => {
  const reader = new FakeReader();
  const client = new PhoenixClient({ mode: 'fixture', fixturesDir: PHOENIX_FIXTURES_DIR });
  const phoenix = new PhoenixAdapter(client, () => RECORDED_AT, new PhoenixTxBuilder(reader), { maxNotionalUsd: 50, maxDepositUsd: 25, defaultSlippagePct: 1 });

  it('quotes with size rounded down to the lot, notional and collateral', async () => {
    const q = await phoenix.quoteOrder({ wallet: ACTIVE, market: 'SOL', side: 'long', collateralUsd: 2, leverage: 5 });
    expect(q.sizeBase * 100).toBeCloseTo(Math.round(q.sizeBase * 100), 9); // SOL lots are 0.01
    expect(q.notionalUsd).toBeLessThanOrEqual(10);
    expect(q.notionalUsd).toBeCloseTo(q.sizeBase * q.estFillPrice, 9);
    expect(q.collateralUsd).toBeCloseTo(q.notionalUsd / 5, 9);
  });

  it('builds an order: mainnet, not simulated, amounts in the description, simulation attached', async () => {
    const tx = await phoenix.buildOrderTx({ wallet: ACTIVE, market: 'SOL', side: 'long', collateralUsd: 2, leverage: 3 });
    expect(tx).toMatchObject({ simulated: false, network: 'solana-mainnet', adapter: 'phoenix', signers: [ACTIVE] });
    expect(tx.description).toMatch(/REAL FUNDS/);
    expect(tx.description).toMatch(/notional/);
    expect(tx.simulation.ok).toBe(true);
    expect(tx.details).toMatchObject({ kind: 'open', market: 'SOL', side: 'long', subaccount: 0 });
  });

  it('enforces the notional cap, the minimum lot and registration', async () => {
    await expect(phoenix.buildOrderTx({ wallet: ACTIVE, market: 'SOL', side: 'long', collateralUsd: 20, leverage: 5 })).rejects.toMatchObject({ code: 'above_size_cap' });
    await expect(phoenix.buildOrderTx({ wallet: ACTIVE, market: 'BTC', side: 'long', collateralUsd: 1, leverage: 1 })).rejects.toMatchObject({ code: 'below_min_size' });
    await expect(phoenix.buildOrderTx({ wallet: EMPTY, market: 'SOL', side: 'long', collateralUsd: 2, leverage: 2 })).rejects.toMatchObject({ code: 'not_registered' });
    await expect(phoenix.buildDepositTx(ACTIVE, 100)).rejects.toMatchObject({ code: 'above_size_cap' });
    await expect(phoenix.buildRegisterTx(ACTIVE)).rejects.toMatchObject({ code: 'already_registered' });
  });

  it('closes a recorded position reduce-only on the opposite side, all lots at 100%', async () => {
    const tx = await phoenix.buildCloseTx(ACTIVE, 'SOL', 100, 'phoenix:0:SOL');
    expect(tx.details).toMatchObject({ kind: 'close', side: 'short', position_side: 'long', base_lots: 7, position_id: 'phoenix:0:SOL' });
    const half = await phoenix.buildCloseTx(ACTIVE, 'SOL', 50, 'phoenix:0:SOL');
    expect(half.details).toMatchObject({ kind: 'reduce', base_lots: 3 });
  });

  it('is off without a builder (offline without an RPC)', async () => {
    const readOnly = new PhoenixAdapter(client, () => RECORDED_AT);
    expect(readOnly.buildingEnabled).toBe(false);
    await expect(readOnly.buildOrderTx({ wallet: ACTIVE, market: 'SOL', side: 'long', collateralUsd: 2, leverage: 2 })).rejects.toThrow(/needs a Solana RPC/);
  });
});

describe('PERP_ADAPTER=phoenix through the API (offline, fake RPC)', () => {
  let services: Services;
  let app: App;
  let token = '';
  let wallet = '';
  let tmp = '';
  const reader = new FakeReader();

  const call = async (method: string, p: string, body?: unknown) => {
    const r = await app.request(p, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  /** A transaction as the wallet would have sent it: same Phoenix instruction, fee payer = wallet. */
  const landed = (sig: string, ixData: string[], opts: Partial<ChainTx> = {}): ChainTx => ({
    signature: sig,
    slot: 123,
    block_time: RECORDED_AT.toISOString(),
    err: null,
    fee_payer: wallet,
    account_keys: [wallet, PHOENIX_PROGRAM],
    instructions: [{ program: 'ComputeBudget111111111111111111111111111111', data: '3' }, ...ixData.map((data) => ({ program: PHOENIX_PROGRAM, data }))],
    logs: [],
    ...opts,
  });
  const fakeSig = (n: number) => base58Encode(new Uint8Array(64).fill(n));

  beforeAll(async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    wallet = base58Encode(Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'));
    // Fixtures plus a trader state for this throwaway wallet (the recorded active account's state).
    tmp = mkdtempSync(path.join(tmpdir(), 'sine-phoenix-'));
    cpSync(PHOENIX_FIXTURES_DIR, tmp, { recursive: true });
    const state = JSON.parse(readFileSync(path.join(tmp, `v1_trader_state_${ACTIVE}__traderPdaIndex-0.json`), 'utf8'));
    state.body.authority = wallet;
    writeFileSync(path.join(tmp, `v1_trader_state_${wallet}__traderPdaIndex-0.json`), JSON.stringify(state));

    services = await buildServices(
      { ...config, offline: true, pgliteDir: 'memory', perpAdapter: 'phoenix', phoenixMaxNotionalUsd: 50, phoenixMaxDepositUsd: 25 },
      { now: () => RECORDED_AT, solana: reader, phoenixFixturesDir: tmp },
    );
    app = createApp(services);
    const n = (await call('POST', '/auth/nonce', { wallet })).body;
    const v = await call('POST', '/auth/verify', { wallet, nonce: n.nonce, signature: base58Encode(sign(null, Buffer.from(n.message), privateKey)) });
    token = v.body.token;
  }, 60_000);
  afterAll(async () => {
    await services?.close();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it('quote carries notional and collateral; build returns an unsigned mainnet tx for the wallet', async () => {
    const q = await call('POST', '/orders/quote', { market: 'SOL', side: 'long', collateral_usd: 2, leverage: 3 });
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({ adapter: 'phoenix', simulated: false });
    expect(q.body.notional_usd).toBeGreaterThan(0);
    expect(q.body.collateral_usd).toBeCloseTo(q.body.notional_usd / 3, 9);

    const b = await call('POST', '/orders/build', { market: 'SOL', side: 'long', collateral_usd: 2, leverage: 3 });
    expect(b.status).toBe(200);
    expect(b.body.transaction).toMatchObject({ simulated: false, network: 'solana-mainnet', signers: [wallet] });
    expect(b.body.transaction.simulation.ok).toBe(true);
    expect(decode(b.body.transaction.transaction).allEmpty).toBe(true);
  });

  it('confirm reads the reported signature from chain: pending, then confirmed with a decisions row', async () => {
    const b = await call('POST', '/orders/build', { market: 'SOL', side: 'long', collateral_usd: 2, leverage: 3 });
    const ref = b.body.reference;
    expect((await call('POST', '/tx/confirm', { reference: ref })).body.error.code).toBe('signature_required');

    const sig = fakeSig(1);
    const pending = await call('POST', '/tx/confirm', { reference: ref, signature: sig });
    expect(pending.body).toMatchObject({ status: 'pending', adapter: 'phoenix', decision_id: null });

    const pendingRow = await services.db.query<{ request: any }>(`select request from pending_txs where id = $1`, [ref]);
    reader.txs.set(sig, landed(sig, pendingRow.rows[0]!.request.phoenix_ix_data));
    const ok = await call('POST', '/tx/confirm', { reference: ref, signature: sig });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'confirmed', simulated: false, kind: 'open', chain: { signature: sig, slot: 123 } });
    expect(ok.body.decision_id).toBeTruthy();
    const d = await services.db.query<{ action: string; context: any }>(`select action, context from decisions where id = $1`, [ok.body.decision_id]);
    expect(d.rows[0]).toMatchObject({ action: 'open', context: { adapter: 'phoenix', signature: sig } });
    // Idempotent.
    expect((await call('POST', '/tx/confirm', { reference: ref, signature: sig })).body.decision_id).toBe(ok.body.decision_id);
  });

  it("rejects a signature whose transaction is not this wallet's or lacks the built instruction", async () => {
    const b = await call('POST', '/orders/build', { market: 'SOL', side: 'short', collateral_usd: 2, leverage: 3 });
    const other = fakeSig(2);
    reader.txs.set(other, landed(other, ['abc']));
    expect((await call('POST', '/tx/confirm', { reference: b.body.reference, signature: other })).body.error.code).toBe('signature_mismatch');
    const notMine = fakeSig(3);
    const row = await services.db.query<{ request: any }>(`select request from pending_txs where id = $1`, [b.body.reference]);
    reader.txs.set(notMine, landed(notMine, row.rows[0]!.request.phoenix_ix_data, { fee_payer: ACTIVE }));
    expect((await call('POST', '/tx/confirm', { reference: b.body.reference, signature: notMine })).body.error.code).toBe('signature_mismatch');
  });

  it('records a failed transaction without a decisions row', async () => {
    const b = await call('POST', '/orders/build', { market: 'ETH', side: 'long', collateral_usd: 2, leverage: 3 });
    const sig = fakeSig(4);
    const row = await services.db.query<{ request: any }>(`select request from pending_txs where id = $1`, [b.body.reference]);
    reader.txs.set(sig, landed(sig, row.rows[0]!.request.phoenix_ix_data, { err: { InstructionError: [2, { Custom: 1 }] } }));
    const r = await call('POST', '/tx/confirm', { reference: b.body.reference, signature: sig });
    expect(r.body).toMatchObject({ status: 'failed', decision_id: null });
  });

  it('builds a close for a venue position by its id, and deposits and registration via /venue', async () => {
    const pos = await call('GET', '/positions');
    expect(pos.body.adapter).toBe('phoenix');
    const sol = pos.body.positions.find((p: any) => p.id === 'phoenix:0:SOL');
    const c = await call('POST', `/positions/${encodeURIComponent(sol.id)}/close/build`, { pct: 100 });
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ kind: 'close', position: { id: 'phoenix:0:SOL' }, transaction: { signers: [wallet], network: 'solana-mainnet' } });

    const dep = await call('POST', '/venue/deposit/build', { amount_usd: 5 });
    expect(dep.status).toBe(200);
    expect(dep.body).toMatchObject({ submit_to: null, details: { kind: 'deposit', amount_native: '5000000' }, transaction: { signers: [wallet] } });
    expect((await call('POST', '/venue/deposit/build', { amount_usd: 500 })).body.error.code).toBe('above_size_cap');
    expect((await call('POST', '/venue/register/build')).body.error.code).toBe('already_registered');

    const acct = await call('GET', '/venue/account');
    expect(acct.body).toMatchObject({ registered: true, building_enabled: true });
  });

  it('reads a reported signature with GET /venue/tx/{signature}', async () => {
    const sig = fakeSig(5);
    reader.txs.set(sig, landed(sig, ['x']));
    expect((await call('GET', `/venue/tx/${sig}`)).body).toMatchObject({ status: 'confirmed', fee_payer_is_wallet: true });
    expect((await call('GET', `/venue/tx/${fakeSig(6)}`)).body.status).toBe('not_found');
    expect((await call('GET', '/venue/tx/nope')).status).toBe(400);
  });

  it('made no network call other than the recorded Phoenix snapshot and register builder', () => {
    for (const c of fetchCalls) expect(c).toMatch(/\/v1\/exchange\/(snapshot|build-register-ixs)$/);
    expect(base58Decode(fakeSig(1))).toHaveLength(64);
  });
});
