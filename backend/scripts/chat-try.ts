/**
 * Ask the chat agent a few questions against a running service, with a throwaway practice
 * account. Each question that reaches the model spends a little Claude API credit.
 *
 *   npx tsx scripts/chat-try.ts [url] -- "question one" "question two"
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { base58Encode } from '../src/auth/base58.js';

const args = process.argv.slice(2).filter((a) => a !== '--');
const BASE = args[0]?.startsWith('http') ? args.shift()! : 'http://localhost:8787';
const questions = args.length ? args : ['How am I doing?'];
let token = '';

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json).slice(0, 200)}`);
  return json;
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const wallet = base58Encode(Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'));
const nonce = await call('POST', '/auth/nonce', { wallet });
token = (await call('POST', '/auth/verify', { wallet, nonce: nonce.nonce, signature: base58Encode(sign(null, Buffer.from(nonce.message, 'utf8'), privateKey)) })).token;

// one position with a plan, one without
const sol = await call('POST', '/orders/build', { market: 'SOL', side: 'long', collateral_usd: 100, leverage: 3 });
const solPos = await call('POST', '/tx/confirm', { reference: sol.reference });
const p = await call('GET', `/positions/${solPos.position_id}`);
const level = Math.round(p.entry_price * 0.9 * 100) / 100;
await call('PUT', `/positions/${solPos.position_id}/thesis`, {
  reasoning: `SOL is building a base and I am in for two weeks. If it loses ${level} I am wrong.`,
  horizon: { days: 14 },
  invalidations: [{ type: 'price_level', params: { price: level, direction: 'below' } }],
});
const eth = await call('POST', '/orders/build', { market: 'ETH', side: 'short', collateral_usd: 200, leverage: 10 });
await call('POST', '/tx/confirm', { reference: eth.reference });

for (const q of questions) {
  const t = Date.now();
  const r = await call('POST', '/agent/chat', { message: q });
  console.log(`\nQ: ${q}\nA (${r.reply.generator}, ${((Date.now() - t) / 1000).toFixed(1)}s): ${r.reply.text}`);
  if (r.reply.cards.length) console.log('   cards:', r.reply.cards.map((c: any) => `${c.type}:${c.symbol ?? c.market}`).join(', '));
  if (r.reply.actions.length) console.log('   actions:', JSON.stringify(r.reply.actions));
  if (r.suggestions.length) console.log('   next:', r.suggestions.join(' | '));
}
