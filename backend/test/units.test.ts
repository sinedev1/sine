import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { defaultSettings, inQuietHours, mergeTriggerSettings } from '../src/agent/settings.js';
import { RuleBasedThesisDrafter } from '../src/agent/thesis.js';
import { invalidationHit, notifyDecision } from '../src/agent/triggers.js';
import { base58Decode, base58Encode } from '../src/auth/base58.js';
import { equity, liqDistancePct, liquidationPrice, maintenanceMargin, marginHealth } from '../src/perps/paper/math.js';

describe('paper margin maths', () => {
  it('long liquidation price is where equity equals maintenance margin', () => {
    const size = 5;
    const liq = liquidationPrice('long', 100, size, 100, 0.025);
    expect(equity('long', 100, size, 100, 0, liq)).toBeCloseTo(maintenanceMargin(size, liq, 0.025), 9);
    expect(liq).toBeCloseTo(82.0513, 3);
  });
  it('short liquidation price is above entry', () => {
    const liq = liquidationPrice('short', 100, 5, 100, 0.025);
    expect(liq).toBeCloseTo(117.0732, 3);
    expect(equity('short', 100, 5, 100, 0, liq)).toBeCloseTo(maintenanceMargin(5, liq, 0.025), 9);
  });
  it('funding paid moves the liquidation price closer', () => {
    expect(liquidationPrice('long', 100, 5, 100 - 10, 0.025)).toBeGreaterThan(liquidationPrice('long', 100, 5, 100, 0.025));
  });
  it('1x long cannot be liquidated; health and distance behave', () => {
    expect(liquidationPrice('long', 100, 1, 100, 0.025)).toBe(0);
    expect(marginHealth(0, 10)).toBe(0);
    expect(marginHealth(100, 0)).toBe(1);
    expect(liqDistancePct('long', 100, 85)).toBeCloseTo(15, 9);
    expect(liqDistancePct('short', 100, 110)).toBeCloseTo(10, 9);
  });
});

describe('base58', () => {
  it('round-trips random bytes and leading zeros', () => {
    for (let i = 0; i < 50; i++) {
      const b = randomBytes(32);
      if (i % 5 === 0) b[0] = 0;
      expect(Buffer.from(base58Decode(base58Encode(b)))).toEqual(b);
    }
    expect(base58Encode(new Uint8Array(32))).toBe('11111111111111111111111111111111');
  });
});

describe('quiet hours and notify decisions', () => {
  const s = { ...defaultSettings(), quiet_hours: { start: '22:00', end: '07:00', tz: 'UTC' } };
  it('handles windows that wrap midnight', () => {
    expect(inQuietHours(s.quiet_hours, new Date('2026-12-01T23:30:00Z'))).toBe(true);
    expect(inQuietHours(s.quiet_hours, new Date('2026-12-01T06:59:00Z'))).toBe(true);
    expect(inQuietHours(s.quiet_hours, new Date('2026-12-01T07:00:00Z'))).toBe(false);
    expect(inQuietHours({ start: '09:00', end: '17:00', tz: 'America/New_York' }, new Date('2026-12-01T15:00:00Z'))).toBe(true);
  });
  it('high severity ignores quiet hours and notify level; normal_move never notifies', () => {
    const night = new Date('2026-12-01T23:30:00Z');
    expect(notifyDecision('liq_distance', 'high', { ...s, notify_level: 'critical' }, night)).toEqual({ notify: true, reason: 'high_severity' });
    expect(notifyDecision('funding_extreme', 'medium', s, night)).toEqual({ notify: false, reason: 'quiet_hours' });
    expect(notifyDecision('overtrading', 'low', s, new Date('2026-12-01T12:00:00Z'))).toEqual({ notify: false, reason: 'notify_level' });
    expect(notifyDecision('normal_move', 'low', { ...s, notify_level: 'all', quiet_hours: null }, night).notify).toBe(false);
  });
  it('merges stored overrides onto defaults and ignores junk', () => {
    const t = mergeTriggerSettings({ liq_distance: { warn_pct: 20, bogus: 1 }, nope: {}, oi_shift: { change_1h_pct: 'x' } });
    expect(t.liq_distance.warn_pct).toBe(20);
    expect(t.liq_distance.critical_pct).toBe(7);
    expect(t.oi_shift.change_1h_pct).toBe(5);
  });
});

describe('invalidation conditions', () => {
  const pos = { id: 'p', market: 'SOL', side: 'long' as const, size: 1, entryPrice: 100, markPrice: 90, leverage: 2, liqPrice: 50, liqDistancePct: 40, marginHealth: 0.9, unrealizedPnlUsd: -10, collateralUsd: 50, openedAt: '2026-12-01T00:00:00Z' };
  const m = { symbol: 'SOL', price: 90, at: '', change24hPct: -10, dailyStdevPct: 4, fundingRatePctPerHour: 0.01, fundingSource: 's', fundingPercentile: 50, fundingPercentileSource: 's', oiChange1hPct: -2, oiChange24hPct: -20 };
  const inv = (type: any, params: any) => ({ id: 'i', type, params, status: 'active' as const, evaluated: true, hit_at: null, hit_snapshot: null });
  const now = new Date('2026-12-02T06:00:00Z');
  it('evaluates each typed condition', () => {
    expect(invalidationHit(inv('price_level', { price: 91, direction: 'below' }), pos, m, now).hit).toBe(true);
    expect(invalidationHit(inv('price_level', { price: 95, direction: 'above' }), pos, m, now).hit).toBe(false);
    expect(invalidationHit(inv('time_elapsed', { hours: 30 }), pos, m, now).hit).toBe(true);
    expect(invalidationHit(inv('time_elapsed', { hours: 31 }), pos, m, now).hit).toBe(false);
    expect(invalidationHit(inv('funding_above', { rate_pct: 0.08, per_hours: 8 }), pos, m, now).hit).toBe(true); // 0.08%/8h
    expect(invalidationHit(inv('funding_above', { rate_pct: 0.09, per_hours: 8 }), pos, m, now).hit).toBe(false);
    expect(invalidationHit(inv('oi_drop', { pct: 15, window: '24h' }), pos, m, now).hit).toBe(true);
    expect(invalidationHit(inv('oi_drop', { pct: 15, window: '1h' }), pos, m, now).hit).toBe(false);
    expect(invalidationHit(inv('custom_text', { text: 'x' }), pos, m, now).hit).toBe(false);
  });
});

describe('rule-based thesis drafter', () => {
  const d = new RuleBasedThesisDrafter();
  const ctx = { market: 'SOL', side: 'long' as const, entryPrice: 100, markPrice: 100, liqPrice: 70, dailyStdevPct: 4 };
  it('keeps the words and extracts horizon, target and conditions', async () => {
    const r = await d.draft({ ...ctx, text: 'Long for 3 days, target 120. Wrong if it breaks below 92 or OI drops 10%. Out if nothing happens in 2 days.' });
    expect(r.reasoning).toMatch(/^Long for 3 days/);
    expect(r.horizon).toEqual({ days: 3 });
    expect(r.target).toBe(120);
    expect(r.invalidations.map((i) => [i.type, i.origin])).toEqual([
      ['price_level', 'from_text'],
      ['time_elapsed', 'from_text'],
      ['oi_drop', 'from_text'],
    ]);
    expect(r.invalidations[1]!.params).toEqual({ hours: 48 });
  });
  it('suggests a volatility-based level when none is given, inside liquidation', async () => {
    const r = await d.draft({ ...ctx, text: 'Just feels strong.' });
    expect(r.horizon).toBeNull();
    const lvl = r.invalidations.find((i) => i.type === 'price_level')!;
    expect(lvl.origin).toBe('suggested');
    expect(lvl.params).toEqual({ price: 92, direction: 'below' });
    expect(r.notes.length).toBeGreaterThan(0);
  });
  it('ignores a level on the wrong side for a short', async () => {
    const r = await d.draft({ ...ctx, side: 'short', liqPrice: 130, text: 'Short, stop above 108, also it could go below 90' });
    expect(r.invalidations[0]).toMatchObject({ type: 'price_level', params: { price: 108, direction: 'above' }, origin: 'from_text' });
  });
});
