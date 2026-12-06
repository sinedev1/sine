import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

const userId = async () => (await h.services.db.query<{ id: string }>(`select id from users where wallet_address = $1`, [h.wallet])).rows[0]!.id;

describe('POST /agent/calc', () => {
  let pos = '';

  it('compares leverages with the venue quote, and says which are above the market maximum', async () => {
    const r = await h.call('POST', '/agent/calc', { kind: 'compare_leverage', market: 'sol', side: 'long', margin_usd: 100, leverages: [10, 2, 50] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ as_of: '2026-12-01T12:00:00.000Z', kind: 'compare_leverage', title: 'SOL long with $100 margin', columns: ['2×', '10×'] });
    expect(r.body.rows.map((x: any) => x.label)).toEqual(['Position size', 'Liquidation price', 'Move to liquidation', '1% against you', '5% against you', 'Funding a day', 'Fee to open']);
    expect(r.body.rows[0].cells).toEqual(['$200', '$1,000']);
    expect(r.body.note).toMatch(/50× is above the 20× this market allows\.$/);
    const bad = await h.call('POST', '/agent/calc', { kind: 'compare_leverage', market: 'SOL', side: 'long', margin_usd: 100, leverages: [50] });
    expect(bad.status).toBe(400);
    expect((await h.call('POST', '/agent/calc', { kind: 'compare_leverage', market: 'NOPE', side: 'long', margin_usd: 100, leverages: [2] })).status).toBe(400);
    expect((await h.call('POST', '/agent/calc', { kind: 'compare_leverage', market: 'SOL', side: 'long', margin_usd: 100, leverages: [1, 2, 3, 4, 5] })).status).toBe(400);
  });

  it('partial close, funding cost and stress for an open position', async () => {
    pos = (await h.trade('SOL', 'long', 100, 10)).position_id;
    const pc = await h.call('POST', '/agent/calc', { kind: 'partial_close', position_id: pos, close_pct: 50 });
    expect(pc.status).toBe(200);
    expect(pc.body.title).toBe('Close 50% of your SOL long');
    const liq = pc.body.rows.find((x: any) => x.label === 'Liquidation price').cells;
    expect(liq[0]).toBe(liq[1]); // margin goes down in proportion: the line stays
    expect(pc.body.rows.find((x: any) => x.label === 'Margin').cells).toEqual(['$100', '$50']);
    expect(pc.body.rows.at(-1)).toMatchObject({ label: 'Realized on the part closed', pnl: true });

    const f = await h.call('POST', '/agent/calc', { kind: 'funding_cost', position_id: pos, hours: 72 });
    expect(f.body.title).toBe('Funding on your SOL long over 3 days');
    expect(f.body.rows[0].cells).toEqual(['0.0010% an hour', 'Not enough history']);
    expect(f.body.rows[1].cells[0]).toMatch(/^Pays \$0\.72$/);

    const hypo = await h.call('POST', '/agent/calc', { kind: 'funding_cost', market: 'SOL', side: 'short', notional_usd: 1000, hours: 24 });
    expect(hypo.body.title).toBe('Funding on a $1,000 SOL short over 1 day');
    expect(hypo.body.rows[1].cells[0]).toBe('Receives $0.24');
    expect((await h.call('POST', '/agent/calc', { kind: 'funding_cost', hours: 24 })).status).toBe(400);

    const s = await h.call('POST', '/agent/calc', { kind: 'stress', position_id: pos });
    expect(s.body.columns).toEqual(['Price', 'Open result', 'To liquidation']);
    expect(s.body.rows.map((x: any) => x.label)).toEqual(['Now', '−10%', '−5%', '−2%', '+2%', '+5%', '+10%']);
    expect(s.body.rows[1]).toMatchObject({ tone: 'warn' });
    expect(s.body.rows[1].cells[2]).toBe('Liquidated');

    const all = await h.call('POST', '/agent/calc', { kind: 'stress', moves_pct: [-3] });
    expect(all.body).toMatchObject({ title: 'Your SOL long if prices move', columns: ['Open result', 'Nearest liquidation'] });
  });

  it('404s for a position that is not open or not yours; leaves results out while P&L is hidden', async () => {
    expect((await h.call('POST', '/agent/calc', { kind: 'partial_close', position_id: '00000000-0000-0000-0000-000000000000', close_pct: 50 })).status).toBe(404);
    expect((await h.call('POST', '/agent/calc', { kind: 'partial_close', position_id: 'phoenix:0:SOL', close_pct: 50 })).status).toBe(404);
    await h.call('PUT', '/settings', { hide_pnl: 'positions' });
    const pc = await h.call('POST', '/agent/calc', { kind: 'partial_close', position_id: pos, close_pct: 50 });
    expect(pc.body.rows.some((x: any) => x.pnl)).toBe(false);
    const s = await h.call('POST', '/agent/calc', { kind: 'stress', position_id: pos });
    expect(s.body.columns).toEqual(['Price', 'To liquidation']);
    await h.call('PUT', '/settings', { hide_pnl: 'show' });
  });

  it('the chat tool returns the same table, with its summary', async () => {
    const s = new ToolSession(h.services as never, await userId());
    const out = (await s.run('calculate', { kind: 'partial_close', position_id: pos, close_pct: 50 })) as any;
    const api = (await h.call('POST', '/agent/calc', { kind: 'partial_close', position_id: pos, close_pct: 50 })).body;
    const { summary, ...table } = out;
    expect(table).toEqual(api);
    expect(summary).toMatch(/^Closing 50% leaves /);
    expect(((await s.run('calculate', { kind: 'partial_close' })) as any).error).toMatch(/^invalid calculate input/);
  });

  it('chat: one message per calculator carries the table as a calc card', async () => {
    const cases: Array<[string, string]> = [
      ['What if I close half?', 'partial_close'],
      ['Compare leverage', 'compare_leverage'],
      ['What will funding cost me over 3 days?', 'funding_cost'],
      ['Stress test', 'stress'],
    ];
    for (const [message, kind] of cases) {
      const r = await h.call('POST', '/agent/chat', { message, position_id: pos });
      expect(r.status).toBe(200);
      const card = r.body.reply.cards[0];
      expect(card).toMatchObject({ type: 'calc', kind });
      expect(card).not.toHaveProperty('summary');
      expect(Array.isArray(card.rows) && card.rows.length > 0).toBe(true);
      if (r.body.reply.generator === 'template') expect(r.body.reply.text.length).toBeGreaterThan(20);
    }
    const hist = (await h.call('GET', '/agent/chat?limit=2')).body.messages;
    expect(hist[1].cards[0].type).toBe('calc');
  });

  it('chat: challenge my plan asks questions from code checks, and drafts a plan from the trader’s words', async () => {
    const a = await h.call('POST', '/agent/chat', { message: 'Challenge my plan', position_id: pos });
    expect(a.status).toBe(200);
    expect(a.body.reply.generator).toBe('template');
    expect(a.body.reply.text).toBe('There is no plan for this SOL long. What would tell you the idea is wrong, and how long will you give it?');
    expect(a.body.reply.actions).toEqual([{ type: 'write_plan', label: 'Write a plan for SOL', position_id: pos }]);

    const b = await h.call('POST', '/agent/chat', { message: 'challenge my plan: wrong if it loses 90, holding for 3 days', position_id: pos });
    expect(b.body.reply.text).toMatch(/^A few things your plan does not say yet\. Your line at \$90\.00 is past the liquidation price of \$9\d\.\d\d/);
    expect(b.body.reply.text).toMatch(/funding over the 3 days left in your plan/);
    expect(b.body.reply.actions).toEqual([
      {
        type: 'write_plan',
        label: 'Turn this into a plan',
        position_id: pos,
        draft: { text: 'wrong if it loses 90, holding for 3 days', wrong_if: [{ type: 'price_level', params: { price: 90, direction: 'below' } }], hold_hours: 72 },
      },
    ]);
    // Nothing was saved.
    expect((await h.call('GET', `/positions/${pos}/thesis`)).body).toEqual({ position_id: pos, thesis: null });

    // With a saved plan inside the rules: the flag works without the words.
    await h.call('PUT', `/positions/${pos}/thesis`, { reasoning: 'Breakout', horizon: { days: 1 }, invalidations: [{ type: 'price_level', params: { price: 95, direction: 'below' } }] });
    const c = await h.call('POST', '/agent/chat', { message: 'What do you think?', position_id: pos, challenge: true });
    expect(c.body.reply.text).toBe('I checked your plan for a line where it is wrong, a time limit, the liquidation price, your own rules and funding over its horizon. Nothing stood out.');
    expect(c.body.reply.actions).toEqual([]);
  });
});

describe('memory', () => {
  let note = '';

  it('lists notes (empty) and the settings the agent follows', async () => {
    const r = await h.call('GET', '/agent/memory');
    expect(r.status).toBe(200);
    expect(r.body.groups[0]).toEqual({ key: 'notes', title: 'Notes', items: [] });
    const prefs = r.body.groups.find((g: any) => g.key === 'preferences');
    expect(prefs.items.map((x: any) => x.text)).toContain('Liquidation alerts at 15% and 7%');
    expect(prefs.items.every((x: any) => !x.editable && !x.removable)).toBe(true);
    expect(r.body.groups.find((g: any) => g.key === 'plans').items[0]).toMatchObject({ text: expect.stringMatching(/^SOL long: "Breakout" Wrong if: SOL at or below 95\.00\.$/), source: 'Your plan', editable: false });
  });

  it('adds, edits and removes a note; refuses secrets; derived items are read-only', async () => {
    const a = await h.call('POST', '/agent/memory', { text: 'i only trade majors' });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ text: 'I only trade majors', source: 'Added by you', editable: true, removable: true, at: '2026-12-01T12:00:00.000Z' });
    note = a.body.id;
    const u = await h.call('PUT', `/agent/memory/${note}`, { text: 'I only trade BTC and SOL' });
    expect(u.body).toMatchObject({ id: note, text: 'I only trade BTC and SOL' });
    expect((await h.call('POST', '/agent/memory', { text: 'my seed phrase is apple banana' })).body.error.code).toBe('not_kept');
    await h.call('PUT', '/settings', { rules: { max_leverage: 5 } });
    const m = await h.call('GET', '/agent/memory');
    expect(m.body.groups.find((g: any) => g.key === 'rules').items).toEqual([{ id: 'rule:max_leverage', text: 'Maximum leverage 5×', source: 'Settings', at: expect.any(String), editable: false, removable: false }]);
    const ro = await h.call('DELETE', '/agent/memory/rule:max_leverage');
    expect(ro.status).toBe(400);
    expect(ro.body.error).toEqual({ code: 'read_only', message: 'This comes from your records, not a note. Change your rules in Settings.' });
    expect((await h.call('PUT', '/agent/memory/00000000-0000-0000-0000-000000000000', { text: 'x' })).status).toBe(404);
  });

  it('the chat is given the notes and rules; "remember that ..." keeps a note; a removed note is no longer given', async () => {
    h.clock.advanceMinutes(1);
    const r = await h.call('POST', '/agent/chat', { message: 'Remember that I never hold over the weekend.' });
    expect(r.body.reply.text).toBe(`Noted. I'll keep this in mind: "I never hold over the weekend". You can change or remove it under What sine remembers.`);
    const notes = (await h.call('GET', '/agent/memory')).body.groups[0].items;
    expect(notes.map((x: any) => [x.text, x.source])).toEqual([
      ['I never hold over the weekend', 'You asked in chat'],
      ['I only trade BTC and SOL', 'Added by you'],
    ]);
    const s = new ToolSession(h.services as never, await userId());
    const mem = (await s.run('get_user_memory', {})) as any;
    expect(mem.notes.map((x: any) => x.value)).toEqual(['I never hold over the weekend', 'I only trade BTC and SOL']);
    expect(mem.your_rules).toMatchObject({ max_leverage: 5, max_margin_usd: null });
    expect((await h.call('DELETE', `/agent/memory/${note}`)).status).toBe(204);
    expect((await h.call('DELETE', `/agent/memory/${note}`)).status).toBe(404);
    const after = (await s.run('get_user_memory', {})) as any;
    expect(after.notes.map((x: any) => x.value)).toEqual(['I never hold over the weekend']);
    await h.call('PUT', '/settings', { rules: { max_leverage: null } });
  });
});

describe('overview: a fired watch', () => {
  it('appears as a watch item while it holds', async () => {
    const d = (await h.call('POST', '/watches/draft', { text: 'Tell me if SOL funding gets unusually high' })).body.watch;
    const w = await h.call('POST', '/watches', d);
    h.feed.set('SOL', { fundingPercentile: 97 });
    await h.tick();
    const o = await h.call('GET', '/agent/overview');
    const item = o.body.items.find((x: any) => x.kind === 'watch');
    expect(item).toEqual({
      id: `watch:${w.body.id}`,
      kind: 'watch',
      tone: 'notice',
      title: 'Something you asked to watch',
      body: 'SOL funding is 0.0010% an hour, higher than 97% of its last 30 days. You asked: "Tell me if SOL funding gets unusually high"',
      action: { type: 'open_market', symbol: 'SOL', label: 'Open SOL' },
    });
    h.feed.set('SOL', { fundingPercentile: 50 });
    await h.tick();
    expect((await h.call('GET', '/agent/overview')).body.items.some((x: any) => x.kind === 'watch')).toBe(false);
  });
});
