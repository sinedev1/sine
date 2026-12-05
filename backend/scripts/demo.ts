/**
 * Walks the whole paper flow against a running service, the way the app would:
 *
 *   sign in -> open a SOL long -> draft and save a thesis -> replay a recorded dip ->
 *   alert in the feed -> portfolio with numbers hidden -> close check-in -> close -> recap
 *
 *   npm start            (in one terminal; paper adapter, demo routes on outside production)
 *   npm run demo [-- http://localhost:8787]
 *
 * It signs in with a throwaway ed25519 key generated here (never stored), so each run is a
 * fresh paper account. Nothing is signed or sent on any network: the paper adapter fills
 * orders in the database. Agent text comes from the model when the server runs with an
 * Anthropic key (LLM_MODE=live), from recordings with LLM_MODE=fixture, otherwise templates.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { base58Encode } from '../src/auth/base58.js';

const BASE = (process.argv[2] ?? process.env.DEMO_URL ?? 'http://localhost:8787').replace(/\/$/, '');
let token: string | null = null;

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return json;
}

const step = (n: number, title: string) => console.log(`\n[${n}] ${title}`);
const show = (label: string, v: unknown) => console.log(`    ${label}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const wrap = (t: string) => t.replace(/(.{1,96})(\s+|$)/g, '      $1\n').trimEnd();
const r2 = (x: unknown) => (typeof x === 'number' ? Number(x.toFixed(2)) : x);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const started = Date.now();
let positionId: string | null = null;
let closed = false;
let originalHide: string | null = null;

try {
  const health = await call('GET', '/health');
  console.log(`sine demo against ${BASE} (market data ${health.mode}, agent model: ${health.agent_model ? 'on' : 'off'})`);

  step(1, 'Sign in with a throwaway wallet');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const wallet = base58Encode(Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'));
  const nonce = await call('POST', '/auth/nonce', { wallet });
  const signature = base58Encode(sign(null, Buffer.from(nonce.message, 'utf8'), privateKey));
  token = (await call('POST', '/auth/verify', { wallet, nonce: nonce.nonce, signature })).token;
  show('wallet', wallet);
  const settings = await call('GET', '/settings');
  originalHide = settings.hide_pnl;

  step(2, 'Open a 3x SOL long with $100 on paper');
  await call('POST', '/demo/scenario', { scenario: 'reset', market: 'SOL' });
  const built = await call('POST', '/orders/build', { market: 'SOL', side: 'long', collateral_usd: 100, leverage: 3 });
  show('quote', `${built.quote.adapter}${built.quote.simulated ? ' (simulated)' : ''}: fill about ${r2(built.quote.est_fill_price)}, liquidation ${r2(built.quote.liquidation_price)}`);
  const opened = await call('POST', '/tx/confirm', { reference: built.reference });
  positionId = opened.position_id;
  const pos = await call('GET', `/positions/${positionId}`);
  show('position', `${pos.market} ${pos.side} ${pos.leverage}x at ${r2(pos.entry_price)}, liquidation ${r2(pos.liquidation_price)}`);

  step(3, 'Write the reason in plain words; the agent drafts a thesis; save it');
  const level = Math.round(pos.entry_price * 0.8 * 100) / 100;
  const text = `SOL has been building a base and I am in for the next two weeks. If it loses ${level} the idea is wrong.`;
  const draft = await call('POST', `/positions/${positionId}/thesis/draft`, { text });
  show('drafter', draft.drafter);
  show('draft', { horizon: draft.draft.horizon, invalidations: draft.draft.invalidations.map((i: any) => `${i.type} ${JSON.stringify(i.params)} (${i.origin})`) });
  const invalidations = draft.draft.invalidations.length ? draft.draft.invalidations.map((i: any) => ({ type: i.type, params: i.params })) : [{ type: 'price_level', params: { price: level, direction: 'below' } }];
  await call('PUT', `/positions/${positionId}/thesis`, { reasoning: text, horizon: draft.draft.horizon ?? { days: 14 }, invalidations });
  show('saved', `horizon ${draft.draft.horizon?.days ?? 14} days, ${invalidations.length} invalidation condition(s)`);

  step(4, 'Replay the largest recorded 24h SOL drop (demo scenario "dip")');
  const dip = await call('POST', '/demo/scenario', { scenario: 'dip', market: 'SOL' });
  show('price', `${r2(dip.base_price)} -> ${r2(dip.price)} (${dip.change_24h_pct?.toFixed?.(2) ?? dip.change_24h_pct}% in 24h; replay of ${dip.replay?.from ?? '?'} to ${dip.replay?.to ?? '?'})`);
  show('triggers fired', dip.fired.map((f: any) => `${f.kind} (${f.severity}, ${f.notify ? 'notifies' : f.notify_reason})`));

  step(5, 'Alert in the agent feed');
  const feed = await call('GET', `/agent/feed?position_id=${positionId}`);
  const alert = feed.messages.find((m: any) => m.type === 'alert');
  if (!alert) throw new Error('no alert in the feed after the dip');
  show('alert', `${alert.title} [${alert.kind}, ${alert.severity}, ${alert.generator}${alert.model ? ` ${alert.model}` : ''}]`);
  console.log(wrap(alert.body));
  show('evidence keys', Object.keys(alert.evidence));

  step(6, 'Hide all numbers; the portfolio keeps risk visible');
  await call('PUT', '/settings', { hide_pnl: 'all' });
  const hidden = await call('GET', '/portfolio');
  const hp = hidden.positions.find((p: any) => p.id === positionId);
  show('account', { equity_usd: hidden.account.equity_usd, total_pnl_usd: hidden.account.total_pnl_usd, hidden: hidden.hidden });
  show('position', { unrealized_pnl_usd: hp.unrealized_pnl_usd, liquidation_price: hp.liquidation_price, liquidation_distance_pct: hp.liquidation_distance_pct });
  const rp = hidden.reframed.positions.find((p: any) => p.position_id === positionId);
  if (rp?.move?.sentence) show('move', rp.move.sentence);
  if (rp?.liquidation?.sentence) show('liquidation', rp.liquidation.sentence);
  const revealed = await call('GET', '/portfolio?reveal=true');
  show('one tap to reveal', `equity $${r2(revealed.account.equity_usd)}, open P&L $${r2(revealed.positions.find((p: any) => p.id === positionId)?.unrealized_pnl_usd)}`);

  step(7, 'Tap close: the check-in appears next to the close button');
  const t0 = Date.now();
  const checkin = await call('GET', `/positions/${positionId}/close/checkin`);
  show('returned in', `${Date.now() - t0} ms (show=${checkin.show}, ${checkin.reason})`);
  if (checkin.message) {
    show('check-in', `[${checkin.message.generator}${checkin.message.model ? ` ${checkin.message.model}` : ''}]`);
    console.log(wrap(checkin.message.body));
  }
  show('invalidation', `${checkin.card?.invalidation?.status}: ${checkin.card?.invalidation?.conditions?.map((c: any) => `${c.description} (${c.distance_pct}% away)`).join('; ')}`);

  step(8, 'Close anyway (the check-in never blocks or delays it)');
  const cb = await call('POST', `/positions/${positionId}/close/build`, { pct: 100 });
  const cc = await call('POST', '/tx/confirm', { reference: cb.reference });
  closed = true;
  show('closed', cc.status ?? cc.position?.status ?? 'ok');
  if (checkin.message?.generator === 'template' && health.agent_model) {
    // The model's check-in replaces the template once it arrives (it never holds up the close).
    await sleep(8000);
    const later = (await call('GET', `/agent/feed?position_id=${positionId}&include_dismissed=true`)).messages.find((m: any) => m.kind === 'close_checkin');
    if (later) {
      show('check-in, model version', `[${later.generator}${later.model ? ` ${later.model}` : ''}]`);
      console.log(wrap(later.body));
    }
  }

  step(9, 'Recap');
  await call('PUT', '/settings', { hide_pnl: originalHide ?? 'show' });
  const recap = await call('POST', '/digests');
  show('recap', `[${recap.cadence}, ${recap.generator}${recap.model ? ` ${recap.model}` : ''}]`);
  console.log(wrap(recap.body));
  const latest = await call('GET', '/digests/latest');
  show('GET /digests/latest', latest.digest?.id === recap.id ? 'same recap' : 'different');

  console.log(`\nDone in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
} catch (err) {
  console.error(`\nDemo failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  // Leave the service as it was: the dip overlay cleared and the setting restored.
  try {
    if (token && originalHide) await call('PUT', '/settings', { hide_pnl: originalHide });
    if (token) await call('POST', '/demo/scenario', { scenario: 'reset', market: 'SOL' });
    if (token && positionId && !closed) {
      const cb = await call('POST', `/positions/${positionId}/close/build`, { pct: 100 });
      await call('POST', '/tx/confirm', { reference: cb.reference });
    }
  } catch {
    /* best effort */
  }
}
