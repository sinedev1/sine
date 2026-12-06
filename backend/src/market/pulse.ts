/**
 * Pulse maths: pure functions that turn upstream rows into the MarketPulse blocks and the plain
 * reading sentences. No I/O here; pulse-service.ts fetches, caches and calls these.
 *
 * Everything is a fact with a source. Sentences come from fixed templates (no model): numbers,
 * no advice, no "bullish" or "bearish", no em dashes.
 */
import type { HlAssetCtx, HlBook, HlClearinghouseState, HlTrade, LeaderboardRow } from './hyperliquid.js';

// ---------------------------------------------------------------- cohort rule

export const COHORT_SIZE = 50;
export const COHORT_MIN_ACCOUNT_USD = 100_000;
export const COHORT_RULE = `The ${COHORT_SIZE} Hyperliquid accounts with the highest profit over the last 30 days, among accounts worth at least $100,000 with a positive return over those 30 days.`;
export const TOP_TRADERS_SHOWN = 10;
export const BOOK_WITHIN_PCT = 1;

export interface CohortMember {
  /** 1 is the highest month profit. */
  rank: number;
  address: string;
  accountValueUsd: number;
  monthPnlUsd: number;
  monthRoiPct: number;
}

/** Keeps the top N leaderboard rows by month profit that pass the rule, one row at a time. */
export class CohortPicker {
  private readonly top: Array<Omit<CohortMember, 'rank'>> = [];
  constructor(private readonly size = COHORT_SIZE, private readonly minAccountUsd = COHORT_MIN_ACCOUNT_USD) {}

  add(row: LeaderboardRow): void {
    const accountValueUsd = Number(row.accountValue);
    if (!(accountValueUsd >= this.minAccountUsd)) return;
    const month = row.windowPerformances?.find((w) => w[0] === 'month')?.[1];
    if (!month) return;
    const monthPnlUsd = Number(month.pnl);
    const roi = Number(month.roi);
    if (!(roi > 0) || !Number.isFinite(monthPnlUsd) || typeof row.ethAddress !== 'string') return;
    if (this.top.length === this.size && monthPnlUsd <= this.top[this.top.length - 1]!.monthPnlUsd) return;
    const m = { address: row.ethAddress.toLowerCase(), accountValueUsd, monthPnlUsd, monthRoiPct: roi * 100 };
    // Insert in order (the list is at most 50 long).
    let i = this.top.findIndex((t) => monthPnlUsd > t.monthPnlUsd);
    if (i < 0) i = this.top.length;
    this.top.splice(i, 0, m);
    if (this.top.length > this.size) this.top.pop();
  }

  result(): CohortMember[] {
    return this.top.map((m, i) => ({ rank: i + 1, ...m }));
  }
}

// ---------------------------------------------------------------- market mapping

export interface HlMarket {
  /** Hyperliquid coin name (SOL, kBONK). */
  coin: string;
  /** Hyperliquid price divided by this gives the price of one token (1000 for k-markets). */
  priceScale: number;
  index: number;
}

/** Find our symbol in the Hyperliquid perp universe: the same name, or k-prefixed (1000 tokens). */
export function mapHlMarket(symbol: string, universe: Array<{ name: string; isDelisted?: boolean }>): HlMarket | null {
  for (const [coin, priceScale] of [[symbol, 1], [`k${symbol}`, 1000]] as const) {
    const index = universe.findIndex((u) => u.name === coin && !u.isDelisted);
    if (index >= 0) return { coin, priceScale, index };
  }
  return null;
}

// ---------------------------------------------------------------- blocks

const round = (x: number, dp: number) => Number(x.toFixed(dp));
const share = (a: number, b: number) => (a + b > 0 ? round((a / (a + b)) * 100, 1) : null);
const num = (s: string | null | undefined) => (s === null || s === undefined || s === '' ? null : Number.isFinite(Number(s)) ? Number(s) : null);
/** Prices keep enough significant digits for small tokens (BONK at $0.00001). */
const price = (x: number) => Number(x.toPrecision(6));

export function shortLabel(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/** A cohort account's position in one coin, kept small for the snapshot. */
export interface CohortPosition {
  szi: number;
  entryPx: number | null;
  leverage: number | null;
  liquidationPx: number | null;
  unrealizedPnl: number | null;
  positionValue: number;
}

/** Keep only the coins asked for, as numbers. */
export function compactPositions(state: HlClearinghouseState, coins: Set<string>): Record<string, CohortPosition> {
  const out: Record<string, CohortPosition> = {};
  for (const { position: p } of state.assetPositions ?? []) {
    if (!coins.has(p.coin)) continue;
    const szi = Number(p.szi);
    if (!szi) continue;
    out[p.coin] = {
      szi,
      entryPx: num(p.entryPx),
      leverage: p.leverage && Number.isFinite(p.leverage.value) ? p.leverage.value : null,
      liquidationPx: num(p.liquidationPx),
      unrealizedPnl: num(p.unrealizedPnl),
      positionValue: Math.abs(Number(p.positionValue) || 0),
    };
  }
  return out;
}

export interface TopTrader {
  rank: number;
  address: string;
  label: string;
  side: 'long' | 'short';
  size_usd: number;
  entry_price: number;
  leverage: number | null;
  open_pnl_usd: number | null;
  liquidation_price: number | null;
  month_pnl_usd: number;
  month_roi_pct: number;
  account_value_usd: number;
}

export interface TopTradersBlock {
  source: 'Hyperliquid';
  as_of: string;
  cohort_size: number;
  cohort_rule: string;
  long_count: number;
  short_count: number;
  flat_count: number;
  long_usd: number;
  short_usd: number;
  long_share_pct: number | null;
  avg_long_entry: number | null;
  avg_short_entry: number | null;
  traders: TopTrader[];
}

/** Where the cohort stands in one coin. members are the accounts that were read. */
export function aggregateTopTraders(
  members: Array<CohortMember & { positions: Record<string, CohortPosition> }>,
  coin: string,
  priceScale: number,
  asOf: string,
): TopTradersBlock {
  let longCount = 0;
  let shortCount = 0;
  let longUsd = 0;
  let shortUsd = 0;
  let longW = 0;
  let longEntry = 0;
  let shortW = 0;
  let shortEntry = 0;
  const traders: TopTrader[] = [];
  for (const m of members) {
    const p = m.positions[coin];
    if (!p || !p.szi) continue;
    const long = p.szi > 0;
    const w = Math.abs(p.szi);
    if (long) {
      longCount++;
      longUsd += p.positionValue;
    } else {
      shortCount++;
      shortUsd += p.positionValue;
    }
    if (p.entryPx !== null) {
      if (long) {
        longW += w;
        longEntry += p.entryPx * w;
      } else {
        shortW += w;
        shortEntry += p.entryPx * w;
      }
    }
    traders.push({
      rank: m.rank,
      address: m.address,
      label: shortLabel(m.address),
      side: long ? 'long' : 'short',
      size_usd: round(p.positionValue, 2),
      entry_price: p.entryPx === null ? 0 : price(p.entryPx / priceScale),
      leverage: p.leverage,
      open_pnl_usd: p.unrealizedPnl === null ? null : round(p.unrealizedPnl, 2),
      liquidation_price: p.liquidationPx === null || p.liquidationPx <= 0 ? null : price(p.liquidationPx / priceScale),
      month_pnl_usd: round(m.monthPnlUsd, 2),
      month_roi_pct: round(m.monthRoiPct, 2),
      account_value_usd: round(m.accountValueUsd, 2),
    });
  }
  traders.sort((a, b) => b.size_usd - a.size_usd || a.rank - b.rank);
  return {
    source: 'Hyperliquid',
    as_of: asOf,
    cohort_size: members.length,
    cohort_rule: COHORT_RULE,
    long_count: longCount,
    short_count: shortCount,
    flat_count: members.length - longCount - shortCount,
    long_usd: round(longUsd, 2),
    short_usd: round(shortUsd, 2),
    long_share_pct: share(longUsd, shortUsd),
    avg_long_entry: longW > 0 ? price(longEntry / longW / priceScale) : null,
    avg_short_entry: shortW > 0 ? price(shortEntry / shortW / priceScale) : null,
    traders: traders.slice(0, TOP_TRADERS_SHOWN),
  };
}

// ---------------------------------------------------------------- perp trade buffer

/** recentTrades returns only the last 10 trades, so each coin keeps a rolling buffer of what was seen. */
export const TRADE_BUFFER_MS = 15 * 60_000;
export const TRADE_BUFFER_MAX = 2_000;
/** Fetches further apart than this may have missed trades: the buffer restarts. */
export const TRADE_GAP_MS = 2 * 60_000;
/** No flow sentence from fewer trades than this. */
export const MIN_FLOW_TRADES = 50;

export interface TradeBuffer {
  trades: HlTrade[];
  ids: Set<string>;
  lastFetchAt: number;
}

const tradeId = (t: HlTrade) => (t.tid !== undefined ? `t${t.tid}` : `${t.hash ?? ''}:${t.time}:${t.px}:${t.sz}`);

/**
 * Merge one fetch into the buffer, de-duplicated by trade id, keeping the last 15 minutes and
 * at most 2,000 trades. Everything buffered before a gap is dropped: when the previous fetch was
 * more than 2 minutes ago, or when the new batch shares no trade with the buffer (trades between
 * the two fetches were missed). So the buffer only ever holds an unbroken run of trades and
 * window_minutes stays the span it really covers.
 */
export function mergeTrades(buf: TradeBuffer | null, batch: HlTrade[], fetchedAt: number): TradeBuffer {
  const fresh = batch.filter((t) => Number.isFinite(t.time));
  let kept: HlTrade[] = buf?.trades ?? [];
  if (buf && kept.length) {
    const overlaps = fresh.some((t) => buf.ids.has(tradeId(t)));
    if (fetchedAt - buf.lastFetchAt > TRADE_GAP_MS || (fresh.length > 0 && !overlaps)) kept = [];
  }
  const ids = new Set(kept.map(tradeId));
  const merged = [...kept];
  for (const t of fresh) {
    const id = tradeId(t);
    if (ids.has(id)) continue;
    ids.add(id);
    merged.push(t);
  }
  merged.sort((a, b) => a.time - b.time);
  const newest = merged.length ? merged[merged.length - 1]!.time : fetchedAt;
  let trades = merged.filter((t) => t.time >= newest - TRADE_BUFFER_MS);
  if (trades.length > TRADE_BUFFER_MAX) trades = trades.slice(-TRADE_BUFFER_MAX);
  return { trades, ids: new Set(trades.map(tradeId)), lastFetchAt: fetchedAt };
}

export interface FlowBlock {
  source: 'Hyperliquid';
  window_minutes: number;
  trades: number;
  buy_usd: number;
  sell_usd: number;
  buy_share_pct: number | null;
  largest: null | { side: 'buy' | 'sell'; usd: number; price: number; at: string };
}

/** Taker buys and sells in a list of perp trades (side B is a taker buy). */
export function summarizeFlow(trades: HlTrade[], priceScale: number): FlowBlock {
  let buy = 0;
  let sell = 0;
  let first = Infinity;
  let last = -Infinity;
  let largest: FlowBlock['largest'] = null;
  let n = 0;
  for (const t of trades) {
    const px = Number(t.px);
    const usd = px * Number(t.sz);
    if (!Number.isFinite(usd) || usd <= 0) continue;
    n++;
    if (t.side === 'B') buy += usd;
    else sell += usd;
    first = Math.min(first, t.time);
    last = Math.max(last, t.time);
    if (!largest || usd > largest.usd) largest = { side: t.side === 'B' ? 'buy' : 'sell', usd, price: px, at: new Date(t.time).toISOString() };
  }
  return {
    source: 'Hyperliquid',
    window_minutes: windowMinutes(first, last),
    trades: n,
    buy_usd: round(buy, 2),
    sell_usd: round(sell, 2),
    buy_share_pct: share(buy, sell),
    largest: largest ? { ...largest, usd: round(largest.usd, 2), price: price(largest.price / priceScale) } : null,
  };
}

/** Minutes the trades span, rounded up, at least 1. */
export function windowMinutes(firstMs: number, lastMs: number): number {
  if (!Number.isFinite(firstMs) || !Number.isFinite(lastMs)) return 1;
  return Math.max(1, Math.ceil((lastMs - firstMs) / 60_000));
}

export interface BookBlock {
  source: 'Hyperliquid';
  within_pct: number;
  bid_usd: number;
  ask_usd: number;
  bid_share_pct: number | null;
  spread_bps: number | null;
}

/** Depth within withinPct of the mid price, and the spread. Also says whether the levels read reach that far. */
export function summarizeBook(book: HlBook, withinPct = BOOK_WITHIN_PCT): { block: BookBlock; shallow: boolean } {
  const [bids, asks] = book.levels;
  const bestBid = Number(bids[0]?.px);
  const bestAsk = Number(asks[0]?.px);
  const hasMid = Number.isFinite(bestBid) && Number.isFinite(bestAsk) && bestBid > 0 && bestAsk > 0;
  const mid = hasMid ? (bestBid + bestAsk) / 2 : NaN;
  const lo = mid * (1 - withinPct / 100);
  const hi = mid * (1 + withinPct / 100);
  let bidUsd = 0;
  let askUsd = 0;
  for (const l of bids) if (Number(l.px) >= lo) bidUsd += Number(l.px) * Number(l.sz);
  for (const l of asks) if (Number(l.px) <= hi) askUsd += Number(l.px) * Number(l.sz);
  // When the deepest level read is still inside the band, depth further out is not counted.
  const shallow = hasMid && ((bids.length > 0 && Number(bids[bids.length - 1]!.px) > lo) || (asks.length > 0 && Number(asks[asks.length - 1]!.px) < hi));
  return {
    block: {
      source: 'Hyperliquid',
      within_pct: withinPct,
      bid_usd: round(bidUsd, 2),
      ask_usd: round(askUsd, 2),
      bid_share_pct: share(bidUsd, askUsd),
      spread_bps: hasMid ? round(((bestAsk - bestBid) / mid) * 10_000, 2) : null,
    },
    shallow,
  };
}

export interface SpotFlowBlock {
  source: 'CoinGecko';
  pool: string;
  window_minutes: number;
  trades: number;
  buy_usd: number;
  sell_usd: number;
  buy_share_pct: number | null;
}

/**
 * Buys and sells of the market's coin in its chart pool. CoinGecko's kind is relative to the
 * pool's base token; when the coin is the quote token (token 'quote') the sides swap.
 * Trades CoinGecko marks anomalous are left out.
 */
export function summarizeSpotFlow(
  trades: Array<{ attributes: { block_timestamp: string; kind: string; volume_in_usd: string; is_anomalous?: boolean } }>,
  pool: { pair: string; dex: string; token?: 'quote' },
): SpotFlowBlock {
  let buy = 0;
  let sell = 0;
  let first = Infinity;
  let last = -Infinity;
  let n = 0;
  for (const { attributes: a } of trades) {
    if (a.is_anomalous) continue;
    const usd = Number(a.volume_in_usd);
    const t = Date.parse(a.block_timestamp);
    if (!Number.isFinite(usd) || usd <= 0 || !Number.isFinite(t)) continue;
    const baseBuy = a.kind === 'buy';
    const isBuy = pool.token === 'quote' ? !baseBuy : baseBuy;
    if (isBuy) buy += usd;
    else sell += usd;
    first = Math.min(first, t);
    last = Math.max(last, t);
    n++;
  }
  return {
    source: 'CoinGecko',
    pool: `${pool.pair} on ${pool.dex}`,
    window_minutes: windowMinutes(first, last),
    trades: n,
    buy_usd: round(buy, 2),
    sell_usd: round(sell, 2),
    buy_share_pct: share(buy, sell),
  };
}

export interface CrowdBlock {
  source: 'Hyperliquid';
  funding_rate_hourly_pct: number;
  funding_apr_pct: number;
  open_interest_usd: number;
  day_volume_usd: number;
}

/** Funding (Hyperliquid pays it hourly), open interest in dollars and 24h volume. */
export function crowdFrom(ctx: HlAssetCtx): CrowdBlock | null {
  const funding = Number(ctx.funding);
  const oi = Number(ctx.openInterest) * Number(ctx.markPx);
  const vol = Number(ctx.dayNtlVlm);
  if (![funding, oi, vol].every(Number.isFinite)) return null;
  return {
    source: 'Hyperliquid',
    funding_rate_hourly_pct: round(funding * 100, 6),
    funding_apr_pct: round(funding * 100 * 24 * 365, 2),
    open_interest_usd: round(oi, 0),
    day_volume_usd: round(vol, 0),
  };
}

// ---------------------------------------------------------------- reading

const pct = (x: number) => `${Math.round(x)}%`;
const mins = (m: number) => (m <= 1 ? 'the last minute' : `the last ${m} minutes`);

/** Up to three short plain sentences from the blocks: top traders, flow, book. */
export function pulseReading(
  symbol: string,
  b: { top_traders: TopTradersBlock | null; flow: FlowBlock | null; book: BookBlock | null; spot_flow: SpotFlowBlock | null },
): string[] {
  const out: string[] = [];
  const t = b.top_traders;
  if (t && t.cohort_size > 0) {
    const holders = t.long_count + t.short_count;
    out.push(
      holders === 0
        ? `None of the ${t.cohort_size} most profitable Hyperliquid traders this month hold ${symbol} right now.`
        : `${holders} of the ${t.cohort_size} most profitable Hyperliquid traders this month hold ${symbol}: ${t.long_count} long, ${t.short_count} short.`,
    );
  }
  const flowLine = (who: string, share: number | null, window: number, trades: number) => {
    if (share === null || trades < MIN_FLOW_TRADES) return null;
    const buyers = Math.round(share);
    if (buyers === 50) return `Buyers and sellers split ${who} evenly over ${mins(window)} (${trades} trades).`;
    const [side, s] = buyers > 50 ? ['Buyers', share] : ['Sellers', 100 - share];
    return `${side} took ${pct(s)} of ${who} over ${mins(window)} (${trades} trades).`;
  };
  const f = b.flow ? flowLine(`${symbol} perp volume`, b.flow.buy_share_pct, b.flow.window_minutes, b.flow.trades) : null;
  const dex = b.spot_flow?.pool.split(' on ').slice(1).join(' on ');
  const s = !f && b.spot_flow ? flowLine(`${symbol} spot volume${dex ? ` on ${dex}` : ''}`, b.spot_flow.buy_share_pct, b.spot_flow.window_minutes, b.spot_flow.trades) : null;
  if (f ?? s) out.push((f ?? s)!);
  const k = b.book;
  if (k && k.bid_share_pct !== null) {
    const bids = Math.round(k.bid_share_pct);
    const where = `The ${symbol} order book within ${k.within_pct}% of price`;
    out.push(
      bids === 50
        ? `${where} holds about as many bids as asks.`
        : bids > 50
          ? `${where} holds more bids than asks, ${bids}% to ${100 - bids}%.`
          : `${where} holds more asks than bids, ${100 - bids}% to ${bids}%.`,
    );
  }
  return out.slice(0, 3);
}

/** The note for a perp flow block too thin to read when the DEX pool is thin too (or missing). */
export function thinFlowNote(b: { flow: FlowBlock | null; spot_flow: SpotFlowBlock | null }): string | null {
  if (!b.flow || b.flow.trades >= MIN_FLOW_TRADES) return null;
  if (b.spot_flow && b.spot_flow.trades >= MIN_FLOW_TRADES) return null;
  return 'Too few recent perp trades to read order flow yet.';
}

export const PULSE_ATTRIBUTION =
  'Top trader positions, perp trades, order book, funding and open interest from Hyperliquid. DEX trades from CoinGecko (GeckoTerminal data).';
