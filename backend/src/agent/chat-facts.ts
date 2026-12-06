/**
 * Facts cards for chat replies: a title and label/value rows, built by the server from real data
 * (the trader's open position, the what_if tool result, the feed's funding rate), never typed by
 * the model, so every figure is exact. The reply's words stay short and the figures live here.
 *
 * A facts card is a snapshot: it carries `as_of` (when it was built) and the app shows that time
 * under it. Rows that state a profit, loss or a money result for a position are marked `pnl`;
 * they are left out here when the trader hides profit and loss, and the app drops them too when
 * the setting is on at the time it shows an older card.
 *
 * Numbers use the typographic minus (−) and the multiplication sign for leverage (25×).
 */
import { fmtPrice } from './templates.js';

export interface FactRow {
  label: string;
  value: string;
  /** A smaller second line under the value (for example "−5.1% on $41.11 margin"). */
  sub?: string | null;
  /** gain / loss: a profit or loss figure. risk: close to liquidation or past it. */
  tone?: 'gain' | 'loss' | 'risk' | null;
  /** States a profit, loss or money result for the position: hidden when the trader hides P&L. */
  pnl?: boolean;
}

export interface FactsCard {
  type: 'facts';
  kind: 'position' | 'scenario' | 'funding';
  title: string;
  /** The position the card is about (null for a hypothetical position). */
  position_id: string | null;
  market: string;
  side: 'long' | 'short' | null;
  rows: FactRow[];
  /** A warning shown above the note, for example when a scenario crosses liquidation. */
  warning: string | null;
  /** A quiet line under the rows, for example "Estimate. Excludes fees and funding." */
  note: string | null;
  /** When the figures were read (ISO). */
  as_of: string;
}

/** Liquidation distance at or under this many percent is shown as risk (the default critical alert level). */
export const RISK_PCT = 7;

const MINUS = '−';
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const sign = (x: number) => (x < 0 ? MINUS : x > 0 ? '+' : '');
export const factMoney = (x: number, signed = false) => `${signed ? sign(x) : x < 0 ? MINUS : ''}$${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const factPrice = (x: number) => `${x < 0 ? MINUS : ''}$${fmtPrice(Math.abs(x))}`;
export const factPct = (x: number, dp = 1, signed = false) => `${signed ? sign(Number(x.toFixed(dp))) : x < 0 ? MINUS : ''}${Math.abs(x).toFixed(dp)}%`;
const factLev = (x: number) => `${Number.isInteger(x) ? x : Number(x.toFixed(1))}×`;
const factSize = (x: number) => {
  const dp = Math.abs(x) >= 100 ? 2 : Math.abs(x) >= 1 ? 4 : 6;
  return Number(x.toFixed(dp)).toLocaleString('en-US', { maximumFractionDigits: dp });
};
const sideWord = (s: string) => (s === 'short' ? 'Short' : 'Long');
const asSide = (s: unknown): 'long' | 'short' | null => (s === 'long' || s === 'short' ? s : null);

/** The position as list_positions returns it (P&L already null when hidden). */
export interface FactsPosition {
  position_id: string;
  market: string;
  side: string;
  size: number | null;
  entry_price: number | null;
  mark_price: number | null;
  leverage: number | null;
  collateral_usd: number | null;
  unrealized_pnl_usd: number | null;
  pnl_pct_of_collateral: number | null;
  liquidation_price: number | null;
  liquidation_distance_pct: number | null;
  account?: string;
  plan: { lines: Array<{ description: string; status: string; distance_pct: number | null }> } | null;
}

export interface FactsHide {
  pnl: boolean;
  all: boolean;
}

function planRow(p: FactsPosition): FactRow {
  if (!p.plan) return { label: 'Plan', value: 'None recorded' };
  if (p.plan.lines.some((l) => l.status === 'hit')) return { label: 'Plan', value: 'A line was reached', tone: 'risk' };
  const near = p.plan.lines.filter((l) => l.status === 'active' && fin(l.distance_pct)).sort((a, b) => a.distance_pct! - b.distance_pct!)[0];
  if (near) return { label: 'Nearest line', value: `${factPct(near.distance_pct!)} away`, sub: near.description };
  return { label: 'Plan', value: 'Recorded' };
}

function liqRows(liqPrice: number | null, dist: number | null): FactRow[] {
  const out: FactRow[] = [];
  if (fin(liqPrice)) out.push({ label: 'Liquidation price', value: factPrice(liqPrice) });
  if (fin(dist)) out.push({ label: 'From liquidation', value: factPct(dist), tone: dist <= RISK_PCT ? 'risk' : null });
  return out;
}

/** The trader's open position, row by row. */
export function positionFactsCard(p: FactsPosition, hide: FactsHide, asOf: string): FactsCard {
  const rows: FactRow[] = [];
  if (!hide.pnl && fin(p.unrealized_pnl_usd)) {
    const pct = fin(p.pnl_pct_of_collateral) ? factPct(p.pnl_pct_of_collateral, 1, true) : null;
    const margin = !hide.all && fin(p.collateral_usd) ? factMoney(p.collateral_usd) : null;
    rows.push({
      label: 'Unrealized P&L',
      value: factMoney(p.unrealized_pnl_usd, true),
      sub: pct ? (margin ? `${pct} on ${margin} margin` : `${pct} of margin`) : null,
      tone: p.unrealized_pnl_usd > 0 ? 'gain' : p.unrealized_pnl_usd < 0 ? 'loss' : null,
      pnl: true,
    });
  }
  if (fin(p.size)) rows.push({ label: 'Size', value: `${factSize(p.size)} ${p.market}`, sub: `${sideWord(p.side)}${fin(p.leverage) ? ` · ${factLev(p.leverage)}` : ''}` });
  if (fin(p.entry_price)) rows.push({ label: 'Entry price', value: factPrice(p.entry_price) });
  if (fin(p.mark_price)) rows.push({ label: 'Price now', value: factPrice(p.mark_price) });
  rows.push(...liqRows(p.liquidation_price, p.liquidation_distance_pct));
  rows.push(planRow(p));
  return {
    type: 'facts',
    kind: 'position',
    title: `Your ${p.account === 'live' ? 'live ' : ''}${p.market} ${p.side === 'short' ? 'short' : 'long'}`,
    position_id: p.position_id,
    market: p.market,
    side: asSide(p.side),
    rows,
    warning: null,
    note: null,
    as_of: asOf,
  };
}

const ESTIMATE = 'Estimate. Excludes fees and funding.';

function moveTitle(market: string, move: number | null, price: number | null): string {
  if (fin(move) && Math.abs(move) >= 0.05) return `If ${market} ${move < 0 ? 'falls' : 'rises'} ${factPct(Math.abs(move))}`;
  if (fin(price)) return `If ${market} is at ${factPrice(price)}`;
  return `${market} scenario`;
}

/** A what_if result (an open position or a hypothetical one) as a card. null when it is not usable. */
export function scenarioFactsCard(w: Record<string, unknown>, hide: FactsHide, asOf: string): FactsCard | null {
  if (!w || typeof w !== 'object' || 'error' in w) return null;
  const market = typeof w.market === 'string' ? w.market : null;
  if (!market) return null;
  const side = asSide(w.side);
  if (w.mode === 'position') {
    const price = fin(w.price_usd) ? w.price_usd : null;
    const move = fin(w.move_from_current_pct) ? w.move_from_current_pct : null;
    const liq = fin(w.liquidation_price_usd) ? w.liquidation_price_usd : null;
    const crossed = w.liquidated_at_price === true;
    const rows: FactRow[] = [];
    if (price !== null) rows.push({ label: 'Price', value: factPrice(price), sub: move !== null ? `${factPct(move, 1, true)} from now` : null });
    if (!hide.pnl && fin(w.pnl_at_price_usd)) {
      const pnl = w.pnl_at_price_usd;
      rows.push({
        label: crossed ? 'Margin at risk' : 'Est. P&L',
        value: factMoney(pnl, true),
        sub: fin(w.pnl_at_price_pct_of_margin) ? `${factPct(w.pnl_at_price_pct_of_margin, 1, true)} of margin` : null,
        tone: pnl > 0 ? 'gain' : pnl < 0 ? 'loss' : null,
        pnl: true,
      });
    }
    if (crossed) rows.push({ label: 'From liquidation', value: 'Past it', tone: 'risk' });
    else rows.push(...liqRows(null, fin(w.liquidation_distance_at_price_pct) ? w.liquidation_distance_at_price_pct : null));
    if (liq !== null) rows.push({ label: 'Liquidation price', value: factPrice(liq) });
    const line = Array.isArray(w.plan_lines) ? (w.plan_lines[0] as Record<string, unknown> | undefined) : undefined;
    if (line && fin(line.level_usd)) {
      rows.push({
        label: 'Your line',
        value: factPrice(line.level_usd),
        sub: line.reached_at_price === true ? 'Reached at this price' : fin(line.distance_at_price_pct) ? `${factPct(line.distance_at_price_pct)} away` : null,
      });
    }
    return {
      type: 'facts',
      kind: 'scenario',
      title: moveTitle(market, move, price),
      position_id: typeof w.position_id === 'string' ? w.position_id : null,
      market,
      side,
      rows,
      warning: crossed
        ? `This price is past your liquidation price${liq !== null ? ` (${factPrice(liq)})` : ''}. The position would be closed before it got there, so the result is the margin on it, not a forecast.`
        : null,
      note: ESTIMATE,
      as_of: asOf,
    };
  }
  if (w.mode === 'new_position') {
    const rows: FactRow[] = [];
    if (fin(w.size)) rows.push({ label: 'Size', value: `${factSize(w.size)} ${market}`, sub: `${sideWord(String(w.side))}${fin(w.leverage) ? ` · ${factLev(w.leverage)}` : ''}` });
    if (fin(w.est_fill_price_usd)) rows.push({ label: 'Entry price (est.)', value: factPrice(w.est_fill_price_usd) });
    if (fin(w.liquidation_price_usd)) rows.push({ label: 'Liquidation price', value: factPrice(w.liquidation_price_usd) });
    if (fin(w.liquidation_distance_pct)) {
      const typical = fin(w.liquidation_distance_in_typical_daily_moves) ? `About ${w.liquidation_distance_in_typical_daily_moves.toFixed(1)} typical daily moves` : null;
      rows.push({ label: 'From liquidation', value: factPct(w.liquidation_distance_pct), sub: typical, tone: w.liquidation_distance_pct <= RISK_PCT ? 'risk' : null });
    }
    if (fin(w.funding_cost_per_day_usd)) {
      const f = w.funding_cost_per_day_usd;
      rows.push({ label: f >= 0 ? 'Funding per day' : 'Funding received per day', value: factMoney(Math.abs(f)), sub: 'At the current rate' });
    }
    const at = w.at_price && typeof w.at_price === 'object' ? (w.at_price as Record<string, unknown>) : null;
    let warning: string | null = null;
    if (at && fin(at.price_usd)) {
      rows.push({ label: 'At price', value: factPrice(at.price_usd), sub: fin(at.move_from_current_pct) ? `${factPct(at.move_from_current_pct, 1, true)} from now` : null });
      if (!hide.pnl && fin(at.pnl_at_price_usd)) {
        const pnl = at.pnl_at_price_usd;
        rows.push({ label: 'Est. P&L there', value: factMoney(pnl, true), tone: pnl > 0 ? 'gain' : pnl < 0 ? 'loss' : null, pnl: true });
      }
      if (at.liquidated_at_price === true) warning = 'That price is past the liquidation price: the position would be closed before it got there.';
    }
    const lev = fin(w.leverage) ? `${factLev(w.leverage)} ` : '';
    return {
      type: 'facts',
      kind: 'scenario',
      title: `A ${lev}${market} ${side ?? 'long'}${fin(w.margin_usd) ? ` with ${factMoney(w.margin_usd)}` : ''}`,
      position_id: null,
      market,
      side,
      rows,
      warning,
      note: 'Estimate on practice-venue maths. Excludes fees and funding after opening. Nothing is placed.',
      as_of: asOf,
    };
  }
  return null;
}

/** What funding costs or pays this position at the current hourly rate. null without a rate or a price. */
export function fundingFactsCard(p: FactsPosition, ratePctPerHour: number | null, hide: FactsHide, asOf: string): FactsCard | null {
  if (!fin(ratePctPerHour) || !fin(p.size) || !fin(p.mark_price)) return null;
  const long = p.side !== 'short';
  const pays = ratePctPerHour === 0 ? null : (ratePctPerHour > 0) === long;
  const notional = Math.abs(p.size * p.mark_price);
  const perHour = (notional * Math.abs(ratePctPerHour)) / 100;
  const rows: FactRow[] = [
    {
      label: 'Funding rate',
      value: `${factPct(ratePctPerHour, 4, true)} an hour`,
      sub: ratePctPerHour > 0 ? 'Longs pay shorts' : ratePctPerHour < 0 ? 'Shorts pay longs' : 'Neither side pays',
    },
    { label: `Your ${long ? 'long' : 'short'}`, value: pays === null ? 'Pays nothing' : pays ? 'Pays' : 'Receives' },
  ];
  if (!hide.pnl && pays !== null) {
    rows.push({ label: pays ? 'Est. cost per hour' : 'Est. received per hour', value: factMoney(perHour), pnl: true });
    rows.push({ label: pays ? 'Est. cost per day' : 'Est. received per day', value: factMoney(perHour * 24), pnl: true });
  }
  return {
    type: 'facts',
    kind: 'funding',
    title: `Funding on your ${p.market} ${long ? 'long' : 'short'}`,
    position_id: p.position_id,
    market: p.market,
    side: asSide(p.side),
    rows,
    warning: null,
    note: 'At the current rate and position size. The rate changes every hour.',
    as_of: asOf,
  };
}
