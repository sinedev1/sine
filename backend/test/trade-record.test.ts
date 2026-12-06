import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureSettings } from '../src/agent/settings.js';
import { ToolSession } from '../src/agent/tools.js';
import { syncVenueRows } from '../src/agent/venue.js';
import { PhoenixClient } from '../src/perps/phoenix/client.js';
import type { Position } from '../src/perps/types.js';
import { TradeRecordService } from '../src/record/service.js';
import { Harness } from '../src/sim/harness.js';

let h: Harness;

beforeAll(async () => {
  h = await new Harness('2026-12-01T12:00:00.000Z').init({
    SOL: { price: 100, dailyStdevPct: 5, fundingRatePctPerHour: 0.01 },
    BTC: { price: 50_000, dailyStdevPct: 3 },
  });
  await h.signIn();
}, 60_000);
afterAll(async () => h?.shutdown());

describe('practice trade record', () => {
  let id = '';
  let pbId = '';

  it('playbooks: create, list, update; invalid input is refused', async () => {
    const c = await h.call('POST', '/playbooks', {
      name: 'Breakout continuation',
      entry: 'Clean break of the range high on volume',
      wrong_if: [{ type: 'move_against', params: { pct: 3 } }],
      hold_hours: 48,
      max_leverage: 10,
    });
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ name: 'Breakout continuation', hold_hours: 48, max_leverage: 10, archived: false });
    pbId = c.body.id;
    expect((await h.call('POST', '/playbooks', { name: 'x'.repeat(41) })).status).toBe(400);
    const u = await h.call('PUT', `/playbooks/${pbId}`, { name: 'Breakout', entry: 'Clean break of the range high', wrong_if: [{ type: 'move_against', params: { pct: 3 } }], hold_hours: 48, max_leverage: 10 });
    expect(u.body.name).toBe('Breakout');
    expect((await h.call('GET', '/playbooks')).body.playbooks).toHaveLength(1);
  });

  it('records adds, reductions and the close as events; the closed position carries the record', async () => {
    id = (await h.trade('SOL', 'long', 100, 5)).position_id;
    const tag = await h.call('POST', `/positions/${id}/playbook`, { playbook_id: pbId });
    expect(tag.body).toEqual({ position_id: id, playbook_id: pbId, plan_saved: true });
    const plan = (await h.call('GET', `/positions/${id}/thesis`)).body.thesis;
    expect(plan.invalidations[0].params).toMatchObject({ direction: 'below' });
    h.clock.advanceMinutes(60);
    h.feed.set('SOL', { price: 101 });
    await h.trade('SOL', 'long', 100, 10); // add
    h.clock.advanceMinutes(60);
    h.feed.set('SOL', { price: 104 });
    await h.close(id, 50);
    h.clock.advanceMinutes(60);
    h.feed.set('SOL', { price: 106 });
    const done = await h.call('POST', '/tx/confirm', { reference: (await h.close(id, 100, false)).body.reference, reason: 'Target zone' });
    expect(done.status).toBe(200);

    const list = (await h.call('GET', '/positions?status=closed')).body.positions;
    const p = list.find((x: any) => x.id === id);
    expect(p).toMatchObject({ result_quality: 'exact', had_plan: true, playbook_id: pbId, exit_price: expect.any(Number), opened_at: '2026-12-01T12:00:00.000Z', closed_at: '2026-12-01T15:00:00.000Z' });
    expect(p.max_leverage).toBeGreaterThan(5);
    expect(p.fees_usd).toBeGreaterThan(0);
    expect(p.funding_usd).toBeGreaterThan(0); // a long paying positive funding
    const row = (await h.services.db.query<{ realized_pnl: string; fees_paid: string; funding_settled: string }>(`select realized_pnl, fees_paid, funding_settled from positions where id = $1`, [id])).rows[0]!;
    expect(p.realized_pnl_usd).toBeCloseTo(Number(row.realized_pnl) - Number(row.fees_paid) - Number(row.funding_settled), 4);
  });

  it('debrief: result, plan against close, process facts, reason and the story', async () => {
    const d = (await h.call('GET', `/positions/${id}/debrief`)).body;
    expect(d).toMatchObject({ market: 'SOL', side: 'long', result_quality: 'exact', held: '3h', reason: 'Target zone', plan: { text: 'Clean break of the range high', playbook: 'Breakout' }, hidden: false });
    expect(d.net_usd).toBeCloseTo(d.gross_usd - d.fees_usd - d.funding_usd, 4);
    expect(d.what_happened).toMatch(/^You closed while your line at \$9\d\.\d+ had not been reached, 45h before your horizon\.$/);
    expect(d.process).toEqual(expect.arrayContaining([{ label: "Held 3h, within Breakout's 2d hold", kept: true }, { label: 'Closed before your line was hit', kept: null }]));
    expect(d.events.map((e: any) => e.kind)).toEqual(['opened', 'plan_changed', 'added', 'reduced', 'closed']);
    expect(d.events[2].title).toBe('Added');
    expect(d.events[3].detail).toMatch(/left, \+\$\d+\.\d\d realized$/);
    await h.call('PUT', '/settings', { hide_pnl: 'positions' });
    const hidden = (await h.call('GET', `/positions/${id}/debrief`)).body;
    expect(hidden).toMatchObject({ net_usd: null, gross_usd: null, fees_usd: null, funding_usd: null, hidden: true });
    expect(hidden.events[3].detail).not.toMatch(/realized/);
    expect((await h.call('GET', `/positions/${id}/debrief?reveal=true`)).body.hidden).toBe(false);
    await h.call('PUT', '/settings', { hide_pnl: 'show' });
    expect((await h.call('GET', `/positions/${id}/debrief`.replace(id, '00000000-0000-0000-0000-000000000000'))).status).toBe(404);
  });

  it('results per playbook, with the small-sample rule; delete archives a used playbook', async () => {
    const other = (await h.trade('BTC', 'short', 50, 2)).position_id;
    h.clock.advanceMinutes(30);
    // An open position: its story so far, no result.
    const story = (await h.call('GET', `/positions/${other}/debrief`)).body;
    expect(story).toMatchObject({ result_quality: 'unknown', net_usd: null, exit_price: null, held: '30m', what_happened: null, process: [] });
    expect(story.events.map((e: any) => e.kind)).toEqual(['opened']);
    await h.close(other);
    const r = (await h.call('GET', '/playbooks/results')).body;
    expect(r).toMatchObject({ period_days: null, note: 'Past results, not a prediction.', hidden: false });
    expect(r.rows.map((x: any) => x.name)).toEqual(['Breakout', 'No plan']);
    expect(r.rows[0]).toMatchObject({ playbook_id: pbId, trades: 1, wins: null, win_rate_pct: null, avg_hold_hours: 3, estimated: false });
    expect(r.rows[1]).toMatchObject({ playbook_id: null, trades: 1 });
    expect((await h.call('GET', '/playbooks/results?days=7')).body.period_days).toBe(7);
    expect((await h.call('DELETE', `/playbooks/${pbId}`)).body).toEqual({ result: 'archived' });
    expect((await h.call('GET', '/playbooks')).body.playbooks).toEqual([]);
    expect((await h.call('GET', '/playbooks/results')).body.rows[0].name).toBe('Breakout');
    const unused = (await h.call('POST', '/playbooks', { name: 'Fade' })).body.id;
    expect((await h.call('DELETE', `/playbooks/${unused}`)).body).toEqual({ result: 'deleted' });
  });

  it('close reason can be kept after the fact', async () => {
    const other = (await h.call('GET', '/positions?status=closed')).body.positions.find((x: any) => x.market === 'BTC').id;
    expect((await h.call('POST', `/positions/${other}/close-reason`, { reason: 'Changed my mind' })).status).toBe(204);
    expect((await h.call('GET', `/positions/${other}/debrief`)).body.reason).toBe('Changed my mind');
  });

  it('chat tools quote the same figures', async () => {
    const userId = (await h.services.db.query<{ id: string }>(`select id from users where wallet_address = $1`, [h.wallet])).rows[0]!.id;
    const deps = { db: h.services.db, feed: h.feed, market: h.services.market, paper: h.services.paper, now: h.clock.now, record: h.services.record };
    const s = new ToolSession(deps, userId);
    const hist = (await s.run('get_trade_history', { limit: 5 })) as any;
    expect(hist.trades).toHaveLength(2);
    expect(hist.trades[1]).toMatchObject({ position_id: id, account: 'practice', playbook: 'Breakout', result_quality: 'exact' });
    const debrief = (await h.call('GET', `/positions/${id}/debrief`)).body;
    expect(hist.trades[1].realized_pnl_usd).toBeCloseTo(debrief.net_usd, 2);
    const res = (await s.run('get_playbook_results', {})) as any;
    expect(res.rows[0]).toMatchObject({ name: 'Breakout', trades: 1, net_usd: expect.any(Number) });
    const d = (await s.run('get_debrief', { position_id: id })) as any;
    expect(d.net_usd).toBe(debrief.net_usd);
    const hiddenTools = new ToolSession(deps, userId, { hidePnl: true });
    expect(((await hiddenTools.run('get_debrief', {})) as any).net_usd).toBeNull();
  });
});

// ---------------------------------------------------------------- live: estimates, then the venue's exact figures

describe('live trade record from the venue history (recorded fixtures, read-only)', () => {
  const W = 'DLwkVqaTFqsWFqA3m2ptuMFibTcyx54AzKuF2P1gGcr7';
  let userId = '';
  let record: TradeRecordService;
  const at = (iso: string) => new Date(iso);
  const pos = (size: number, mark: number, entry = 44202.87): Position => ({
    id: 'phoenix:0:BTC',
    wallet: W,
    market: 'BTC',
    side: 'short',
    size,
    entryPrice: entry,
    markPrice: mark,
    leverage: 4,
    collateralUsd: (size * mark) / 4,
    unrealizedPnlUsd: null,
    liqPrice: null,
    marginHealth: 0.9,
    openedAt: null,
  });

  beforeAll(async () => {
    const db = h.services.db;
    userId = (await db.query<{ id: string }>(`insert into users (wallet_address) values ($1) returning id`, [W])).rows[0]!.id;
    await ensureSettings(db, userId);
    const client = new PhoenixClient({ mode: 'fixture', fixturesDir: path.join(import.meta.dirname, '..', 'fixtures', 'phoenix-history') });
    record = new TradeRecordService({ db, now: () => at('2026-12-06T04:30:00Z'), venue: client, live: true });
  });

  it('sine sees the open, an add, a reduction and the close (made outside sine) and records an estimate at once', async () => {
    const db = h.services.db.asUser(userId);
    await syncVenueRows(db, userId, [pos(0.0107, 44200)], at('2026-12-06T04:02:00Z'));
    await syncVenueRows(db, userId, [pos(0.0204, 44170, 44186.76)], at('2026-12-06T04:03:00Z'));
    await syncVenueRows(db, userId, [pos(0.0097, 44262, 44186.76)], at('2026-12-06T04:04:00Z'));
    await syncVenueRows(db, userId, [], at('2026-12-06T04:07:00Z'));
    const [t] = await record.closed(userId);
    expect(t).toMatchObject({ account: 'live', venue_id: 'phoenix:0:BTC', result_quality: 'estimate', closed_via: 'outside', fees_usd: null, funding_usd: null, net_usd: null, exit_price: 44262, max_leverage: 4 });
    // reduction 0.0107 and the rest 0.0097, both at 44262 against 44186.76 (short)
    expect(t!.realized_pnl_usd).toBeCloseTo(-(44262 - 44186.76) * 0.0204, 3);
    const ev = (await db.query<{ kind: string; quality: string }>(`select kind, quality from position_events where position_id = $1 order by at`, [t!.id])).rows;
    expect(ev.map((e) => e.kind)).toEqual(['opened', 'added', 'reduced', 'closed']);
    expect(ev.every((e) => e.quality === 'estimate')).toBe(true);
  });

  it('the venue history replaces the estimate with the exact result, fees, funding and events, and imports the rest once', async () => {
    const r = await record.reconcile(userId, W, { backfill: true });
    expect(r).toMatchObject({ matched: 1, exact: 1, imported: 49, events: 5 });
    const t = (await record.closed(userId)).find((x) => x.venue_id === 'phoenix:0:BTC' && x.opened_at === '2026-12-06T04:01:30.000Z')!;
    expect(t).toMatchObject({ result_quality: 'exact', gross_usd: -1.5102, fees_usd: 0.631518, funding_usd: 0, net_usd: -2.141718, realized_pnl_usd: -2.141718, closed_at: '2026-12-06T04:06:08.000Z', size: 0.0204, max_leverage: 4 });
    expect(t.exit_price).toBeCloseTo(44260.794, 2);
    const ev = (await h.services.db.query<{ kind: string; quality: string; source: string }>(`select kind, quality, source from position_events where position_id = $1 order by at`, [t.id])).rows;
    expect(ev.map((e) => e.kind)).toEqual(['opened', 'added', 'reduced', 'reduced', 'closed']);
    expect(ev.every((e) => e.quality === 'exact' && e.source === 'venue')).toBe(true);
    // A short that received funding, imported from the history
    const sol = (await record.closed(userId)).find((x) => x.market === 'SOL' && x.opened_at === '2026-12-06T02:37:35.000Z')!;
    expect(sol).toMatchObject({ result_quality: 'exact', funding_usd: -0.113029, net_usd: 3.250915, leverage: null, max_leverage: null, closed_via: null });
    // Idempotent
    expect(await record.reconcile(userId, W, { backfill: true })).toMatchObject({ imported: 0 });
    expect((await record.closed(userId)).length).toBe(50);
  });

  it('live trades count in history, patterns and the debrief', async () => {
    const insights = h.services.insights;
    const hist = await insights.history(userId, 30);
    expect(hist.filter((x) => x.realized_pnl_usd !== null).length).toBe(50);
    const t = (await record.closed(userId)).find((x) => x.opened_at === '2026-12-06T04:01:30.000Z')!;
    const d = (await record.debrief(userId, t.id))!;
    expect(d).toMatchObject({ result_quality: 'exact', net_usd: -2.141718, held: '4m', plan: null, what_happened: null, leverage: 4 });
    expect(d.events.map((e) => e.title)).toEqual(['Opened', 'Added', 'Reduced', 'Reduced', 'Closed']);
    const res = await record.results(userId, null);
    expect(res.rows).toEqual([expect.objectContaining({ name: 'No plan', trades: 50, wins: expect.any(Number), win_rate_pct: expect.any(Number), estimated: false })]);
  });
});
