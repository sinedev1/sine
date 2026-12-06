import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Llm, LlmRequest, LlmResult } from '../src/agent/llm.js';
import { ToolSession } from '../src/agent/tools.js';
import { Harness } from '../src/sim/harness.js';

let h: Harness;

beforeAll(async () => {
  h = await new Harness('2026-12-01T12:00:00.000Z').init({
    SOL: { price: 100, dailyStdevPct: 5, fundingRatePctPerHour: 0.001, fundingPercentile: 50 },
    BTC: { price: 50_000, dailyStdevPct: 3 },
  });
  await h.signIn();
}, 60_000);
afterAll(async () => h?.shutdown());

/** A model stand-in for the watch draft: answers through the final tool with whatever the test sets. */
class DraftLlm implements Llm {
  readonly mode = 'live' as const;
  calls: LlmRequest[] = [];
  final: Record<string, unknown> | null = null;
  async complete(req: LlmRequest): Promise<LlmResult | null> {
    this.calls.push(req);
    if (!this.final) return null;
    return { text: '', model: 'stub', source: 'live', usage: { requests: 1, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cost_usd: 0 }, latency_ms: 0, tool_calls: [], stop_reason: 'tool_use', final_input: this.final };
  }
  stats() {
    return { mode: this.mode, requests: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, models: { fast: 'stub', smart: 'stub', strong: 'stub' } };
  }
}

describe('watches', () => {
  let id = '';

  it('drafts a watch from plain words without saving it', async () => {
    const r = await h.call('POST', '/watches/draft', { text: 'Tell me if SOL funding gets unusually high' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      understood: true,
      note: null,
      watch: {
        text: 'Tell me if SOL funding gets unusually high',
        summary: 'SOL funding above the top 10% of its last 30 days',
        rule: { metric: 'funding', market: 'SOL', position_id: null, op: 'above', value: 90, window: '30d', unit: 'percentile' },
      },
    });
    expect((await h.call('GET', '/watches')).body).toEqual({ watches: [] });
  });

  it('says what it can watch when it cannot understand', async () => {
    const r = await h.call('POST', '/watches/draft', { text: 'tell me when the news turns bullish' });
    expect(r.body).toMatchObject({ understood: false, watch: null });
    expect(r.body.note).toMatch(/^sine can watch funding, price/);
  });

  it('reads a price level and the side of it from the current price', async () => {
    const r = await h.call('POST', '/watches/draft', { text: 'let me know when SOL hits $120' });
    expect(r.body.watch.rule).toMatchObject({ metric: 'price', market: 'SOL', op: 'above', value: 120 });
    expect(r.body.watch.summary).toBe('SOL price above $120.00');
  });

  it('uses the model when it agrees with the rules, and the rules when it does not', async () => {
    const llm = new DraftLlm();
    const svc = h.services.watches as unknown as { deps: { llm: Llm } };
    const old = svc.deps.llm;
    svc.deps.llm = llm;
    try {
      llm.final = { understood: true, metric: 'open_interest_change', market: 'BTC', op: 'above', value: 8, window: '1h', unit: '%' };
      const a = await h.call('POST', '/watches/draft', { text: 'ping me when bitcoin positioning jumps 8% within an hour' });
      expect(a.body.watch.rule).toEqual({ metric: 'open_interest_change', market: 'BTC', position_id: null, op: 'above', value: 8, window: '1h', unit: '%' });
      expect(llm.calls[0]!.purpose).toBe('watch_draft');
      // The model says price; the parser reads funding: the parser wins.
      llm.final = { understood: true, metric: 'price', market: 'SOL', op: 'above', value: 1, unit: 'usd' };
      const b = await h.call('POST', '/watches/draft', { text: 'Tell me if SOL funding gets unusually high' });
      expect(b.body.watch.rule.metric).toBe('funding');
      // An invalid model rule (unknown market) is dropped.
      llm.final = { understood: true, metric: 'price', market: 'NOPE', op: 'above', value: 1, unit: 'usd' };
      expect((await h.call('POST', '/watches/draft', { text: 'tell me about the weather' })).body.understood).toBe(false);
    } finally {
      svc.deps.llm = old;
    }
  });

  it('saves a confirmed watch, lists it and shows it first in what the agent watches', async () => {
    const d = (await h.call('POST', '/watches/draft', { text: 'Tell me if SOL funding gets unusually high' })).body.watch;
    const r = await h.call('POST', '/watches', d);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ text: d.text, summary: d.summary, rule: d.rule, paused: false, last_fired_at: null });
    id = r.body.id;
    expect((await h.call('GET', '/watches')).body.watches.map((w: any) => w.id)).toEqual([id]);
    const o = await h.call('GET', '/agent/overview');
    expect(o.body.watching[0]).toEqual({ id: `watch:${id}`, title: d.summary, detail: `You asked: "${d.text}"`, market: 'SOL', position_id: null });
  });

  it('rejects a rule it cannot watch', async () => {
    const r = await h.call('POST', '/watches', { text: 'x', rule: { metric: 'price', market: 'NOPE', position_id: null, op: 'above', value: 1, window: null, unit: 'usd' } });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('invalid_rule');
  });

  it('fires once when the rule becomes true, writes a feed message, and re-arms when it is false again', async () => {
    await h.tick();
    expect((await h.call('GET', '/watches')).body.watches[0].last_fired_at).toBeNull();
    h.feed.set('SOL', { fundingPercentile: 96 });
    await h.tick();
    const feed = (await h.call('GET', '/agent/feed')).body;
    const msgs = (feed.messages ?? feed).filter((m: any) => m.kind === 'watch');
    expect(msgs).toHaveLength(1);
    expect(msgs[0].title).toBe('Something you asked to watch');
    expect(msgs[0].body).toBe('SOL funding is 0.0010% an hour, higher than 96% of its last 30 days. You asked: "Tell me if SOL funding gets unusually high"');
    expect((await h.call('GET', '/watches')).body.watches[0].last_fired_at).toBe('2026-12-01T12:00:00.000Z');
    // Still true: no second message.
    h.clock.advanceMinutes(120);
    await h.tick();
    const count = async () => ((await h.call('GET', '/agent/feed')).body.messages ?? []).filter((m: any) => m.kind === 'watch').length;
    expect(await count()).toBe(1);
    // False, then true again: fires again.
    h.feed.set('SOL', { fundingPercentile: 50 });
    await h.tick();
    h.feed.set('SOL', { fundingPercentile: 97 });
    await h.tick();
    expect(await count()).toBe(2);
  });

  it('pauses, resumes and removes', async () => {
    const p = await h.call('PUT', `/watches/${id}`, { paused: true });
    expect(p.body.paused).toBe(true);
    expect((await h.call('GET', '/agent/overview')).body.watching[0].detail).toBe('Paused');
    expect((await h.call('PUT', `/watches/${id}`, { paused: false })).body.paused).toBe(false);
    expect((await h.call('DELETE', `/watches/${id}`)).status).toBe(204);
    expect((await h.call('DELETE', `/watches/${id}`)).status).toBe(404);
    expect((await h.call('PUT', '/watches/00000000-0000-0000-0000-000000000000', { paused: true })).status).toBe(404);
    h.feed.set('SOL', { fundingPercentile: 50 });
  });

  it('watches a position by the id the app knows', async () => {
    const pos = await h.trade('SOL', 'long', 100, 10);
    const d = await h.call('POST', '/watches/draft', { text: 'warn me if my SOL long gets within 12% of liquidation' });
    expect(d.body.watch.rule).toMatchObject({ metric: 'liq_distance', market: 'SOL', position_id: pos.position_id, op: 'below', value: 12 });
    expect(d.body.watch.summary).toBe('Your SOL long within 12% of liquidation');
    const w = await h.call('POST', '/watches', d.body.watch);
    await h.tick();
    const msgs = ((await h.call('GET', '/agent/feed')).body.messages ?? []).filter((m: any) => m.kind === 'watch' && m.position_id === pos.position_id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].body).toMatch(/^Your SOL long is \d\.\d% from liquidation, inside the 12% you set\./);
    await h.call('DELETE', `/watches/${w.body.id}`);
    await h.close(pos.position_id);
  });

  it('chat offers a confirm card when asked to be told about something, and saves nothing', async () => {
    const r = await h.call('POST', '/agent/chat', { message: 'Tell me if SOL funding gets unusually high' });
    expect(r.status).toBe(200);
    expect(r.body.reply.actions[0]).toEqual({
      type: 'confirm_watch',
      label: 'Watch this',
      watch: {
        text: 'Tell me if SOL funding gets unusually high',
        summary: 'SOL funding above the top 10% of its last 30 days',
        rule: { metric: 'funding', market: 'SOL', position_id: null, op: 'above', value: 90, window: '30d', unit: 'percentile' },
      },
    });
    if (r.body.reply.generator === 'template') expect(r.body.reply.text).toBe('I can watch for this: SOL funding above the top 10% of its last 30 days. It starts once you confirm below.');
    expect((await h.call('GET', '/watches')).body.watches).toEqual([]);
  });
});

describe('notable markets', () => {
  it('lists measurably unusual markets with the note, and an empty list is fine', async () => {
    const quiet = await h.call('GET', '/markets/notable');
    expect(quiet.status).toBe(200);
    expect(quiet.body).toMatchObject({ items: [], note: 'Selected for relevance, not predicted returns.' });
    // The readings are cached for a minute.
    (h.services.history as unknown as { notableCache: unknown }).notableCache = null;
    h.feed.set('BTC', { fundingPercentile: 98, fundingRatePctPerHour: 0.003 });
    const r = await h.call('GET', '/markets/notable');
    expect(r.body.items).toEqual([
      { symbol: 'BTC', tag: 'Funding', title: 'Funding near its 30-day high', body: 'BTC funding is 0.0030% an hour, higher than 98% of its last 30 days. Longs pay shorts.', held: false },
    ]);
    h.feed.set('BTC', { fundingPercentile: null, fundingRatePctPerHour: 0 });
  });
});

describe('daily brief', () => {
  it('has nothing to show on the first open; seen stores a baseline', async () => {
    const r = await h.call('GET', '/agent/brief?tz_offset_min=60');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ since: null, show: false, sections: [], hidden: false });
    expect(r.body.greeting).toMatch(/^Good (morning|afternoon|evening)\.$/);
    expect((await h.call('POST', '/agent/brief/seen')).status).toBe(204);
  });

  it('is quiet right after, then says what changed', async () => {
    const quiet = await h.call('GET', '/agent/brief');
    expect(quiet.body.show).toBe(false);
    expect(quiet.body.sections).toEqual([{ key: 'positions', title: 'Since your last visit', body: 'Nothing significant has changed.' }]);
    h.clock.advanceMinutes(300);
    const pos = await h.trade('SOL', 'short', 100, 2);
    const r = await h.call('GET', '/agent/brief?tz_offset_min=0');
    expect(r.body.show).toBe(true);
    expect(r.body.sections[0]).toEqual({ key: 'positions', title: 'Your positions', body: 'You opened a SOL short.' });
    expect(r.body.account.value_usd).toBeGreaterThan(0);
    await h.call('POST', '/agent/brief/seen');
    h.clock.advanceMinutes(300);
    h.feed.set('SOL', { price: 104 });
    const m = await h.call('GET', '/agent/brief');
    expect(m.body.sections.find((s: any) => s.key === 'market')).toEqual({ key: 'market', title: 'Markets you hold', body: 'SOL is up 4.0%, at $104.00.' });
    await h.close(pos.position_id);
  });
});

describe('fingerprint and replay', () => {
  it('says there are not enough trades under the minimum sample', async () => {
    const r = await h.call('GET', '/agent/fingerprint?days=90');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ period_days: 90, enough: false, stats: [], patterns: [], hidden: false });
    expect(r.body.trades).toBeGreaterThan(0);
  });

  it('replays a closed position, and 404s for one that is not yours', async () => {
    const closed = (await h.call('GET', '/positions?status=closed')).body;
    const list = closed.positions ?? closed;
    const id = list[0].id;
    const r = await h.call('GET', `/positions/${id}/replay`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ market: 'SOL' });
    expect(r.body.lines[0].label).toBe('Entry');
    expect(r.body.markers.map((m: any) => m.kind)).toContain('opened');
    expect(Array.isArray(r.body.candles)).toBe(true);
    expect((await h.call('GET', '/positions/00000000-0000-0000-0000-000000000000/replay')).status).toBe(404);
  });
});

describe('chat tools', () => {
  it('get_fingerprint and get_notable_markets return the same figures as the routes', async () => {
    const userId = (await h.call('GET', '/auth/me')).body.id as string;
    const s = new ToolSession({ ...h.services, venueAlways: false }, userId);
    const fp = (await s.run('get_fingerprint', { days: 30 })) as Record<string, unknown>;
    expect(fp).toMatchObject({ period_days: 30, enough: false });
    expect('hidden' in fp).toBe(false);
    const n = (await s.run('get_notable_markets', {})) as Record<string, unknown>;
    expect(n.note).toBe('Selected for relevance, not predicted returns.');
  });
});
