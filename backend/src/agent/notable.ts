/**
 * Notable markets: where something measurably unusual is happening right now. Rules in code over
 * figures sine already has, never a prediction or a pick: funding near the edge of its own 30-day
 * history, open interest moving while price stays flat, a day's move of several typical moves, and
 * the trader's own position near liquidation. Pure functions only; an empty list is a valid answer.
 */
import { factPct } from './chat-facts.js';
import type { Side } from '../perps/types.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const MINUS = '−';
const perHour = (x: number) => `${x < 0 ? MINUS : ''}${Math.abs(x).toFixed(4)}% an hour`;

export const NOTABLE_NOTE = 'Selected for relevance, not predicted returns.';
export const NOTABLE_MAX = 4;
/** Volatility items about markets the trader does not hold, at most. */
export const NOTABLE_MAX_VOLATILITY = 2;
export const NOTABLE_RULES = {
  /** Funding at or above this percentile of its own 30-day history (or at or below 100 minus it). */
  fundingPercentile: 95,
  /** Open interest change over 24 hours of at least this much... */
  oiChangePct: 10,
  /** ...while price moved less than this much over the same 24 hours. */
  flatPricePct: 1.5,
  /** A 24-hour move of at least this many typical daily moves. */
  typicalMoves: 2.5,
} as const;

export type NotableTag = 'Funding' | 'Market structure' | 'Volatility' | 'Your position';
export interface NotableItem {
  symbol: string;
  tag: NotableTag;
  title: string;
  body: string;
  held: boolean;
}

export interface NotableMarket {
  symbol: string;
  change_24h_pct: number | null;
  typical_daily_move_pct: number | null;
  open_interest_change_24h_pct: number | null;
  funding_rate_pct_per_hour: number | null;
  /** 0-100 within the market's own 30-day funding history; null when the history is short. */
  funding_percentile_30d: number | null;
}

export interface NotablePosition {
  market: string;
  side: Side;
  liq_distance_pct: number | null;
}

/** Strength of an item, for ordering inside the held and not-held groups. */
interface Scored extends NotableItem {
  score: number;
}

function forMarket(m: NotableMarket, held: boolean): Scored[] {
  const out: Scored[] = [];
  const R = NOTABLE_RULES;
  const p = m.funding_percentile_30d;
  if (fin(p) && fin(m.funding_rate_pct_per_hour) && (p >= R.fundingPercentile || p <= 100 - R.fundingPercentile)) {
    const high = p >= R.fundingPercentile;
    const share = Math.round(high ? p : 100 - p);
    out.push({
      symbol: m.symbol,
      tag: 'Funding',
      title: high ? 'Funding near its 30-day high' : 'Funding near its 30-day low',
      body: `${m.symbol} funding is ${perHour(m.funding_rate_pct_per_hour)}, ${high ? 'higher' : 'lower'} than ${share}% of its last 30 days. ${m.funding_rate_pct_per_hour > 0 ? 'Longs pay shorts.' : m.funding_rate_pct_per_hour < 0 ? 'Shorts pay longs.' : ''}`.trim(),
      held,
      score: Math.abs(p - 50) / 50,
    });
  }
  const oi = m.open_interest_change_24h_pct;
  const ch = m.change_24h_pct;
  if (fin(oi) && fin(ch) && Math.abs(oi) >= R.oiChangePct && Math.abs(ch) < R.flatPricePct) {
    out.push({
      symbol: m.symbol,
      tag: 'Market structure',
      title: `Open interest ${oi > 0 ? 'up' : 'down'}, price flat`,
      body: `${m.symbol} open interest is ${oi > 0 ? 'up' : 'down'} ${factPct(Math.abs(oi))} over 24 hours while price moved ${factPct(Math.abs(ch))}.`,
      held,
      score: Math.abs(oi) / R.oiChangePct,
    });
  }
  const typ = m.typical_daily_move_pct;
  if (fin(ch) && fin(typ) && typ > 0 && Math.abs(ch) / typ >= R.typicalMoves) {
    const k = Math.abs(ch) / typ;
    out.push({
      symbol: m.symbol,
      tag: 'Volatility',
      title: `A ${k.toFixed(1)}× typical move`,
      body: `${m.symbol} is ${ch >= 0 ? 'up' : 'down'} ${factPct(Math.abs(ch))} over 24 hours, about ${k.toFixed(1)} of its typical daily moves (${factPct(typ)}).`,
      held,
      score: k / R.typicalMoves,
    });
  }
  return out;
}

/**
 * At most NOTABLE_MAX items, one per market (its strongest rule), the trader's markets first, and
 * at most NOTABLE_MAX_VOLATILITY "Volatility" items about markets they do not hold.
 * liqWarnPct: the trader's own warning level; a held position inside it is a "Your position" item.
 */
export function notableMarkets(markets: NotableMarket[], positions: NotablePosition[], liqWarnPct: number | null): NotableItem[] {
  const heldSet = new Set(positions.map((p) => p.market));
  const best = new Map<string, Scored>();
  const keep = (x: Scored) => {
    const cur = best.get(x.symbol);
    if (!cur || x.score > cur.score) best.set(x.symbol, x);
  };
  for (const m of markets) for (const x of forMarket(m, heldSet.has(m.symbol))) keep(x);
  if (fin(liqWarnPct)) {
    for (const p of positions) {
      if (!fin(p.liq_distance_pct) || p.liq_distance_pct > liqWarnPct) continue;
      // The trader's own risk outranks anything else about that market.
      best.set(p.market, {
        symbol: p.market,
        tag: 'Your position',
        title: 'Near liquidation',
        body: `Your ${p.market} ${p.side} is ${factPct(p.liq_distance_pct)} from liquidation, inside your ${liqWarnPct}% alert level.`,
        held: true,
        score: 100,
      });
    }
  }
  let volatility = 0;
  return [...best.values()]
    .sort((a, b) => Number(b.held) - Number(a.held) || b.score - a.score || a.symbol.localeCompare(b.symbol))
    .filter((x) => x.held || x.tag !== 'Volatility' || ++volatility <= NOTABLE_MAX_VOLATILITY)
    .slice(0, NOTABLE_MAX)
    .map(({ score: _s, ...x }) => x);
}
