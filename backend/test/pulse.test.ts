import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/api/app.js';
import { MarketPulseSchema } from '../src/api/schemas.js';
import { checkAdvice } from '../src/agent/guard.js';
import { ToolSession } from '../src/agent/tools.js';
import { config } from '../src/config.js';
import { ASSETS } from '../src/market/assets.js';
import { CoinGeckoClient } from '../src/market/coingecko/client.js';
import type { CgRequest, Transport } from '../src/market/coingecko/transport.js';
import { FixtureHlTransport, HyperliquidClient, scanLeaderboardRows, type HlTransport, type LeaderboardRow } from '../src/market/hyperliquid.js';
import {
  aggregateTopTraders,
  COHORT_RULE,
  CohortPicker,
  compactPositions,
  crowdFrom,
  mapHlMarket,
  pulseReading,
  shortLabel,
  summarizeBook,
  summarizeFlow,
  summarizeSpotFlow,
  mergeTrades,
  thinFlowNote,
  TRADE_BUFFER_MAX,
  type CohortPosition,
} from '../src/market/pulse.js';
import { COHORT_TTL_MS, PulseService } from '../src/market/pulse-service.js';
import { UnknownMarketError } from '../src/market/service.js';
import { FIXTURES_DIR, HL_FIXTURES_DIR, buildServices, type Services } from '../src/services.js';

const fx = (name: string) => JSON.parse(readFileSync(path.join(HL_FIXTURES_DIR, name), 'utf8'));

const row = (address: string, accountValue: number, monthPnl: number, monthRoi: number): LeaderboardRow => ({
  ethAddress: address,
  accountValue: String(accountValue),
  windowPerformances: [
    ['day', { pnl: '1', roi: '0.01' }],
    ['month', { pnl: String(monthPnl), roi: String(monthRoi) }],
  ],
});

async function* chunked(text: string, size: number) {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}

describe('pulse maths (pure)', () => {
  it('picks the cohort: account value and positive month return, top N by month profit', () => {
    const p = new CohortPicker(3, 100_000);
    p.add(row('0xA', 50_000, 9_000_000, 2)); // too small
    p.add(row('0xB', 500_000, 8_000_000, -0.1)); // negative return
    p.add(row('0xC', 500_000, 100, 0.01));
    p.add(row('0xD', 200_000, 3_000, 0.5));
    p.add(row('0xE', 1_000_000, 50_000, 0.2));
    p.add(row('0xF', 1_000_000, 1_000, 0.2));
    expect(p.result()).toEqual([
      { rank: 1, address: '0xe', accountValueUsd: 1_000_000, monthPnlUsd: 50_000, monthRoiPct: 20 },
      { rank: 2, address: '0xd', accountValueUsd: 200_000, monthPnlUsd: 3_000, monthRoiPct: 50 },
      { rank: 3, address: '0xf', accountValueUsd: 1_000_000, monthPnlUsd: 1_000, monthRoiPct: 20 },
    ]);
    expect(COHORT_RULE).toMatch(/^The 50 Hyperliquid accounts with the highest profit over the last 30 days/);
  });

  it('maps our symbols to Hyperliquid coins, k-markets priced per 1000 tokens', () => {
    const [meta] = fx('metaAndAssetCtxs.json');
    expect(mapHlMarket('SOL', meta.universe)).toMatchObject({ coin: 'SOL', priceScale: 1 });
    expect(mapHlMarket('BONK', meta.universe)).toMatchObject({ coin: 'kBONK', priceScale: 1000 });
    expect(mapHlMarket('RAY', meta.universe)).toBeNull();
    expect(mapHlMarket('SOL', [{ name: 'SOL', isDelisted: true }])).toBeNull();
    const missing = ASSETS.filter((a) => !mapHlMarket(a.symbol, meta.universe)).map((a) => a.symbol);
    expect(missing).toEqual(['RAY']);
  });

  it('aggregates cohort positions: counts, dollars, size-weighted entries, largest first', () => {
    const pos = (szi: number, entryPx: number, value: number) => ({ szi, entryPx, leverage: 5, liquidationPx: null, unrealizedPnl: 10, positionValue: value });
    const m = (rank: number, positions: Record<string, ReturnType<typeof pos>>) => ({
      rank,
      address: `0x${String(rank).padStart(40, '0')}`,
      accountValueUsd: 1e6,
      monthPnlUsd: 1e5 / rank,
      monthRoiPct: 10,
      positions,
    });
    const b = aggregateTopTraders(
      [m(1, { SOL: pos(10, 100, 1_000) }), m(2, { SOL: pos(30, 120, 3_600) }), m(3, { SOL: pos(-20, 110, 2_200) }), m(4, { BTC: pos(1, 50_000, 50_000) })],
      'SOL',
      1,
      '2026-12-05T00:00:00.000Z',
    );
    expect(b).toMatchObject({ cohort_size: 4, long_count: 2, short_count: 1, flat_count: 1, long_usd: 4_600, short_usd: 2_200, avg_long_entry: 115, avg_short_entry: 110 });
    expect(b.long_share_pct).toBeCloseTo(67.6, 1);
    expect(b.traders.map((t) => t.rank)).toEqual([2, 3, 1]);
    expect(b.traders[1]).toMatchObject({ side: 'short', size_usd: 2_200, entry_price: 110, label: '0x0000…0003' });
    const empty = aggregateTopTraders([m(1, {})], 'SOL', 1, 'x');
    expect(empty).toMatchObject({ long_count: 0, short_count: 0, flat_count: 1, long_share_pct: null, avg_long_entry: null, traders: [] });
  });

  it('compacts clearinghouse states to the tracked coins and scales k-market prices', () => {
    const state = fx('clearinghouseState_0x3dc908374e11623d8eb9f07dfc7a2e5e803a54b0.json');
    const c = compactPositions(state, new Set(['SOL']));
    expect(Object.keys(c)).toEqual(['SOL']);
    expect(c.SOL!.szi).toBeLessThan(0);
    const b = aggregateTopTraders([{ rank: 1, address: '0xabc', accountValueUsd: 1, monthPnlUsd: 1, monthRoiPct: 1, positions: { kBONK: { szi: 1000, entryPx: 0.012, leverage: 3, liquidationPx: 0.006, unrealizedPnl: null, positionValue: 12 } } }], 'kBONK', 1000, 'x');
    expect(b.traders[0]).toMatchObject({ entry_price: 0.000012, liquidation_price: 0.000006, open_pnl_usd: null });
    expect(shortLabel('0x12ab567890123456789012345678901234569f3c')).toBe('0x12ab…9f3c');
  });

  it('summarizes perp flow, the book and DEX flow', () => {
    const t0 = Date.parse('2026-12-05T00:00:00Z');
    const flow = summarizeFlow(
      [
        { coin: 'SOL', side: 'B', px: '100', sz: '6', time: t0 },
        { coin: 'SOL', side: 'A', px: '100', sz: '4', time: t0 + 61_000 },
      ],
      1,
    );
    expect(flow).toEqual({ source: 'Hyperliquid', window_minutes: 2, trades: 2, buy_usd: 600, sell_usd: 400, buy_share_pct: 60, largest: { side: 'buy', usd: 600, price: 100, at: '2026-12-05T00:00:00.000Z' } });
    expect(summarizeFlow([], 1)).toMatchObject({ trades: 0, window_minutes: 1, buy_share_pct: null, largest: null });

    const book = summarizeBook({
      coin: 'SOL',
      time: t0,
      levels: [
        [{ px: '99.9', sz: '10', n: 1 }, { px: '98', sz: '100', n: 1 }],
        [{ px: '100.1', sz: '5', n: 1 }, { px: '102', sz: '100', n: 1 }],
      ],
    });
    expect(book.block).toMatchObject({ within_pct: 1, bid_usd: 999, ask_usd: 500.5, spread_bps: 20 });
    expect(book.block.bid_share_pct).toBeCloseTo(66.6, 1);
    expect(book.shallow).toBe(false);
    const real = summarizeBook(fx('l2Book_SOL.json'));
    expect(real.block.bid_usd).toBeGreaterThan(0);
    expect(real.block.spread_bps).toBeGreaterThan(0);

    const trades = [
      { attributes: { block_timestamp: '2026-12-05T00:00:00Z', kind: 'buy', volume_in_usd: '300' } },
      { attributes: { block_timestamp: '2026-12-05T00:03:30Z', kind: 'sell', volume_in_usd: '100' } },
      { attributes: { block_timestamp: '2026-12-05T00:04:00Z', kind: 'buy', volume_in_usd: '1000000', is_anomalous: true } },
    ];
    expect(summarizeSpotFlow(trades, { pair: 'SOL/USDC', dex: 'Orca' })).toEqual({ source: 'CoinGecko', pool: 'SOL/USDC on Orca', window_minutes: 4, trades: 2, buy_usd: 300, sell_usd: 100, buy_share_pct: 75 });
    // The coin is the pool's quote token: CoinGecko's kind is about the base, so the sides swap.
    expect(summarizeSpotFlow(trades, { pair: 'WBNB/USDT', dex: 'PancakeSwap v3', token: 'quote' })).toMatchObject({ buy_usd: 100, sell_usd: 300, buy_share_pct: 25 });
  });

  it('reads funding and open interest in dollars', () => {
    expect(crowdFrom({ funding: '0.0000125', openInterest: '1000', dayNtlVlm: '5000000.5', markPx: '100' })).toEqual({
      source: 'Hyperliquid',
      funding_rate_hourly_pct: 0.00125,
      funding_apr_pct: 10.95,
      open_interest_usd: 100_000,
      day_volume_usd: 5_000_001,
    });
  });

  it('writes up to three plain sentences that pass the advice guard', () => {
    const top = aggregateTopTraders(
      Array.from({ length: 50 }, (_, i) => ({
        rank: i + 1,
        address: `0x${i}`,
        accountValueUsd: 1e6,
        monthPnlUsd: 1,
        monthRoiPct: 1,
        positions: (i < 31 ? { SOL: { szi: i < 22 ? 1 : -1, entryPx: 100, leverage: 1, liquidationPx: null, unrealizedPnl: 0, positionValue: 100 } } : {}) as Record<string, CohortPosition>,
      })),
      'SOL',
      1,
      'x',
    );
    const flow = { source: 'Hyperliquid' as const, window_minutes: 12, trades: 240, buy_usd: 61, sell_usd: 39, buy_share_pct: 61, largest: null };
    const book = { source: 'Hyperliquid' as const, within_pct: 1, bid_usd: 58, ask_usd: 42, bid_share_pct: 58, spread_bps: 1 };
    const reading = pulseReading('SOL', { top_traders: top, flow, book, spot_flow: null });
    expect(reading).toEqual([
      '31 of the 50 most profitable Hyperliquid traders this month hold SOL: 22 long, 9 short.',
      'Buyers took 61% of SOL perp volume over the last 12 minutes (240 trades).',
      'The SOL order book within 1% of price holds more bids than asks, 58% to 42%.',
    ]);
    const other = pulseReading('SOL', {
      top_traders: { ...top, long_count: 0, short_count: 0 },
      flow: { ...flow, window_minutes: 1, buy_share_pct: 30, trades: 50 },
      book: { ...book, bid_share_pct: 40 },
      spot_flow: null,
    });
    expect(other).toEqual([
      'None of the 50 most profitable Hyperliquid traders this month hold SOL right now.',
      'Sellers took 70% of SOL perp volume over the last minute (50 trades).',
      'The SOL order book within 1% of price holds more asks than bids, 60% to 40%.',
    ]);
    // Thin perp flow falls back to the DEX pool.
    const spot = { source: 'CoinGecko' as const, pool: 'SOL/USDC on Orca', window_minutes: 3, trades: 300, buy_usd: 1, sell_usd: 1, buy_share_pct: 50.2 };
    expect(pulseReading('SOL', { top_traders: null, flow: { ...flow, trades: 49 }, book: null, spot_flow: spot })).toEqual([
      'Buyers and sellers split SOL spot volume on Orca evenly over the last 3 minutes (300 trades).',
    ]);
    expect(pulseReading('SOL', { top_traders: null, flow: null, book: null, spot_flow: { ...spot, buy_share_pct: 75 } })).toEqual([
      'Buyers took 75% of SOL spot volume on Orca over the last 3 minutes (300 trades).',
    ]);
    // Both thin: no flow sentence, and a note.
    const thinPerp = { ...flow, trades: 10, buy_share_pct: 100 };
    expect(pulseReading('SOL', { top_traders: null, flow: thinPerp, book: null, spot_flow: { ...spot, trades: 49 } })).toEqual([]);
    expect(thinFlowNote({ flow: thinPerp, spot_flow: { ...spot, trades: 49 } })).toBe('Too few recent perp trades to read order flow yet.');
    expect(thinFlowNote({ flow: thinPerp, spot_flow: null })).toBe('Too few recent perp trades to read order flow yet.');
    expect(thinFlowNote({ flow: thinPerp, spot_flow: spot })).toBeNull();
    expect(thinFlowNote({ flow, spot_flow: null })).toBeNull();
    expect(thinFlowNote({ flow: null, spot_flow: null })).toBeNull();
    expect(pulseReading('SOL', { top_traders: null, flow: null, book: null, spot_flow: null })).toEqual([]);
    for (const s of [...reading, ...other]) {
      expect(checkAdvice(s).ok, s).toBe(true);
      expect(s).not.toMatch(/—|bullish|bearish/i);
    }
  });
});

describe('perp trade buffer', () => {
  const T0 = Date.parse('2026-12-05T00:00:00Z');
  const tr = (tid: number, sec: number, side: 'B' | 'A' = 'B') => ({ coin: 'SOL', side, px: '100', sz: '1', time: T0 + sec * 1000, tid });

  it('merges fetches, de-duplicates by trade id and keeps time order', () => {
    let b = mergeTrades(null, [tr(3, 30), tr(2, 20), tr(1, 10)], T0 + 31_000);
    b = mergeTrades(b, [tr(5, 50), tr(4, 40), tr(3, 30)], T0 + 51_000); // overlaps on 3
    expect(b.trades.map((t) => t.tid)).toEqual([1, 2, 3, 4, 5]);
    expect(summarizeFlow(b.trades, 1)).toMatchObject({ trades: 5, window_minutes: 1 });
    // Without tid, hash + time + price + size identify a trade.
    const noId = ({ tid, ...t }: ReturnType<typeof tr>) => ({ ...t, hash: `h${tid}` });
    let c = mergeTrades(null, [noId(tr(1, 10)), noId(tr(2, 20))], T0 + 21_000);
    c = mergeTrades(c, [noId(tr(2, 20)), noId(tr(3, 30))], T0 + 31_000);
    expect(c.trades).toHaveLength(3);
  });

  it('drops everything before a gap: fetches over 2 minutes apart, or a batch that shares no trade', () => {
    const b = mergeTrades(null, [tr(1, 10), tr(2, 20)], T0 + 21_000);
    expect(mergeTrades(b, [tr(2, 20), tr(3, 200)], T0 + 21_000 + 121_000).trades.map((t) => t.tid)).toEqual([2, 3]);
    expect(mergeTrades(b, [tr(7, 70), tr(8, 80)], T0 + 81_000).trades.map((t) => t.tid)).toEqual([7, 8]);
    // An empty fetch soon after keeps the buffer.
    expect(mergeTrades(b, [], T0 + 40_000).trades).toHaveLength(2);
  });

  it('keeps the last 15 minutes and at most 2,000 trades', () => {
    let b = mergeTrades(null, [tr(1, 0), tr(2, 60)], T0 + 61_000);
    for (let i = 0; i < 20; i++) b = mergeTrades(b, [tr(2 + i, 60 + i * 60), tr(3 + i, 120 + i * 60)], T0 + (121 + i * 60) * 1000);
    expect(b.trades[0]!.time).toBeGreaterThanOrEqual(b.trades.at(-1)!.time - 15 * 60_000);
    expect(b.trades.length).toBe(16);
    const many = Array.from({ length: 2_500 }, (_, i) => tr(i, i / 10));
    expect(mergeTrades(null, many, T0 + 300_000).trades).toHaveLength(TRADE_BUFFER_MAX);
  });
});

describe('leaderboard stream scan', () => {
  it('reads every row in any chunking, with braces and escaped quotes inside strings', async () => {
    const body = {
      leaderboardRows: [
        { ...row('0x1', 1e6, 5, 0.1), displayName: 'a {tricky} "name" \\ ]' },
        { ...row('0x2', 2e6, 6, 0.2), displayName: null },
        { ...row('0x3', 3e6, 7, 0.3), prize: 0 },
      ],
    };
    for (const text of [JSON.stringify(body), JSON.stringify(body, null, 2)]) {
      for (const size of [1, 7, 64, 1_000_000]) {
        const seen: string[] = [];
        const n = await scanLeaderboardRows(chunked(text, size), (r) => seen.push(r.ethAddress));
        expect(n).toBe(3);
        expect(seen).toEqual(['0x1', '0x2', '0x3']);
      }
    }
  });

  it('rejects a body that ends early or has another shape', async () => {
    await expect(scanLeaderboardRows(chunked('{"leaderboardRows":[{"ethAddress":"0x1"', 5), () => {})).rejects.toThrow(/ended early/);
    await expect(scanLeaderboardRows(chunked('{"rows":[]}', 5), () => {})).rejects.toThrow(/ended early/);
  });

  it('picks the cohort from the recorded leaderboard', async () => {
    const hl = new HyperliquidClient({ transport: new FixtureHlTransport(HL_FIXTURES_DIR) });
    const p = new CohortPicker();
    expect(await hl.scanLeaderboard((r) => p.add(r))).toBe(7);
    const c = p.result();
    expect(c).toHaveLength(5);
    expect(c[0]).toMatchObject({ rank: 1, address: '0x87f9cd15f5050a9283b8896300f7c8cf69ece2cf' });
    for (const m of c) expect(m.accountValueUsd).toBeGreaterThanOrEqual(100_000);
  });
});

/** Fixture transport that counts calls and can be slowed down or broken. */
class CountingHl implements HlTransport {
  readonly mode = 'fixture' as const;
  readonly inner = new FixtureHlTransport(HL_FIXTURES_DIR);
  calls: string[] = [];
  delayMs = 0;
  fail = new Set<string>();
  async info(body: Record<string, unknown>) {
    this.calls.push(String(body.type));
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.fail.has(String(body.type))) throw new Error('boom');
    return this.inner.info(body);
  }
  async *leaderboard() {
    this.calls.push('leaderboard');
    if (this.fail.has('leaderboard')) throw new Error('boom');
    yield* this.inner.leaderboard();
  }
}

class CountingCg implements Transport {
  readonly mode = 'fixture' as const;
  calls = 0;
  fail = false;
  async send(req: CgRequest) {
    this.calls++;
    if (this.fail) return { status: 500, body: {} };
    const body = JSON.parse(readFileSync(path.join(FIXTURES_DIR, `${req.path.replace(/^\//, '').replace(/[^a-zA-Z0-9]+/g, '_')}.json`), 'utf8')).body;
    return { status: 200, body };
  }
}

function setup(opts: { coldWaitMs?: number } = {}) {
  let t = Date.parse('2026-12-05T12:00:00Z');
  const clock = { now: () => new Date(t), advance: (ms: number) => (t += ms) };
  const hl = new CountingHl();
  const cg = new CountingCg();
  const coingecko = new CoinGeckoClient({ fixturesDir: FIXTURES_DIR, transport: cg, transportTier: 'pro', retries: 0 });
  const pulse = new PulseService({ hl: new HyperliquidClient({ transport: hl }), coingecko, now: clock.now, coldWaitMs: opts.coldWaitMs });
  return { clock, hl, cg, pulse };
}

const count = (calls: string[]) => calls.reduce<Record<string, number>>((a, c) => ((a[c] = (a[c] ?? 0) + 1), a), {});

describe('PulseService (no network)', () => {
  it('cold request reads everything once; a warm one reads nothing', async () => {
    const { hl, cg, pulse } = setup();
    const p = await pulse.pulse('sol');
    expect(MarketPulseSchema.safeParse(p).success).toBe(true);
    expect(count(hl.calls)).toEqual({ metaAndAssetCtxs: 1, leaderboard: 1, clearinghouseState: 5, recentTrades: 1, l2Book: 1 });
    expect(cg.calls).toBe(1);
    expect(p.symbol).toBe('SOL');
    expect(p.top_traders).toMatchObject({ source: 'Hyperliquid', cohort_size: 5, short_count: 3, long_count: 0, flat_count: 2, long_share_pct: 0 });
    expect(p.top_traders!.traders.map((t) => t.rank)).toEqual([...p.top_traders!.traders].sort((a, b) => b.size_usd - a.size_usd).map((t) => t.rank));
    expect(p.flow).toMatchObject({ source: 'Hyperliquid', trades: 10, window_minutes: 1 });
    expect(p.book).toMatchObject({ source: 'Hyperliquid', within_pct: 1 });
    expect(p.spot_flow).toMatchObject({ source: 'CoinGecko', pool: 'SOL/USDC on Orca', trades: 40 });
    expect(p.crowd!.open_interest_usd).toBeGreaterThan(0);
    expect(p.reading[0]).toBe('3 of the 5 most profitable Hyperliquid traders this month hold SOL: 0 long, 3 short.');
    // 10 perp trades and 40 recorded DEX trades: too thin for a flow sentence, so a note instead.
    expect(p.reading.some((s) => /took|split/.test(s))).toBe(false);
    expect(p.notes).toContain('Too few recent perp trades to read order flow yet.');
    expect(p.attribution).toMatch(/Hyperliquid.*CoinGecko/);

    hl.calls = [];
    const again = await pulse.pulse('SOL');
    expect(hl.calls).toEqual([]);
    expect(cg.calls).toBe(1);
    expect(again.top_traders).toEqual(p.top_traders);
  });

  it('serves the old cohort while it refreshes, and refreshes the leaderboard only every 6 hours', async () => {
    const { clock, hl, pulse } = setup();
    const first = await pulse.pulse('SOL');
    clock.advance(COHORT_TTL_MS + 1);
    hl.calls = [];
    hl.delayMs = 30;
    const stale = await pulse.pulse('SOL');
    expect(stale.top_traders!.as_of).toBe(first.top_traders!.as_of); // the old snapshot, served at once
    await new Promise((r) => setTimeout(r, 400));
    hl.delayMs = 0;
    const c = count(hl.calls);
    expect(c.clearinghouseState).toBe(5);
    expect(c.leaderboard).toBeUndefined(); // the cohort list is kept for 6 hours
    const fresh = await pulse.pulse('SOL');
    expect(Date.parse(fresh.top_traders!.as_of)).toBeGreaterThan(Date.parse(first.top_traders!.as_of));
  });

  it('answers "warming up" when the first cohort read is slow, and other blocks still come back', async () => {
    const { hl, pulse } = setup({ coldWaitMs: 50 });
    hl.delayMs = 40;
    const p = await pulse.pulse('SOL');
    expect(p.top_traders).toBeNull();
    expect(p.notes).toContain('Top trader positions are warming up. Try again in a few seconds.');
    expect(p.flow).not.toBeNull();
    await new Promise((r) => setTimeout(r, 600));
    hl.delayMs = 0;
    expect((await pulse.pulse('SOL')).top_traders).not.toBeNull();
  });

  it('turns failed blocks into null plus a note, without throwing', async () => {
    const { hl, cg, pulse } = setup();
    hl.fail = new Set(['recentTrades', 'l2Book', 'leaderboard']);
    cg.fail = true;
    const p = await pulse.pulse('SOL');
    expect(p).toMatchObject({ top_traders: null, flow: null, book: null, spot_flow: null });
    expect(p.crowd).not.toBeNull();
    expect(p.notes).toEqual(
      expect.arrayContaining([
        'Top trader positions could not be read from Hyperliquid just now.',
        'Recent SOL perp trades could not be read from Hyperliquid just now.',
        'The SOL order book could not be read from Hyperliquid just now.',
        'DEX trades for SOL could not be read from CoinGecko just now.',
      ]),
    );
    // A failed pool is not asked again within the minute.
    await pulse.pulse('SOL');
    expect(cg.calls).toBe(1);
  });

  it('a market with no Hyperliquid perp gets null blocks and a note; unknown markets throw', async () => {
    const { pulse } = setup();
    const p = await pulse.pulse('RAY');
    expect(p).toMatchObject({ top_traders: null, flow: null, book: null, crowd: null });
    expect(p.notes[0]).toBe('RAY has no perp market on Hyperliquid, so top traders, perp trades, order book and funding are not shown.');
    await expect(pulse.pulse('NOPE')).rejects.toBeInstanceOf(UnknownMarketError);
  });
});

describe('GET /markets/{symbol}/pulse and get_market_pulse (offline fixtures)', () => {
  let services: Services;
  let app: App;
  beforeAll(async () => {
    services = await buildServices({ ...config, offline: true, pgliteDir: 'memory' });
    app = createApp(services);
  });
  afterAll(async () => services?.close());

  it('serves the pulse in the contract shape; 404 for an unknown market', async () => {
    const res = await app.request('/markets/SOL/pulse');
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(MarketPulseSchema.strict().safeParse(body).success).toBe(true);
    expect(Object.keys(body).sort()).toEqual(['as_of', 'attribution', 'book', 'crowd', 'flow', 'notes', 'reading', 'spot_flow', 'symbol', 'top_traders']);
    expect(body.top_traders.cohort_rule).toBe(COHORT_RULE);
    expect(body.reading.length).toBeGreaterThan(0);
    const missing = await app.request('/markets/NOPE/pulse');
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as any).error.code).toBe('unknown_market');
    // Other markets have no recorded trades offline: still 200, with notes.
    const eth = (await (await app.request('/markets/ETH/pulse')).json()) as any;
    expect(eth.flow).toBeNull();
    expect(eth.crowd).not.toBeNull();
    expect(eth.notes.length).toBeGreaterThan(0);
  });

  it('the agent tool returns a compact pulse with five traders and short labels', async () => {
    const s = services;
    const session = new ToolSession({ db: s.db, feed: s.feed, market: s.market, pulse: s.pulse, paper: s.paper, now: s.now }, '00000000-0000-0000-0000-000000000000');
    const out = (await session.run('get_market_pulse', { symbol: 'SOL' })) as any;
    expect(out.market).toBe('SOL');
    expect(out.top_traders.largest.length).toBeLessThanOrEqual(5);
    expect(JSON.stringify(out)).not.toMatch(/0x[0-9a-f]{40}/);
    expect(out.top_traders.largest[0].trader).toMatch(/^0x[0-9a-f]{4}…[0-9a-f]{4}$/);
    expect(out.reading).toEqual(expect.any(Array));
    expect(((await session.run('get_market_pulse', { symbol: 'NOPE' })) as any).error).toBeTruthy();
  });
});
