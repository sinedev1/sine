import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FiredTrigger } from '../src/agent/index.js';
import { ensureSettings } from '../src/agent/settings.js';
import { ToolSession } from '../src/agent/tools.js';
import { syncVenueRows } from '../src/agent/venue.js';
import { createApp, type App } from '../src/api/app.js';
import { config } from '../src/config.js';
import { ScriptedClock, ScriptedFeed } from '../src/sim/harness.js';
import { buildServices, type Services } from '../src/services.js';

// The recorded Phoenix trader state (fixtures/phoenix) for a wallet with open positions. Read-only:
// the test signs nothing and sends nothing. The session is written straight to the database
// because the test has no key for that wallet.
const ACTIVE = 'DuyJffWSmNtaauW2UDiULLUeT1J57UQWphUoZCwvvDdm';

let s: Services;
let app: App;
let userId = '';
let token = '';
const clock = new ScriptedClock(new Date('2026-12-04T01:00:00Z').getTime());
const feed = new ScriptedFeed(clock.now);
const fired: FiredTrigger[] = [];

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

beforeAll(async () => {
  for (const [sym, price] of Object.entries({ SOL: 70, BTC: 90_000, ETH: 3_000 })) {
    feed.init(sym, { price, dailyStdevPct: 4, fundingRatePctPerHour: 0, fundingPercentile: null, oiChange1hPct: null, oiChange24hPct: null });
  }
  s = await buildServices({ ...config, offline: true, pgliteDir: 'memory', perpAdapter: 'phoenix' }, { feed, now: clock.now, solana: null });
  s.engine.onFired((t) => fired.push(t));
  app = createApp(s);
  userId = (await s.db.query<{ id: string }>(`insert into users (wallet_address) values ($1) returning id`, [ACTIVE])).rows[0]!.id;
  await ensureSettings(s.db, userId);
  token = randomBytes(32).toString('base64url');
  await s.db.query(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)`, [
    createHash('sha256').update(token).digest('hex'),
    userId,
    new Date(clock.now().getTime() + 86400_000).toISOString(),
  ]);
}, 60_000);
afterAll(async () => s?.close());

const openVenueRows = async () =>
  (await s.db.query<{ external_id: string }>(`select external_id from positions where user_id = $1 and adapter = 'phoenix' and status = 'open'`, [userId])).rows.map((r) => r.external_id);

describe('plans on live Phoenix positions', () => {
  let solMark = 0;

  it('lists Phoenix positions and starts watching them (rows keyed by the venue id)', async () => {
    const r = await call('GET', '/positions');
    expect(r.status).toBe(200);
    expect(r.body.adapter).toBe('phoenix');
    const sol = r.body.positions.find((p: any) => p.id === 'phoenix:0:SOL');
    expect(sol).toMatchObject({ side: 'long', has_thesis: false, simulated: false });
    solMark = sol.mark_price;
    expect((await openVenueRows()).sort()).toEqual(r.body.positions.map((p: any) => p.id).sort());
    // A second read does not duplicate rows.
    await call('GET', '/portfolio');
    expect((await openVenueRows()).length).toBe(r.body.positions.length);
  });

  it('saves, reads and drafts a plan on a Phoenix position id', async () => {
    const put = await call('PUT', '/positions/phoenix:0:SOL/thesis', {
      reasoning: 'SOL holds the range',
      horizon: { days: 7 },
      invalidations: [{ type: 'price_level', params: { price: Number((solMark * 1.5).toFixed(2)), direction: 'below' } }],
    });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ position_id: 'phoenix:0:SOL', reasoning: 'SOL holds the range' });
    const get = await call('GET', '/positions/phoenix:0:SOL/thesis');
    expect(get.body).toMatchObject({ position_id: 'phoenix:0:SOL', thesis: { position_id: 'phoenix:0:SOL', invalidations: [{ status: 'active' }] } });
    const pos = (await call('GET', '/positions')).body.positions.find((p: any) => p.id === 'phoenix:0:SOL');
    expect(pos).toMatchObject({ has_thesis: true, horizon_class: 'medium' });
    const draft = await call('POST', '/positions/phoenix:0:SOL/thesis/draft', { text: 'wrong if it loses 50' });
    expect(draft.status).toBe(200);
    expect((await call('GET', '/portfolio')).body.reframed.positions.find((p: any) => p.position_id === 'phoenix:0:SOL').horizon).not.toBeNull();
  });

  it('404s a Phoenix id the wallet does not hold', async () => {
    expect((await call('PUT', '/positions/phoenix:0:NOPE/thesis', { reasoning: 'x' })).status).toBe(404);
    expect((await call('GET', '/positions/phoenix:9:SOL/thesis')).status).toBe(404);
  });

  it('the engine evaluates the plan with the same rules, from one venue read per user', async () => {
    let reads = 0;
    const orig = s.phoenix.getPositions.bind(s.phoenix);
    s.phoenix.getPositions = async (w: string) => {
      reads++;
      return orig(w);
    };
    try {
      await s.engine.tick();
      await s.engine.drain();
      await s.messenger.drain();
    } finally {
      s.phoenix.getPositions = orig;
    }
    expect(reads).toBe(1);
    const hit = fired.find((t) => t.kind === 'invalidation_hit');
    expect(hit).toBeTruthy();
    expect(hit!.dataSnapshot).toMatchObject({ position: { market: 'SOL', mark_price: expect.closeTo(solMark, 4) } });
    const thesis = (await call('GET', '/positions/phoenix:0:SOL/thesis')).body.thesis;
    expect(thesis.invalidations[0].status).toBe('hit');
    // The alert carries the venue id the app knows, and the feed filters by it.
    const feedMsgs = (await call('GET', '/agent/feed?position_id=phoenix:0:SOL')).body.messages;
    expect(feedMsgs.map((m: any) => m.kind)).toContain('invalidation_hit');
    expect(feedMsgs.every((m: any) => m.position_id === 'phoenix:0:SOL')).toBe(true);
    // Fires once.
    const n = fired.length;
    await s.engine.tick();
    await s.engine.drain();
    expect(fired.filter((t) => t.kind === 'invalidation_hit')).toHaveLength(fired.slice(0, n).filter((t) => t.kind === 'invalidation_hit').length);
  });

  it('stops watching a position the venue no longer reports; the plan stays on the closed row', async () => {
    await syncVenueRows(s.db.asUser(userId), userId, [], clock.now());
    expect(await openVenueRows()).toEqual([]);
    const { rows } = await s.db.query(`select 1 from theses t join positions p on p.id = t.position_id where p.external_id = 'phoenix:0:SOL' and p.status = 'closed'`);
    expect(rows).toHaveLength(1);
    let reads = 0;
    const orig = s.phoenix.getPositions.bind(s.phoenix);
    s.phoenix.getPositions = async (w: string) => {
      reads++;
      return orig(w);
    };
    try {
      expect(await s.engine.tickVenue()).toEqual([]);
    } finally {
      s.phoenix.getPositions = orig;
    }
    expect(reads).toBe(0); // no open plan or position: Phoenix is not read for this user
  });

  it('closed live positions are listed from the trade record, with an estimate until the venue history is read', async () => {
    const closed = (await call('GET', '/positions?status=closed')).body.positions;
    const sol = closed.find((p: any) => p.market === 'SOL');
    expect(sol).toMatchObject({ adapter: 'phoenix', status: 'closed', result_quality: 'estimate', had_plan: true, fees_usd: null, funding_usd: null });
    expect(sol.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof sol.realized_pnl_usd).toBe('number');
    const one = await call('GET', `/positions/${sol.id}`);
    expect(one.body).toMatchObject({ id: sol.id, status: 'closed', result_quality: 'estimate' });
    const d = await call('GET', `/positions/${sol.id}/debrief`);
    expect(d.body).toMatchObject({ market: 'SOL', result_quality: 'estimate', plan: { text: 'SOL holds the range' } });
    expect(d.body.events.map((e: any) => e.kind)).toContain('closed');
  });

  it('a venue outage closes nothing', async () => {
    await call('GET', '/positions'); // rows open again
    const before = await openVenueRows();
    const orig = s.phoenix.getPositions.bind(s.phoenix);
    s.phoenix.getPositions = async () => {
      throw new Error('Phoenix down');
    };
    try {
      await s.engine.tickVenue();
    } finally {
      s.phoenix.getPositions = orig;
    }
    expect(await openVenueRows()).toEqual(before);
  });

  it("the agent's chat tools see live positions, by row id or venue id", async () => {
    const deps = { db: s.db, feed, market: s.market, paper: s.paper, now: clock.now, venue: s.phoenix, venueAlways: true };
    const session = new ToolSession(deps, userId);
    const listed = (await session.run('list_positions', {})) as any;
    expect(listed.open_positions[0]).toMatchObject({ account: 'live' });
    const sol = (await session.run('get_position', { position_id: 'phoenix:0:SOL' })) as any;
    expect(sol).toMatchObject({ account: 'live', side: 'long', market: 'SOL' });
    expect(sol.position_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await session.run('get_position', { position_id: sol.position_id })).toMatchObject({ account: 'live', market: 'SOL' });
    const acct = (await session.run('get_account', {})) as any;
    expect(acct.account).toBe('practice');
    expect(acct.live_account).toMatchObject({ venue: 'Phoenix', real_funds: true, open_positions: listed.count });
    const what = (await session.run('what_if', { position_id: sol.position_id, move_pct: -5 })) as any;
    expect(what).toMatchObject({ mode: 'position', market: 'SOL' });

    // The chat reply finds it too, and names it by the id the app knows.
    const chat = await call('POST', '/agent/chat', { message: 'How is my SOL long doing?', market: 'SOL' });
    expect(chat.status).toBe(200);
    expect(chat.body.reply.text).not.toMatch(/no open|can.t find/i);

    // A venue outage is said, not hidden as "no positions".
    await new Promise((res) => setTimeout(res, 4100)); // past the short read cache
    const orig = s.phoenix.getPositions.bind(s.phoenix);
    s.phoenix.getPositions = async () => {
      throw new Error('Phoenix down');
    };
    try {
      const down = (await new ToolSession(deps, userId).run('list_positions', {})) as any;
      expect(down.live_account_note).toMatch(/could not be read/);
    } finally {
      s.phoenix.getPositions = orig;
    }
  }, 20_000);

  it('practice-only routes stay off on Phoenix', async () => {
    expect((await call('POST', '/paper/reset')).status).toBe(501);
    expect((await call('GET', '/demo/access')).body).toEqual({ allowed: false });
  });
});
