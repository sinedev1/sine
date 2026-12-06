/**
 * Calculators: compare leverage, close part of a position, funding cost over a period, and a
 * stress test. Pure functions over figures the caller has read (quotes, positions, funding);
 * every number is computed here and every cell is formatted here, so neither the app nor the
 * chat model does arithmetic. The same table goes out of POST /agent/calc and as a chat card.
 *
 * Shape: `columns` are the headers of `cells` (the row label column has no header). A row with
 * pnl: true is a profit or loss figure; the server leaves those rows out while the trader hides
 * P&L, and the app should hide them too if it hides P&L locally.
 *
 * Copy rules: plain long/short, "×" for leverage, typographic minus, sentence case, facts only.
 */
import { isLiquidatable, liqDistancePct, liquidationPrice, pricePnl } from '../perps/paper/math.js';
import type { Side } from '../perps/types.js';
import { factMoney, factPct, factPrice } from './chat-facts.js';
import { fmtFundingHourly, fmtLev } from './insights.js';
import type { TradingRules } from './settings.js';

export const CALC_KINDS = ['compare_leverage', 'partial_close', 'funding_cost', 'stress'] as const;
export type CalcKind = (typeof CALC_KINDS)[number];
export type CalcTone = 'calm' | 'notice' | 'warn';

export interface CalcRow {
  label: string;
  cells: string[];
  tone?: CalcTone;
  pnl?: boolean;
}

export interface CalcTable {
  kind: CalcKind;
  title: string;
  /** Headers of the cells, one per cell. */
  columns: string[];
  rows: CalcRow[];
  /** The assumptions ("Before fees and funding."). */
  note: string;
}

export type CalcResult = CalcTable & { as_of: string };

/** A table plus one template sentence about it (for a chat reply written without the model). */
export interface CalcOutput {
  table: CalcTable;
  summary: string;
}

export const MAX_LEVERAGES = 4;
export const DEFAULT_STRESS_MOVES = [-10, -5, -2, 2, 5, 10] as const;
export const MAX_STRESS_MOVES = 8;

const MINUS = '−';
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const sideWord = (s: Side) => (s === 'short' ? 'short' : 'long');
/** "$100", "$12.34", "−$3.10" (cents only when there are any). */
export const money = (x: number, signed = false) => factMoney(x, signed).replace(/\.00$/, '');
const price = (x: number) => factPrice(x);
const pct = (x: number, dp = 1) => factPct(Math.abs(x), dp);
/** "−10%", "+2.5%". */
export const movePct = (m: number) => factPct(m, Number.isInteger(m) ? 0 : 1, true);
/** "1.25 SOL" with up to 6 significant figures. */
export const fmtSize = (x: number, market: string) => `${Number(Math.abs(x).toPrecision(6)).toLocaleString('en-US', { maximumFractionDigits: 6 })} ${market}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "24 hours", "3 days", "1 day", "36 hours". */
export function fmtPeriod(hours: number): string {
  if (hours >= 48 && hours % 24 === 0) return `${hours / 24} days`;
  if (hours === 24) return '1 day';
  const h = Number(hours.toFixed(1));
  return `${h} hour${h === 1 ? '' : 's'}`;
}

/** Funding paid (positive) or received (negative) by a side over a number of hours, USD. */
export function fundingOver(side: Side, notionalUsd: number, ratePctPerHour: number, hours: number): number {
  return (Math.abs(notionalUsd) * ratePctPerHour * hours * (side === 'long' ? 1 : -1)) / 100;
}

const paysCell = (usd: number) => (Math.abs(usd) < 0.005 ? 'Nothing' : usd > 0 ? `Pays ${money(usd)}` : `Receives ${money(-usd)}`);

// ---------------------------------------------------------------- compare leverage

export interface LeverageQuote {
  leverage: number;
  notional_usd: number;
  /** Estimated fill. */
  fill_price: number;
  liq_price: number | null;
  fee_usd: number | null;
}

/** Adverse move from the fill to liquidation, percent; null when the position cannot be liquidated. */
function liqMove(side: Side, fill: number, liq: number | null): number | null {
  if (!fin(liq) || liq <= 0 || !(fill > 0)) return null;
  return Math.max(0, liqDistancePct(side, fill, liq));
}

export function compareLeverage(a: {
  market: string;
  side: Side;
  margin_usd: number;
  /** The current price. */
  mark: number;
  quotes: LeverageQuote[];
  funding_rate_pct_per_hour: number | null;
  rules: TradingRules;
  hidePnl: boolean;
  /** Leverages asked for that the market does not allow (left out of the table). */
  dropped?: number[];
  max_leverage?: number | null;
}): CalcOutput {
  const qs = [...a.quotes].sort((x, y) => x.leverage - y.leverage);
  const moves = qs.map((q) => liqMove(a.side, q.fill_price, q.liq_price));
  const rows: CalcRow[] = [
    { label: 'Position size', cells: qs.map((q) => money(q.notional_usd)) },
    { label: 'Liquidation price', cells: qs.map((q) => (fin(q.liq_price) && q.liq_price > 0 ? price(q.liq_price) : 'None')) },
    { label: 'Move to liquidation', cells: moves.map((m) => (m === null ? 'None' : pct(m))) },
  ];
  if (!a.hidePnl) {
    for (const m of [1, 5]) {
      rows.push({
        label: `${m}% against you`,
        cells: qs.map((q, i) => (moves[i] !== null && m >= moves[i]! ? 'Liquidated' : money(-(q.notional_usd * m) / 100, true))),
        pnl: true,
      });
    }
  }
  if (fin(a.funding_rate_pct_per_hour)) {
    rows.push({ label: 'Funding a day', cells: qs.map((q) => paysCell(fundingOver(a.side, q.notional_usd, a.funding_rate_pct_per_hour!, 24))) });
  }
  if (qs.every((q) => fin(q.fee_usd))) rows.push({ label: 'Fee to open', cells: qs.map((q) => factMoney(q.fee_usd!)) });

  const notes = [`At ${a.market} ${price(a.mark)} now, before fees and funding unless shown.`];
  if (fin(a.funding_rate_pct_per_hour)) notes.push('Funding uses the current rate, which changes every hour.');
  const over = fin(a.rules.max_leverage) ? qs.filter((q) => q.leverage > a.rules.max_leverage!).map((q) => fmtLev(q.leverage)) : [];
  if (over.length) notes.push(`You set a maximum of ${fmtLev(a.rules.max_leverage!)} for yourself; ${over.join(' and ')} ${over.length === 1 ? 'is' : 'are'} above it.`);
  if (a.dropped?.length && fin(a.max_leverage)) notes.push(`${a.dropped.map(fmtLev).join(' and ')} ${a.dropped.length === 1 ? 'is' : 'are'} above the ${fmtLev(a.max_leverage)} this market allows.`);

  const table: CalcTable = {
    kind: 'compare_leverage',
    title: `${a.market} ${sideWord(a.side)} with ${money(a.margin_usd)} margin`,
    columns: qs.map((q) => fmtLev(q.leverage)),
    rows,
    note: notes.join(' '),
  };
  const first = qs[0];
  const last = qs[qs.length - 1];
  const dist = (m: number | null) => (m === null ? 'no liquidation price' : pct(m));
  const summary =
    first && last && first !== last
      ? `At ${fmtLev(first.leverage)} the price can move ${dist(moves[0]!)} against you before liquidation; at ${fmtLev(last.leverage)}, ${dist(moves[moves.length - 1]!)}.`
      : first
        ? moves[0] === null
          ? `At ${fmtLev(first.leverage)} this position has no liquidation price.`
          : `At ${fmtLev(first.leverage)} the price can move ${pct(moves[0]!)} against you before liquidation.`
        : 'No leverage in that list is allowed on this market.';
  return { table, summary };
}

// ---------------------------------------------------------------- partial close

export interface CalcPosition {
  /** "SOL long" */
  market: string;
  side: Side;
  size: number;
  entry: number;
  mark: number;
  collateral_usd: number;
  liq_price: number | null;
  /** Funding paid so far (negative = received); null when not known. */
  funding_paid_usd: number | null;
}

export function partialClose(a: {
  position: CalcPosition;
  close_pct: number;
  /** Practice: taker fee rate and maintenance margin rate. Live: null (the venue sets both). */
  fee_rate: number | null;
  mmr: number | null;
  account: 'practice' | 'live';
  hidePnl: boolean;
}): CalcOutput {
  const p = a.position;
  const f = Math.min(100, Math.max(0, a.close_pct)) / 100;
  const full = f >= 1;
  const closeSize = p.size * f;
  const remain = p.size - closeSize;
  const gross = pricePnl(p.side, p.entry, closeSize, p.mark);
  const fee = fin(a.fee_rate) ? closeSize * p.mark * a.fee_rate : null;
  const fundingPart = fin(p.funding_paid_usd) ? p.funding_paid_usd * f : null;
  const realized = gross - (fee ?? 0) - (fundingPart ?? 0);
  const marginAfter = p.collateral_usd * (1 - f);
  const liqNow = fin(p.liq_price) && p.liq_price > 0 ? p.liq_price : null;
  // Practice: the margin and funding go down in proportion, as the practice account does it.
  const liqAfter =
    full || !fin(a.mmr) ? null : liquidationPrice(p.side, p.entry, remain, marginAfter - (fin(p.funding_paid_usd) ? p.funding_paid_usd * (1 - f) : 0), a.mmr);
  const distNow = liqNow !== null ? Math.max(0, liqDistancePct(p.side, p.mark, liqNow)) : null;
  const distAfter = liqAfter !== null && liqAfter > 0 ? Math.max(0, liqDistancePct(p.side, p.mark, liqAfter)) : null;
  const closed = 'Closed';
  const venue = 'Set by Phoenix';
  const rows: CalcRow[] = [
    { label: 'Size', cells: [fmtSize(p.size, p.market), full ? closed : fmtSize(remain, p.market)] },
    { label: 'Margin', cells: [money(p.collateral_usd), full ? closed : money(marginAfter)] },
    { label: 'Position value', cells: [money(p.size * p.mark), full ? closed : money(remain * p.mark)] },
    {
      label: 'Liquidation price',
      cells: [liqNow !== null ? price(liqNow) : 'None', full ? closed : a.mmr === null ? venue : liqAfter !== null && liqAfter > 0 ? price(liqAfter) : 'None'],
    },
    { label: 'Move to liquidation', cells: [distNow !== null ? pct(distNow) : 'None', full ? closed : a.mmr === null ? venue : distAfter !== null ? pct(distAfter) : 'None'] },
  ];
  if (!a.hidePnl) {
    rows.push({ label: 'Open result', cells: [money(pricePnl(p.side, p.entry, p.size, p.mark), true), full ? closed : money(pricePnl(p.side, p.entry, remain, p.mark), true)], pnl: true });
    rows.push({ label: 'Realized on the part closed', cells: ['', money(realized, true)], pnl: true });
  }
  const pctText = `${Number((f * 100).toFixed(1))}%`;
  const notes = [`At the current price, ${price(p.mark)}; the fill can differ slightly.`];
  if (a.account === 'practice') {
    if (fee !== null) notes.push(`The realized figure is after a closing fee of about ${money(fee)}${fundingPart !== null && Math.abs(fundingPart) >= 0.005 ? ` and ${money(Math.abs(fundingPart))} of funding the closed part has ${fundingPart > 0 ? 'paid' : 'received'}` : ''}.`);
  } else {
    notes.push("Before Phoenix's closing fee. Phoenix works out the new liquidation price after the close.");
  }
  const table: CalcTable = { kind: 'partial_close', title: `Close ${pctText} of your ${p.market} ${sideWord(p.side)}`, columns: ['Now', full ? 'After closing' : 'After'], rows, note: notes.join(' ') };
  const result = a.hidePnl ? '' : ` The part closed would realize ${realized >= 0 ? 'a gain' : 'a loss'} of about ${money(Math.abs(realized))}${a.account === 'practice' ? ' after the closing fee' : ', before fees'}.`;
  const summary = full
    ? `Closing all of your ${p.market} ${sideWord(p.side)} leaves nothing open.${result}`
    : `Closing ${pctText} leaves ${fmtSize(remain, p.market)} on ${money(marginAfter)} of margin${
        a.mmr !== null && liqAfter !== null && liqAfter > 0 ? `; the liquidation price would be ${price(liqAfter)}` : ''
      }.${result}`;
  return { table, summary };
}

// ---------------------------------------------------------------- funding cost

export function fundingCostTable(a: {
  market: string;
  side: Side;
  notional_usd: number;
  margin_usd: number | null;
  hours: number;
  rate_now: number | null;
  median: { rate: number; samples: number; coverage_days: number } | null;
  /** "your SOL long" or "a $1,000 SOL long". */
  subject: string;
}): CalcOutput {
  const period = fmtPeriod(a.hours);
  const cost = (rate: number | null) => (fin(rate) ? fundingOver(a.side, a.notional_usd, rate, a.hours) : null);
  const now = cost(a.rate_now);
  const med = cost(a.median?.rate ?? null);
  const none = 'Not known';
  const short = 'Not enough history';
  const rows: CalcRow[] = [
    { label: 'Rate', cells: [fin(a.rate_now) ? fmtFundingHourly(a.rate_now) : none, a.median ? fmtFundingHourly(a.median.rate) : short] },
    { label: `Over ${period}`, cells: [now !== null ? paysCell(now) : none, med !== null ? paysCell(med) : short] },
  ];
  if (fin(a.margin_usd) && a.margin_usd > 0) {
    const share = (x: number | null) => (x === null ? none : x <= 0 ? 'None' : `${pct((x / a.margin_usd!) * 100)} of margin`);
    rows.push({ label: 'Share of margin', cells: [now !== null ? share(now) : none, a.median ? share(med) : short] });
  }
  const notes = [`Funding is a rate that changes every hour; these figures hold it fixed for ${period}. A positive rate means longs pay shorts.`];
  if (a.median) notes.push(`The median is of ${a.median.samples} readings sine recorded over ${Number(a.median.coverage_days.toFixed(1))} days.`);
  const table: CalcTable = { kind: 'funding_cost', title: `Funding on ${a.subject} over ${period}`, columns: ['Now', '30-day median'], rows, note: notes.join(' ') };
  const verb = (x: number, would = false) =>
    Math.abs(x) < 0.005 ? (would ? 'would pay nothing' : 'pays nothing') : x > 0 ? `${would ? 'would pay' : 'pays'} about ${money(x)}` : `${would ? 'would receive' : 'receives'} about ${money(-x)}`;
  const summary =
    now === null
      ? `The current funding rate for ${a.market} is not available right now.`
      : `At the current rate ${a.subject} ${verb(now)} in funding over ${period}${med !== null ? `; at the 30-day median it ${verb(med, true)}` : ''}. The rate changes every hour.`;
  return { table, summary };
}

// ---------------------------------------------------------------- stress

export interface StressPosition extends CalcPosition {
  /** "SOL long" */
  label: string;
}

interface StressPoint {
  pnl: number;
  liquidated: boolean;
  /** Percent to liquidation after the move; null when it cannot be liquidated. */
  dist: number | null;
  price: number;
}

function stressPoint(p: StressPosition, m: number): StressPoint {
  const px = p.mark * (1 + m / 100);
  const liq = fin(p.liq_price) && p.liq_price > 0 ? p.liq_price : null;
  const liquidated = liq !== null && isLiquidatable(p.side, px, liq);
  return { price: px, liquidated, pnl: liquidated ? -p.collateral_usd : pricePnl(p.side, p.entry, p.size, px), dist: liq === null ? null : Math.max(0, liqDistancePct(p.side, px, liq)) };
}

export function stressTest(a: { positions: StressPosition[]; moves: number[]; hidePnl: boolean; liqWarnPct: number | null; scope: 'position' | 'account' }): CalcOutput {
  const moves = [...new Set(a.moves.filter((m) => fin(m) && m !== 0))].sort((x, y) => x - y).slice(0, MAX_STRESS_MOVES);
  const tone = (pts: StressPoint[]): CalcTone | undefined =>
    pts.some((x) => x.liquidated) ? 'warn' : fin(a.liqWarnPct) && pts.some((x) => x.dist !== null && x.dist <= a.liqWarnPct!) ? 'notice' : undefined;
  const withTone = (r: CalcRow, t: CalcTone | undefined): CalcRow => (t ? { ...r, tone: t } : r);

  if (a.scope === 'position' && a.positions.length === 1) {
    const p = a.positions[0]!;
    const cell = (pt: StressPoint) => [price(pt.price), ...(a.hidePnl ? [] : [money(pt.pnl, true)]), pt.liquidated ? 'Liquidated' : pt.dist === null ? 'None' : pct(pt.dist)];
    const nowPt = stressPoint(p, 0);
    const pts = moves.map((m) => stressPoint(p, m));
    const rows: CalcRow[] = [withTone({ label: 'Now', cells: cell(nowPt) }, tone([nowPt])), ...moves.map((m, i) => withTone({ label: movePct(m), cells: cell(pts[i]!) }, tone([pts[i]!])))];
    const table: CalcTable = {
      kind: 'stress',
      title: `Your ${p.label} if ${p.market} moves`,
      columns: ['Price', ...(a.hidePnl ? [] : ['Open result']), 'To liquidation'],
      rows,
      note: `Moves in the price of ${p.market} from now, ${price(p.mark)}. Before fees and funding. A liquidated position loses its margin.`,
    };
    const worstIdx = p.side === 'long' ? 0 : moves.length - 1;
    const worst = pts[worstIdx];
    const liqMoves = moves.filter((_, i) => pts[i]!.liquidated);
    const nearestLiq = p.side === 'long' ? liqMoves[liqMoves.length - 1] : liqMoves[0];
    const summary =
      nearestLiq !== undefined
        ? `A move of ${movePct(nearestLiq)} in ${p.market} would liquidate your ${p.label}.`
        : worst && worst.dist !== null
          ? `None of these moves reaches liquidation; at ${movePct(moves[worstIdx]!)} your ${p.label} would be ${pct(worst.dist)} from it.`
          : `None of these moves reaches liquidation for your ${p.label}.`;
    return { table, summary };
  }

  // Account-wide: every market moves by the same percent at once.
  const n = a.positions.length;
  const nearest = (pts: StressPoint[]) => {
    const liq = pts.map((pt, i) => ({ pt, p: a.positions[i]! })).filter((x) => x.pt.liquidated);
    if (liq.length === 1) return `${cap(liq[0]!.p.label)} liquidated`;
    if (liq.length > 1) return `${liq.length} liquidated`;
    const near = pts
      .map((pt, i) => ({ pt, p: a.positions[i]! }))
      .filter((x) => x.pt.dist !== null)
      .sort((x, y) => x.pt.dist! - y.pt.dist!)[0];
    return near ? `${cap(near.p.label)}, ${pct(near.pt.dist!)}` : 'None';
  };
  const cell = (pts: StressPoint[]) => [...(a.hidePnl ? [] : [money(pts.reduce((s, x) => s + x.pnl, 0), true)]), nearest(pts)];
  const nowPts = a.positions.map((p) => stressPoint(p, 0));
  const grid = moves.map((m) => a.positions.map((p) => stressPoint(p, m)));
  const rows: CalcRow[] = n ? [withTone({ label: 'Now', cells: cell(nowPts) }, tone(nowPts)), ...moves.map((m, i) => withTone({ label: movePct(m), cells: cell(grid[i]!) }, tone(grid[i]!)))] : [];
  const table: CalcTable = {
    kind: 'stress',
    title: n === 1 ? `Your ${a.positions[0]!.label} if prices move` : `Your ${n} open positions if prices move`,
    columns: [...(a.hidePnl ? [] : [n === 1 ? 'Open result' : 'Open result, all']), 'Nearest liquidation'],
    rows,
    note: n
      ? `Every market moves by the same percent at once, from now, which real markets rarely do exactly. Before fees and funding. A liquidated position loses its margin. Positions: ${a.positions.map((p) => p.label).join(', ')}.`
      : 'You have no open positions.',
  };
  const liqCount = grid.map((pts) => pts.filter((x) => x.liquidated).length);
  const downIdx = 0;
  const upIdx = moves.length - 1;
  const parts: string[] = [];
  if (!n) parts.push('You have no open positions to stress.');
  else {
    for (const i of [downIdx, upIdx]) {
      if (i < 0 || moves[i] === undefined) continue;
      const k = liqCount[i]!;
      parts.push(k ? `at ${movePct(moves[i]!)} ${k === n && n > 1 ? 'all of them' : `${k} of ${n}`} would be liquidated` : `at ${movePct(moves[i]!)} none would be liquidated`);
    }
  }
  const summary = n ? `${cap([...new Set(parts)].join('; '))}.` : parts[0]!;
  return { table, summary };
}
