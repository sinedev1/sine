import { describe, expect, it } from 'vitest';
import { Harness, runScenario } from '../src/sim/harness.js';
import { SCENARIOS, recordedSolScenario } from '../src/sim/scenarios.js';

describe('scripted price paths fire exactly the expected triggers', () => {
  for (const s of SCENARIOS) {
    it(`${s.name}: ${s.description}`, async () => {
      const r = await runScenario(s);
      expect(r.firedKinds).toEqual(s.expect.fired);
      expect(r.notifiedKinds).toEqual(s.expect.notified);
      if (s.expect.position_status) expect(r.positionStatus).toBe(s.expect.position_status);
      for (const t of r.fired) {
        expect(t.dataSnapshot).toBeTruthy();
        if (t.kind === 'normal_move') expect(t.notify).toBe(false);
      }
    }, 60_000);
  }

  it('replays a recorded SOL path deterministically (same result twice)', async () => {
    const a = await runScenario(recordedSolScenario());
    const b = await runScenario(recordedSolScenario());
    expect(a.firedKinds).toEqual(['normal_move', 'normal_move', 'abnormal_move', 'invalidation_hit']);
    expect(a.notifiedKinds).toEqual(['abnormal_move', 'invalidation_hit']);
    expect(b.firedKinds).toEqual(a.firedKinds);
    expect(b.fired.map((t) => t.firedAt)).toEqual(a.fired.map((t) => t.firedAt));
  }, 120_000);
});

describe('trigger snapshots carry the data they fired on', () => {
  it('liq_distance snapshots name the level and the distance', async () => {
    const r = await runScenario(SCENARIOS.find((s) => s.name === 'near_liquidation')!);
    const [warn, crit] = r.fired;
    expect(warn!.dataSnapshot).toMatchObject({ level: 'warn', level_pct: 15 });
    expect(crit!.dataSnapshot).toMatchObject({ level: 'critical', level_pct: 7 });
    expect((crit!.dataSnapshot.position as any).liq_distance_pct).toBeLessThanOrEqual(7);
    expect((crit!.dataSnapshot.position as any).liq_price).toBeCloseTo(82.07, 1);
    expect(crit!.notifyReason).toBe('high_severity');
  }, 60_000);

  it('invalidation_hit marks the condition hit with what was observed', async () => {
    const s = SCENARIOS.find((x) => x.name === 'real_invalidation')!;
    const r = await runScenario(s);
    expect(r.fired[0]!.dataSnapshot.invalidation).toMatchObject({ type: 'price_level', observed: { mark_price: 94.5, level: 95 } });
  }, 60_000);

  it('quiet hours suppress medium triggers with a reason', async () => {
    const r = await runScenario(SCENARIOS.find((s) => s.name === 'quiet_hours')!);
    expect(r.fired[0]).toMatchObject({ kind: 'funding_extreme', notify: false, notifyReason: 'quiet_hours' });
  }, 60_000);
});

describe('the agent never delays a trade', () => {
  it('close/build and confirm return while the close check-in is still running', async () => {
    const h = await new Harness('2026-12-01T12:00:00.000Z').init({ SOL: { price: 100, dailyStdevPct: 10 }, BTC: { price: 1000 }, ETH: { price: 1000 } });
    try {
      await h.signIn();
      const o = await h.trade('SOL', 'long', 100, 3);
      h.feed.set('SOL', { price: 95 });
      // Make the agent's close evaluation slow.
      const engine = h.services.engine;
      const real = engine.evaluateClose.bind(engine);
      let finished = false;
      engine.evaluateClose = async (...args) => {
        await new Promise((r) => setTimeout(r, 1500));
        const out = await real(...args);
        finished = true;
        return out;
      };
      const t0 = Date.now();
      const b = await h.call('POST', `/positions/${o.position_id}/close/build`, { pct: 100 });
      const c = await h.call('POST', '/tx/confirm', { reference: b.body.reference });
      const elapsed = Date.now() - t0;
      expect(b.status).toBe(200);
      expect(c.status).toBe(200);
      expect(c.body.position.status).toBe('closed');
      expect(elapsed).toBeLessThan(1500);
      expect(finished).toBe(false);
      await engine.drain();
      expect(finished).toBe(true);
      // The check-in was evaluated on the position as it was when the close was requested.
      expect(h.fired.map((t) => t.kind)).toEqual(['close_in_drawdown']);
    } finally {
      await h.shutdown();
    }
  }, 60_000);

  it('a failing agent check does not fail the close', async () => {
    const h = await new Harness('2026-12-01T12:00:00.000Z').init({ SOL: { price: 100, dailyStdevPct: 10 }, BTC: { price: 1000 }, ETH: { price: 1000 } });
    try {
      await h.signIn();
      const o = await h.trade('SOL', 'long', 100, 3);
      h.services.engine.evaluateClose = async () => {
        throw new Error('agent down');
      };
      const r = await h.close(o.position_id);
      expect(r.status).toBe(200);
      await h.services.engine.drain();
    } finally {
      await h.shutdown();
    }
  }, 60_000);
});
