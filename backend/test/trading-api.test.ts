import { generateKeyPairSync, sign } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { base58Encode } from '../src/auth/base58.js';
import { PAPER_TX_PREFIX } from '../src/perps/paper/adapter.js';
import { Harness } from '../src/sim/harness.js';

let h: Harness;

beforeAll(async () => {
  h = await new Harness('2026-12-01T12:00:00.000Z').init({
    SOL: { price: 100, dailyStdevPct: 5 },
    BTC: { price: 50_000, dailyStdevPct: 3 },
    ETH: { price: 2_000, dailyStdevPct: 4 },
  });
  await h.signIn();
}, 60_000);
afterAll(async () => h?.shutdown());

describe('wallet sign-in', () => {
  const keypair = () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    return { wallet: base58Encode(Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')), privateKey };
  };
  const anon = (method: string, path: string, body?: unknown) =>
    Promise.resolve(h.app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).then(async (r: Response) => ({ status: r.status, body: (await r.json()) as any }));

  it('issues a nonce message that names the wallet and says it is not a transaction', async () => {
    const { wallet } = keypair();
    const r = await anon('POST', '/auth/nonce', { wallet });
    expect(r.status).toBe(200);
    expect(r.body.message).toContain(wallet);
    expect(r.body.message).toContain(`Nonce: ${r.body.nonce}`);
    expect(r.body.message).toMatch(/not a transaction/);
  });

  it('accepts a base64 signature, rejects a wrong signer and a reused nonce', async () => {
    const a = keypair();
    const b = keypair();
    const n1 = (await anon('POST', '/auth/nonce', { wallet: a.wallet })).body;
    const badSig = base58Encode(sign(null, Buffer.from(n1.message), b.privateKey));
    expect((await anon('POST', '/auth/verify', { wallet: a.wallet, nonce: n1.nonce, signature: badSig })).status).toBe(401);
    // The nonce was consumed by the failed attempt.
    const goodSig = sign(null, Buffer.from(n1.message), a.privateKey).toString('base64');
    expect((await anon('POST', '/auth/verify', { wallet: a.wallet, nonce: n1.nonce, signature: goodSig })).body.error.code).toBe('invalid_nonce');
    const n2 = (await anon('POST', '/auth/nonce', { wallet: a.wallet })).body;
    const ok = await anon('POST', '/auth/verify', { wallet: a.wallet, nonce: n2.nonce, signature: sign(null, Buffer.from(n2.message), a.privateKey).toString('base64') });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ token_type: 'Bearer', new_user: true, user: { wallet: a.wallet } });
  });

  it('rejects an invalid wallet and requests without a token', async () => {
    expect((await anon('POST', '/auth/nonce', { wallet: '0OIl'.repeat(10) })).status).toBe(400);
    expect((await anon('GET', '/positions')).status).toBe(401);
    expect((await anon('GET', '/settings')).body.error.code).toBe('unauthorized');
  });
});

describe('paper trading through the API', () => {
  let positionId = '';

  it('quotes an order with size, fees, liquidation price and margin health', async () => {
    const r = await h.call('POST', '/orders/quote', { market: 'SOL', side: 'long', collateral_usd: 100, leverage: 5 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ adapter: 'paper', simulated: true, market: 'SOL', notional_usd: 500, collateral_usd: 100 });
    expect(r.body.est_fill_price).toBeCloseTo(100.02, 6);
    expect(r.body.fee_usd).toBeCloseTo(0.25, 6);
    expect(r.body.liquidation_price).toBeCloseTo(82.07, 2);
    expect(r.body.margin_health).toBeGreaterThan(0.8);
  });

  it('rejects bad orders with a code', async () => {
    expect((await h.call('POST', '/orders/quote', { market: 'SOL', side: 'long', collateral_usd: 100, leverage: 50 })).body.error.code).toBe('leverage_out_of_range');
    expect((await h.call('POST', '/orders/build', { market: 'SOL', side: 'long', collateral_usd: 1_000_000, leverage: 2 })).body.error.code).toBe('insufficient_balance');
    expect((await h.call('POST', '/orders/quote', { market: 'SHIB', side: 'long', collateral_usd: 10, leverage: 2 })).body.error.code).toBe('unknown_market');
  });

  it('builds a clearly marked simulated transaction and confirms it without a chain call', async () => {
    const b = await h.call('POST', '/orders/build', { market: 'SOL', side: 'long', collateral_usd: 100, leverage: 5 });
    expect(b.status).toBe(200);
    expect(b.body.kind).toBe('open');
    expect(b.body.transaction).toMatchObject({ simulated: true, network: 'paper', adapter: 'paper' });
    expect(b.body.transaction.transaction.startsWith(PAPER_TX_PREFIX)).toBe(true);
    const payload = JSON.parse(Buffer.from(b.body.transaction.transaction.slice(PAPER_TX_PREFIX.length), 'base64').toString());
    expect(payload).toMatchObject({ simulated: true, reference: b.body.reference });
    const c = await h.call('POST', '/tx/confirm', { reference: b.body.reference });
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ status: 'confirmed', simulated: true, kind: 'open' });
    positionId = c.body.position_id;
    // Confirming twice returns the same result.
    expect((await h.call('POST', '/tx/confirm', { reference: b.body.reference })).body.decision_id).toBe(c.body.decision_id);
  });

  it('lists positions with liquidation price and margin health, and the portfolio', async () => {
    h.feed.set('SOL', { price: 110 });
    const list = await h.call('GET', '/positions');
    expect(list.body.positions).toHaveLength(1);
    const p = list.body.positions[0];
    expect(p).toMatchObject({ id: positionId, status: 'open', market: 'SOL', side: 'long', has_thesis: false });
    expect(p.unrealized_pnl_usd).toBeCloseTo(4.999 * 9.98, 1);
    expect(p.liquidation_price).toBeCloseTo(82.07, 1);
    expect(p.liquidation_distance_pct).toBeGreaterThan(20);
    expect(p.margin_health).toBeGreaterThan(0.9);
    expect((await h.call('GET', `/positions/${positionId}`)).body.id).toBe(positionId);
    const pf = await h.call('GET', '/portfolio');
    expect(pf.body.account.starting_balance_usd).toBe(10_000);
    expect(pf.body.account.cash_balance_usd).toBeCloseTo(10_000 - 100 - 0.25, 6);
    expect(pf.body.account.margin_used_usd).toBeCloseTo(100, 6);
    expect(pf.body.account.available_to_trade_usd).toBe(pf.body.account.cash_balance_usd);
    expect(pf.body.account.equity_usd).toBeCloseTo(10_000 - 0.25 + p.unrealized_pnl_usd, 4);
    expect(pf.body.open_positions).toBe(1);
  });

  it('adds to the position, refuses the opposite side, and reduces', async () => {
    const add = await h.call('POST', '/orders/build', { market: 'SOL', side: 'long', collateral_usd: 50, leverage: 2 });
    expect(add.body.kind).toBe('add');
    await h.call('POST', '/tx/confirm', { reference: add.body.reference });
    const p = (await h.call('GET', `/positions/${positionId}`)).body;
    expect(p.collateral_usd).toBeCloseTo(150, 6);
    expect(p.entry_price).toBeGreaterThan(100.02);
    expect((await h.call('POST', '/orders/build', { market: 'SOL', side: 'short', collateral_usd: 50, leverage: 2 })).body.error.code).toBe('opposite_position_open');
    const red = await h.call('POST', `/positions/${positionId}/close/build`, { pct: 50 });
    expect(red.body.kind).toBe('reduce');
    const c = await h.call('POST', '/tx/confirm', { reference: red.body.reference });
    expect(c.body.realized_pnl_usd).toBeGreaterThan(0);
    expect((await h.call('GET', `/positions/${positionId}`)).body.collateral_usd).toBeCloseTo(75, 6);
  });

  it('captures a thesis: none at first, a draft that saves nothing, then a confirmed PUT', async () => {
    expect((await h.call('GET', `/positions/${positionId}/thesis`)).body).toEqual({ position_id: positionId, thesis: null });
    const d = await h.call('POST', `/positions/${positionId}/thesis/draft`, {
      text: 'Holding for 2 weeks into the Firedancer launch, target 140. Wrong if it loses 90 or funding above 0.05%.',
    });
    expect(d.status).toBe(200);
    expect(d.body.saved).toBe(false);
    expect(d.body.draft.horizon).toEqual({ days: 14 });
    expect(d.body.draft.target).toBe(140);
    expect(d.body.draft.invalidations.map((i: any) => i.type)).toEqual(['price_level', 'funding_above']);
    expect((await h.call('GET', `/positions/${positionId}/thesis`)).body.thesis).toBeNull();
    const put = await h.call('PUT', `/positions/${positionId}/thesis`, {
      reasoning: d.body.draft.reasoning,
      horizon: d.body.draft.horizon,
      target: d.body.draft.target,
      invalidations: [
        ...d.body.draft.invalidations.map((i: any) => ({ type: i.type, params: i.params })),
        { type: 'time_elapsed', params: { hours: 72 } },
        { type: 'oi_drop', params: { pct: 15, window: '24h' } },
        { type: 'custom_text', params: { text: 'Launch slips again' } },
      ],
    });
    expect(put.status).toBe(200);
    expect(put.body.invalidations).toHaveLength(5);
    expect(put.body.invalidations.find((i: any) => i.type === 'custom_text').evaluated).toBe(false);
    expect(put.body.horizon_ends_at).toBeTruthy();
    const got = (await h.call('GET', `/positions/${positionId}/thesis`)).body.thesis;
    expect(got.reasoning).toMatch(/Firedancer/);
    expect((await h.call('GET', `/positions/${positionId}`)).body).toMatchObject({ has_thesis: true, horizon_class: 'medium' });
    expect((await h.call('PUT', `/positions/${positionId}/thesis`, { reasoning: 'x', invalidations: [{ type: 'price_level', params: { price: -1 } }] })).status).toBe(400);
  });

  it('records one decision per open, add, reduce and close, with followed_plan on closes', async () => {
    const c = await h.close(positionId);
    expect(c.body.kind).toBe('close');
    const { rows } = await h.services.db.query<{ action: string; followed_plan: boolean | null }>(
      `select action, followed_plan from decisions where position_id = $1 order by created_at, action`,
      [positionId],
    );
    expect(rows.map((r) => r.action).sort()).toEqual(['add', 'close', 'open', 'reduce']);
    // Thesis saved, no invalidation hit, horizon not reached, target 140 not reached: not the plan.
    expect(rows.find((r) => r.action === 'close')!.followed_plan).toBe(false);
    expect((await h.call('GET', '/positions?status=closed')).body.positions[0]).toMatchObject({ id: positionId, status: 'closed', close_reason: 'user' });
    expect((await h.call('GET', '/positions')).body.positions).toHaveLength(0);
  });

  it('accrues funding on open paper positions', async () => {
    const o = await h.trade('ETH', 'long', 100, 4);
    h.feed.set('ETH', { fundingRatePctPerHour: 0.01 });
    h.clock.advanceMinutes(600);
    const p = (await h.call('GET', `/positions/${o.position_id}`)).body;
    // 400 notional * 0.01% * 10h = 0.4 USD paid by the long (at a fill a hair above mark)
    expect(p.funding_paid_usd).toBeCloseTo(0.4 * (2000 / 2000.4), 3);
    h.feed.set('ETH', { fundingRatePctPerHour: 0 });
    await h.close(o.position_id);
  });
});

describe('settings', () => {
  it('returns defaults with every trigger threshold and accepts partial updates', async () => {
    const s = (await h.call('GET', '/settings')).body;
    expect(s).toMatchObject({ agent_enabled: true, checkins_enabled: true, notify_level: 'important', quiet_hours: null });
    expect(s.triggers.liq_distance).toMatchObject({ enabled: true, warn_pct: 15, critical_pct: 7 });
    expect(s.triggers.funding_extreme.percentile).toBe(90);
    const u = await h.call('PUT', '/settings', { notify_level: 'critical', triggers: { liq_distance: { warn_pct: 20 } }, quiet_hours: { start: '22:00', end: '07:00', tz: 'Europe/London' } });
    expect(u.status).toBe(200);
    expect(u.body.triggers.liq_distance).toMatchObject({ warn_pct: 20, critical_pct: 7, enabled: true });
    expect(u.body.notify_level).toBe('critical');
    expect((await h.call('PUT', '/settings', { quiet_hours: { start: '22:00', end: '07:00', tz: 'Mars/Olympus' } })).status).toBe(400);
    expect((await h.call('PUT', '/settings', { triggers: { liq_distance: { critical_pct: 30 } } })).status).toBe(400);
    await h.call('PUT', '/settings', { notify_level: 'important', quiet_hours: null, triggers: { liq_distance: { warn_pct: 15 } } });
  });
});

describe('isolation between wallets', () => {
  it("another wallet cannot see or touch this wallet's positions", async () => {
    {
      // Same database and app as h, signed in as a second wallet.
      const second = Object.create(h) as Harness;
      second.token = '';
      await second.signIn();
      const mine = await h.trade('SOL', 'long', 20, 2);
      expect((await second.call('GET', `/positions/${mine.position_id}`)).status).toBe(404);
      expect((await second.call('GET', `/positions/${mine.position_id}/thesis`)).status).toBe(404);
      expect((await second.call('POST', `/positions/${mine.position_id}/close/build`, {})).status).toBe(404);
      expect((await second.call('GET', '/positions')).body.positions).toHaveLength(0);
      const theirBuild = await h.call('POST', '/orders/build', { market: 'BTC', side: 'long', collateral_usd: 10, leverage: 2 });
      expect((await second.call('POST', '/tx/confirm', { reference: theirBuild.body.reference })).status).toBe(404);
    }
  });
});

describe('triggers endpoint and API contract', () => {
  it('lists fired triggers for the user', async () => {
    const r = await h.call('GET', '/triggers?limit=10');
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.triggers)).toBe(true);
  });

  it('documents every milestone 2 route in the OpenAPI spec with bearer auth', async () => {
    const spec = (await h.call('GET', '/openapi.json')).body;
    for (const p of [
      '/auth/nonce', '/auth/verify', '/orders/quote', '/orders/build', '/positions/{id}/close/build', '/tx/confirm',
      '/positions', '/positions/{id}', '/portfolio', '/positions/{id}/thesis', '/positions/{id}/thesis/draft', '/settings', '/triggers', '/venue/account',
    ]) expect(Object.keys(spec.paths)).toContain(p);
    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(spec.paths['/portfolio'].get.security).toEqual([{ bearerAuth: [] }]);
  });
});
