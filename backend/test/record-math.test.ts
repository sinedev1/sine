import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRules } from '../src/agent/settings.js';
import { fillEvents, processItems, sortEvents, whatHappened } from '../src/record/debrief.js';
import { estimateClose, fromVenueEvents, fromVenueSummary, heldLabel, matchVenue, netOf, priceResult, resultOf, sizeChange, type VenueRecord } from '../src/record/math.js';
import { MIN_TRADES_FOR_RATE, planFromPlaybook, tallyResults } from '../src/record/playbooks.js';
import type { PhoenixPositionEvent, PhoenixPositionSummary } from '../src/perps/phoenix/types.js';

// Recorded responses of the venue's public position history (npx tsx scripts/trade-record.ts fixtures <wallet>).
const DIR = path.join(import.meta.dirname, '..', 'fixtures', 'phoenix-history');
const W = 'DLwkVqaTFqsWFqA3m2ptuMFibTcyx54AzKuF2P1gGcr7';
const body = (f: string) => JSON.parse(readFileSync(path.join(DIR, f), 'utf8')).body;
const closed: PhoenixPositionSummary[] = body(`v1_users_${W}_positions__limit-50_status-closed_traderPdaIndex-0.json`).data;
const events: PhoenixPositionEvent[] = body(`v1_users_${W}_positions_2_478039195_67_4_events__traderPdaIndex-0.json`).data;

describe('results from the venue history', () => {
  it('keeps the venue formula: net = gross + funding received − fees, on every recorded position', () => {
    for (const s of closed) {
      const v = fromVenueSummary(s)!;
      expect(v.terms.quality).toBe('exact');
      // record convention: funding paid (negative = received), net = gross − fees − funding
      expect(netOf(v.terms.gross_usd, v.terms.fees_usd, v.terms.funding_usd)).toBeCloseTo(Number(s.netPnl), 6);
      expect(v.terms.net_usd).toBeCloseTo(Number(s.netPnl), 6);
    }
  });

  it('a short that received funding: funding is negative (received), net includes it', () => {
    const v = fromVenueSummary(closed.find((s) => s.positionId === '1-478015554-229-3')!)!;
    expect(v).toMatchObject({ market: 'SOL', side: 'short', subaccount: 0, status: 'closed', opened_at: '2026-12-06T02:37:35.000Z', closed_at: '2026-12-06T04:05:10.000Z' });
    expect(v.terms).toEqual({ gross_usd: 7.2276, fees_usd: 4.089714, funding_usd: -0.113029, net_usd: 3.250915, quality: 'exact' });
    expect(resultOf(v.terms)).toBe(3.250915);
  });

  it('an incomplete venue history is not exact', () => {
    const s = { ...closed[0]!, complete: false };
    expect(fromVenueSummary(s)!.terms.quality).toBe('estimate');
  });

  it('events: opens, adds, reductions and the close, sizes unsigned', () => {
    const e = fromVenueEvents(events);
    expect(e.map((x) => x.kind)).toEqual(['opened', 'added', 'reduced', 'reduced', 'closed']);
    expect(e[1]).toMatchObject({ size_before: 0.0107, size_after: 0.0204, price: 44169 });
    expect(e[2]!.realized_pnl).toBeCloseTo(-0.805018, 6);
    expect(e[4]).toMatchObject({ size_after: 0, liquidation: false });
    expect(new Set(e.map((x) => x.external_key)).size).toBe(5);
  });
});

describe('estimates and maths', () => {
  it('estimates the price result from entry, size and the last price; unknown without a price', () => {
    expect(estimateClose({ side: 'long', entry: 100, size: 2, exit: 105 })).toEqual({ gross_usd: 10, fees_usd: null, funding_usd: null, net_usd: null, quality: 'estimate' });
    expect(estimateClose({ side: 'short', entry: 100, size: 2, exit: 105 }).gross_usd).toBe(-10);
    expect(estimateClose({ side: 'short', entry: 100, size: 2, exit: null }).quality).toBe('unknown');
    expect(resultOf(estimateClose({ side: 'long', entry: 100, size: 1, exit: 90 }))).toBe(-10);
    expect(netOf(10, null, 0)).toBeNull();
    expect(priceResult('long', 1, 1, 1)).toBe(0);
    expect(Object.is(priceResult('short', 1, 1, 1), -0)).toBe(false);
  });

  it('size changes and held labels', () => {
    expect(sizeChange(1, 1.5)).toBe('added');
    expect(sizeChange(1, 0.4)).toBe('reduced');
    expect(sizeChange(1, 1)).toBeNull();
    expect(heldLabel(6 * 3600_000 + 24 * 60_000)).toBe('6h 24m');
    expect(heldLabel(12 * 60_000)).toBe('12m');
    expect(heldLabel(3 * 86400_000 + 4 * 3600_000)).toBe('3d 4h');
    expect(heldLabel(20_000)).toBe('under a minute');
  });
});

describe('matching sine rows to venue positions', () => {
  const venue = closed.map((s) => fromVenueSummary(s)!).filter(Boolean) as VenueRecord[];
  const btc = venue.find((v) => v.venue_position_id === '2-478039195-67-4')!;

  it('a closed row matches the venue position whose life it saw (sine sees it late on both ends)', () => {
    const row = { id: 'r', external_id: 'phoenix:0:BTC', side: 'short' as const, status: 'closed' as const, opened_at: '2026-12-06T04:02:00Z', closed_at: '2026-12-06T04:07:00Z', venue_position_id: null };
    expect(matchVenue(row, venue)?.venue_position_id).toBe(btc.venue_position_id);
    // taken ids are skipped; the other side never matches
    expect(matchVenue(row, venue, new Set([btc.venue_position_id]))?.venue_position_id).not.toBe(btc.venue_position_id);
    expect(matchVenue({ ...row, side: 'long' }, venue)).toBeNull();
    expect(matchVenue({ ...row, external_id: 'phoenix:3:BTC' }, venue)).toBeNull();
  });

  it('a row already matched keeps its id; an open row matches the open venue position', () => {
    const row = { id: 'r', external_id: 'phoenix:0:BTC', side: 'short' as const, status: 'closed' as const, opened_at: '2020-01-01T00:00:00Z', closed_at: '2020-01-01T00:01:00Z', venue_position_id: btc.venue_position_id };
    expect(matchVenue(row, venue)).toBe(btc);
    const open = { ...btc, venue_position_id: 'x', status: 'open' as const, closed_at: null };
    expect(matchVenue({ ...row, venue_position_id: null, status: 'open', closed_at: null }, [open])).toBe(open);
  });
});

describe('playbooks', () => {
  it('turns relative conditions into price lines for the entry', () => {
    const p = planFromPlaybook(
      { name: 'Breakout', entry: 'Clean break of the range high', hold_hours: 48, wrong_if: [{ type: 'move_against', params: { pct: 3 } }, { type: 'time_elapsed', params: { hours: 12 } }] },
      'long',
      100,
    );
    expect(p).toEqual({
      reasoning: 'Clean break of the range high',
      horizon: { days: 2 },
      target: null,
      invalidations: [
        { type: 'price_level', params: { price: 97, direction: 'below' } },
        { type: 'time_elapsed', params: { hours: 12 } },
      ],
    });
    expect(planFromPlaybook({ name: 'Fade', entry: '', hold_hours: null, wrong_if: [{ type: 'move_against', params: { pct: 2 } }] }, 'short', 50).invalidations[0]).toEqual({
      type: 'price_level',
      params: { price: 51, direction: 'above' },
    });
  });

  it('tallies per playbook, then own plan and no plan; no win rate under five known results', () => {
    const t = (playbook_id: string | null, had_plan: boolean, result_usd: number | null, quality: 'exact' | 'estimate' | 'unknown' = 'exact') => ({ playbook_id, had_plan, result_usd, quality, held_ms: 3600_000 });
    const rows = tallyResults(
      [t('a', true, 10), t('a', true, -5), t('a', true, 4), t('a', true, 2), t('a', true, -1, 'estimate'), t('a', true, null, 'unknown'), t(null, true, 3), t(null, false, -2), t('b', true, 1)],
      [
        { id: 'a', name: 'Breakout' },
        { id: 'b', name: 'Fade' },
        { id: 'c', name: 'Unused' },
      ],
    );
    expect(rows.map((r) => r.name)).toEqual(['Breakout', 'Fade', 'Unused', 'Own plan', 'No plan']);
    expect(rows[0]).toEqual({ playbook_id: 'a', name: 'Breakout', trades: 6, wins: 3, win_rate_pct: 60, net_usd: 10, avg_hold_hours: 1, estimated: true });
    expect(rows[1]).toMatchObject({ trades: 1, wins: null, win_rate_pct: null, net_usd: 1, estimated: false });
    expect(rows[2]).toMatchObject({ trades: 0, wins: null, net_usd: null, avg_hold_hours: null });
    expect(rows[3]).toMatchObject({ playbook_id: null, name: 'Own plan', trades: 1, net_usd: 3 });
    expect(rows[4]).toMatchObject({ playbook_id: null, name: 'No plan', trades: 1, net_usd: -2 });
    expect(MIN_TRADES_FOR_RATE).toBe(5);
  });
});

describe('debrief templates', () => {
  const close = { side: 'long' as const, opened_at: '2026-12-01T00:00:00Z', closed_at: '2026-12-01T06:24:00Z', exit_price: 60, liquidated: false };
  const plan = { lines: [{ price: 56.18, direction: 'below' as const, hit_at: null }], horizon_ends_at: '2026-12-06T06:24:00Z', target: null };

  it('compares the plan with the close in one sentence; null without a plan', () => {
    expect(whatHappened(plan, close)).toBe('You closed while your line at $56.18 had not been reached, 5d before your horizon.');
    expect(whatHappened(null, close)).toBeNull();
    const hit = { ...plan, lines: [{ ...plan.lines[0]!, hit_at: '2026-12-01T04:00:00Z' }], horizon_ends_at: null };
    expect(whatHappened(hit, close)).toBe('You closed 2h 24m after your line at $56.18 was reached.');
    expect(whatHappened({ lines: [], horizon_ends_at: null, target: 70 }, close)).toBe('You closed at $60.00. Your target of $70.00 was not reached.');
    expect(whatHappened(plan, { ...close, liquidated: true, exit_price: 58 })).toMatch(/^The position was liquidated while your line at \$56\.18 had not been reached/);
  });

  it('process items are facts against the trader\'s own rules, playbook and plan', () => {
    const items = processItems({
      max_leverage: 12,
      margin_usd: 100,
      rules: { ...defaultRules(), max_leverage: 10, max_margin_usd: 200 },
      playbook: { name: 'Breakout', max_leverage: 15, hold_hours: 4 },
      plan,
      close,
    });
    expect(items).toEqual([
      { label: 'Leverage reached 12×, above your 10× rule', kept: false },
      { label: 'Size matched your rule of $200.00 margin', kept: true },
      { label: "Leverage within Breakout's 15×", kept: true },
      { label: "Held 6h 24m, past Breakout's 4h hold", kept: false },
      { label: 'Closed before your line was hit', kept: null },
    ]);
    expect(processItems({ max_leverage: null, margin_usd: null, rules: defaultRules(), playbook: null, plan: null, close })).toEqual([]);
  });

  it('story events: fills with sizes, money left out while hidden, sorted', () => {
    const fills = fillEvents(
      'SOL',
      [
        { at: '2026-12-01T00:00:00Z', kind: 'opened', size_before: 0, size_after: 2, price: 50, realized_pnl: null, liquidation: false, quality: 'exact' },
        { at: '2026-12-01T03:00:00Z', kind: 'reduced', size_before: 2, size_after: 1, price: 55, realized_pnl: 5, liquidation: false, quality: 'estimate' },
        { at: '2026-12-01T06:24:00Z', kind: 'closed', size_before: 1, size_after: 0, price: 60, realized_pnl: 10, liquidation: false, quality: 'exact' },
      ],
      false,
    );
    expect(fills.map((f) => [f.title, f.detail])).toEqual([
      ['Opened', '2 SOL at $50.00'],
      ['Reduced', 'About 1 SOL at $55.00, 1 SOL left, +$5.00 realized'],
      ['Closed', '1 SOL at $60.00, +$10.00 realized'],
    ]);
    expect(fillEvents('SOL', [{ at: 'x', kind: 'closed', size_before: 1, size_after: 0, price: 60, realized_pnl: 10, liquidation: false, quality: 'exact' }], true)[0]!.detail).toBe('1 SOL at $60.00');
    const sorted = sortEvents([{ ...fills[2]!, at: '2026-12-01T00:00:00Z' }, { at: '2026-12-01T00:00:00Z', kind: 'alert', title: 'A', detail: null, price: null }, fills[0]!]);
    expect(sorted.map((e) => e.kind)).toEqual(['opened', 'alert', 'closed']);
  });
});
