import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkAdvice } from '../src/agent/guard.js';
import { FixtureLlm, type Llm, type LlmRequest, type LlmResult } from '../src/agent/llm.js';
import { Harness } from '../src/sim/harness.js';

const START = '2026-12-01T12:00:00.000Z';
const markets = { SOL: { price: 100, dailyStdevPct: 4 }, BTC: { price: 50_000, dailyStdevPct: 3 }, ETH: { price: 2_000, dailyStdevPct: 4 } };

async function openLong(h: Harness, leverage = 3, thesis?: Record<string, unknown>) {
  const r = await h.trade('SOL', 'long', 100, leverage);
  if (thesis) expect((await h.call('PUT', `/positions/${r.position_id}/thesis`, thesis)).status).toBe(200);
  await h.services.engine.drain();
  return r.position_id as string;
}

const THESIS = {
  reasoning: 'SOL holds the range after the unlock; wrong if it loses 80. Holding for two weeks.',
  horizon: { days: 14 },
  invalidations: [{ type: 'price_level', params: { price: 80, direction: 'below' } }],
};

describe('alerts, feed and dismiss (templates, LLM off)', () => {
  let h: Harness;
  let pid: string;
  beforeAll(async () => {
    h = await new Harness(START).init(markets);
    await h.signIn();
    pid = await openLong(h, 3, THESIS);
  }, 60_000);
  afterAll(async () => h?.shutdown());

  it('writes a stored alert with evidence when abnormal_move fires', async () => {
    h.clock.advanceMinutes(120);
    h.feed.set('SOL', { price: 90 }); // -10% with a 4% daily stdev: 2.5 sd
    await h.tick();
    const feed = await h.call('GET', '/agent/feed');
    expect(feed.status).toBe(200);
    expect(feed.body.agent_enabled).toBe(true);
    const m = feed.body.messages.find((x: any) => x.kind === 'abnormal_move');
    expect(m).toBeTruthy();
    expect(m).toMatchObject({ type: 'alert', generator: 'template', severity: 'medium', notified: true, position_id: pid });
    expect(m.body).toMatch(/SOL moved -10\.0% in a day/);
    expect(m.body).toContain('Your line at 80.00 is');
    expect(m.body.length).toBeLessThanOrEqual(280);
    expect(m.body).not.toMatch(/\$/);
    expect(checkAdvice(m.body, [THESIS.reasoning]).ok).toBe(true);
    const sentences = m.body.replace(/"[^"]*"/g, 'Q').split(/(?<=[.!?])\s+/).length;
    expect(sentences).toBeGreaterThanOrEqual(2);
    expect(sentences).toBeLessThanOrEqual(5);
    expect(m.evidence.trigger.kind).toBe('abnormal_move');
    expect(m.evidence.trigger.data_snapshot.market.price).toBe(90);
    expect(m.evidence.tool_calls.map((c: any) => c.tool)).toEqual(['get_thesis', 'get_history_stats']);
    expect(m.evidence.fallback_reason).toBe('llm_off');
  });

  it('normal moves get no message', async () => {
    const feed = await h.call('GET', '/agent/feed');
    expect(feed.body.messages.some((x: any) => x.kind === 'normal_move')).toBe(false);
  });

  it('dismisses in one call and hides it from the default feed', async () => {
    const before = (await h.call('GET', '/agent/feed')).body.messages;
    const id = before[0].id;
    const d = await h.call('POST', `/agent/messages/${id}/dismiss`);
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ user_action: 'dismissed' });
    expect(d.body.dismissed_at).toBeTruthy();
    expect((await h.call('GET', '/agent/feed')).body.messages.find((x: any) => x.id === id)).toBeUndefined();
    expect((await h.call('GET', '/agent/feed?include_dismissed=true')).body.messages.find((x: any) => x.id === id)).toBeTruthy();
    expect((await h.call('POST', '/agent/messages/00000000-0000-0000-0000-000000000000/dismiss')).status).toBe(404);
  });

  it('quiet hours mute medium alerts but never high severity', async () => {
    const r = await h.call('PUT', '/settings', { quiet_hours: { start: '00:00', end: '23:59', tz: 'UTC' } });
    expect(r.status).toBe(200);
    // Liquidation distance: 3x long from 100.02, liq ~68.4; within 15% at <= ~80.5
    h.clock.advanceMinutes(60);
    h.feed.set('SOL', { price: 79.5 });
    await h.tick();
    const msgs = (await h.call('GET', '/agent/feed')).body.messages;
    const liq = msgs.find((x: any) => x.kind === 'liq_distance');
    expect(liq).toMatchObject({ severity: 'high', notified: true, notify_reason: 'high_severity' });
    const inv = msgs.find((x: any) => x.kind === 'invalidation_hit');
    expect(inv).toMatchObject({ severity: 'high', notified: true });
    expect(inv.body).toMatch(/A line you set for your SOL long was reached/);
  });
});

describe('close check-in', () => {
  let h: Harness;
  let pid: string;
  beforeAll(async () => {
    h = await new Harness(START).init(markets);
    await h.signIn();
    pid = await openLong(h, 3, THESIS);
    h.clock.advanceMinutes(180);
    h.feed.set('SOL', { price: 94 }); // -6%, no invalidation hit
  }, 60_000);
  afterAll(async () => h?.shutdown());

  it('returns the compact card fast, in parallel with close/build', async () => {
    const t0 = Date.now();
    const [card, build] = await Promise.all([h.call('GET', `/positions/${pid}/close/checkin`), h.call('POST', `/positions/${pid}/close/build`, { pct: 100 })]);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(build.status).toBe(200);
    expect(card.status).toBe(200);
    const b = card.body;
    expect(b).toMatchObject({ show: true, reason: 'in_drawdown_no_invalidation', dismissible: true, close_proceeds_regardless: true });
    expect(b.card.thesis.in_your_words).toBe(THESIS.reasoning);
    expect(b.card.invalidation.status).toBe('not_hit');
    expect(b.card.invalidation.conditions[0]).toMatchObject({ type: 'price_level', status: 'active' });
    expect(b.card.move.since_entry_pct).toBeCloseTo(-6.02, 1);
    expect(b.card.move.in_daily_stdevs).toBeCloseTo(-1.5, 1);
    expect(b.card.changes_since_entry.length).toBeGreaterThanOrEqual(2);
    expect(b.card.liquidation.distance_pct).toBeGreaterThan(20);
    expect(b.message).toMatchObject({ kind: 'close_checkin', type: 'checkin', generator: 'template' });
    expect(b.message.body).toContain(`you wrote: "SOL holds the range`);
    expect(checkAdvice(b.message.body, [THESIS.reasoning]).ok).toBe(true);
    expect(b.generated_in_ms).toBeLessThan(2000);
  });

  it('reuses the recent check-in instead of adding another message', async () => {
    await h.call('GET', `/positions/${pid}/close/checkin`);
    const feed = (await h.call('GET', '/agent/feed')).body.messages.filter((m: any) => m.kind === 'close_checkin');
    expect(feed).toHaveLength(1);
  });

  it('is not shown when checkins are off, and the close still works', async () => {
    await h.call('PUT', '/settings', { checkins_enabled: false });
    const r = await h.call('GET', `/positions/${pid}/close/checkin`);
    expect(r.body).toMatchObject({ show: false, reason: 'checkins_off', message: null });
    await h.call('PUT', '/settings', { checkins_enabled: true });
  });

  it('is not shown once an invalidation is hit, or when not in drawdown', async () => {
    h.feed.set('SOL', { price: 101 });
    expect((await h.call('GET', `/positions/${pid}/close/checkin`)).body.reason).toBe('not_in_drawdown');
    h.feed.set('SOL', { price: 79 });
    expect((await h.call('GET', `/positions/${pid}/close/checkin`)).body.reason).toBe('invalidation_hit');
    expect((await h.call('GET', '/positions/00000000-0000-0000-0000-000000000000/close/checkin')).status).toBe(404);
  });
});

/** An LLM that answers after a delay (to test the time budget). */
class SlowLlm implements Llm {
  readonly mode = 'live' as const;
  calls: LlmRequest[] = [];
  constructor(
    private readonly ms: number,
    private readonly text: string,
  ) {}
  async complete(req: LlmRequest): Promise<LlmResult> {
    this.calls.push(req);
    await new Promise((r) => setTimeout(r, this.ms));
    return { text: this.text, model: 'test-model', source: 'live', usage: { requests: 1, input_tokens: 10, output_tokens: 10, cache_read_tokens: 0, cost_usd: 0 }, latency_ms: this.ms, tool_calls: [], stop_reason: 'end_turn' };
  }
  stats() {
    return { mode: this.mode, requests: this.calls.length, input_tokens: 0, output_tokens: 0, cost_usd: 0, models: { fast: 'test-fast', smart: 'test-smart', strong: 'test-strong' } };
  }
}

describe('check-in time budget with a slow model', () => {
  let h: Harness;
  let pid: string;
  const llm = new SlowLlm(600, 'You wrote "SOL holds the range". None of your invalidation conditions has been hit. A move like this happens about once every 9 days for SOL.');
  beforeAll(async () => {
    h = await new Harness(START).init(markets, { llm, checkinBudgetMs: 150 });
    await h.signIn();
    pid = await openLong(h, 3, THESIS);
    h.clock.advanceMinutes(60);
    h.feed.set('SOL', { price: 94 });
  }, 60_000);
  afterAll(async () => h?.shutdown());

  it('answers with the template inside the budget, then stores the model text for the next read', async () => {
    const t0 = Date.now();
    const r = await h.call('GET', `/positions/${pid}/close/checkin`);
    expect(Date.now() - t0).toBeLessThan(600);
    expect(r.body.message.generator).toBe('template');
    expect(llm.calls[0]!.tier).toBe('strong');
    await h.services.checkins.drain();
    const again = await h.call('GET', `/positions/${pid}/close/checkin`);
    expect(again.body.message.generator).toBe('llm');
    expect(again.body.message.body).toContain('None of your invalidation conditions');
    expect(llm.calls).toHaveLength(1); // reused, not called again
  });
});

describe('recorded LLM responses (fixture mode) and the advice guard', () => {
  let h: Harness;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'sine-llm-'));
    const fx = (key: string, purpose: string, text: string, tool_calls: unknown[] = []) =>
      writeFileSync(
        path.join(dir, `${key.replace(/[^a-z0-9_-]+/gi, '_')}.json`),
        JSON.stringify({ key, purpose, model: 'claude-haiku-5-5', recorded_at: START, text, tool_calls, usage: { requests: 1, input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cost_usd: 0 }, user_prompt: '' }),
      );
    fx('alert:abnormal_move', 'alert', 'SOL fell 10% in a day, about 2.5 typical daily moves. Your invalidation at 80 is still 11% below the price.', [{ name: 'get_price', input: { market: 'SOL' } }]);
    fx('alert:liq_distance', 'alert', 'SOL is close to your liquidation price. You should close the position now.');
    fx('thesis_draft', 'thesis_draft', '{"horizon_days": 14, "target": 120, "invalidations": [{"type": "price_level", "params": {"price": 80, "direction": "below"}, "origin": "from_text", "why": "You said 80 would prove it wrong."}, {"type": "price_level", "params": {"price": 150, "direction": "below"}, "origin": "suggested", "why": "Wrong side."}], "notes": []}');
    h = await new Harness(START).init(markets, { llm: new FixtureLlm(dir) });
    await h.signIn();
    await openLong(h, 3, THESIS);
  }, 60_000);
  afterAll(async () => h?.shutdown());

  it('uses a recorded response that passes the guard, re-running its tool calls as evidence', async () => {
    h.clock.advanceMinutes(120);
    h.feed.set('SOL', { price: 90 });
    await h.tick();
    const m = (await h.call('GET', '/agent/feed')).body.messages.find((x: any) => x.kind === 'abnormal_move');
    expect(m).toMatchObject({ generator: 'llm', model: 'claude-haiku-5-5' });
    expect(m.evidence.tool_calls.map((c: any) => c.tool)).toContain('get_price');
    expect(m.evidence.llm.source).toBe('fixture');
  });

  it('falls back to the template when the text fails the advice guard', async () => {
    h.clock.advanceMinutes(60);
    h.feed.set('SOL', { price: 80.2 });
    await h.tick();
    const m = (await h.call('GET', '/agent/feed')).body.messages.find((x: any) => x.kind === 'liq_distance');
    expect(m.generator).toBe('template');
    expect(m.evidence.fallback_reason).toMatch(/^guard:/);
    expect(m.body).not.toMatch(/should/i);
  });

  it('drafts a thesis with the model and drops invalid suggestions', async () => {
    const pos = (await h.call('GET', '/positions')).body.positions[0];
    const d = await h.call('POST', `/positions/${pos.id}/thesis/draft`, { text: 'Range trade for two weeks, wrong below 80, target 120.' });
    expect(d.status).toBe(200);
    expect(d.body.drafter).toBe('llm:claude-haiku-5-5');
    expect(d.body.saved).toBe(false);
    expect(d.body.draft.horizon).toEqual({ days: 14 });
    expect(d.body.draft.invalidations).toHaveLength(1);
    expect(d.body.draft.invalidations[0].params).toEqual({ price: 80, direction: 'below' });
  });
});

describe('advice guard', () => {
  it('flags advice and predictions, allows facts and the user’s own words', () => {
    for (const bad of [
      'You should sell now.',
      'I recommend reducing your size.',
      'Consider closing the position.',
      'SOL is likely to bounce from here.',
      'This is a good time to buy.',
      'Hold. Do not panic.',
      'Buy the dip.',
    ]) {
      expect(checkAdvice(bad).ok, bad).toBe(false);
    }
    expect(checkAdvice('SOL fell 9% in 24 hours. None of your invalidation conditions has been hit.').ok).toBe(true);
    expect(checkAdvice('12 of the top 50 hold SOL. Short positions total $50.4M against $3.3M long. Short side entries average $78.53.').ok).toBe(true);
    expect(checkAdvice('Funding is negative. Short it here.').ok).toBe(false);
    expect(checkAdvice('Short SOL now.').ok).toBe(false);
    expect(checkAdvice('Your thesis: "I think SOL will rise to 150". SOL is 3% below entry.', ['I think SOL will rise to 150']).ok).toBe(true);
  });
});
