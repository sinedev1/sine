/**
 * Patterns counted from the trader's own history, shared by the home overview (one pattern at
 * most) and the trading fingerprint ("How you trade": up to four). Pure functions only: no
 * database, no network, no model. Every pattern is an observable count with its sample; under the
 * minimum sample there is no pattern at all. Neutral wording: facts with numbers, never a
 * diagnosis, a score or a suggestion.
 */
import type { Side } from '../perps/types.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const r = (x: number, dp = 2) => Number(x.toFixed(dp));
const sideWord = (s: Side) => (s === 'short' ? 'short' : 'long');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const lev = (x: number) => `${Number.isInteger(x) ? x : Number(x.toFixed(1))}×`;

/** Too few trades say nothing: patterns need at least this many in the period. */
export const PATTERN_MIN_TRADES = 8;
export const PATTERN_DAYS = 30;
/** "Within 15 minutes of closing a loss." */
export const REOPEN_WINDOW_MIN = 15;
/** An open position at this multiple of the trader's median leverage, or more, is mentioned. */
export const LEVERAGE_MULTIPLE = 2;
/** Fingerprint comparisons: each group needs this many trades with a known result... */
export const GROUP_MIN_TRADES = 4;
/** ...and the two groups' rates must differ by at least this many percentage points. */
export const RATE_GAP_POINTS = 15;
/** Holding times: one group held at least this many times longer than the other. */
export const HOLD_RATIO_MIN = 1.5;
/** Holding times need at least this many winners and this many losers. */
export const HOLD_GROUP_MIN = 3;

export interface HistoryTrade {
  id: string;
  market: string;
  side: Side;
  /** null when not known (live trades imported from the venue's history: cross margin). */
  leverage: number | null;
  opened_at: string;
  closed_at: string | null;
  /** From the trade record (practice and live): net when known, else sine's estimate. null when unknown or still open. */
  realized_pnl_usd: number | null;
  had_plan: boolean;
}

export interface Pattern {
  id: string;
  text: string;
  count: number;
  of: number;
}

export const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export const numWord = (n: number) => (n >= 1 && n <= 9 ? ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][n - 1]! : String(n));

/** Positions opened within REOPEN_WINDOW_MIN after a position closed at a loss, in the period. */
export function reopenAfterLoss(trades: HistoryTrade[], now: Date, days = PATTERN_DAYS): Pattern | null {
  const since = now.getTime() - days * 86400_000;
  const opened = trades.filter((t) => new Date(t.opened_at).getTime() >= since);
  if (opened.length < PATTERN_MIN_TRADES) return null;
  const losses = trades.filter((t) => t.closed_at && fin(t.realized_pnl_usd) && t.realized_pnl_usd < 0).map((t) => new Date(t.closed_at!).getTime());
  if (!losses.length) return null;
  const quick = opened.filter((t) => {
    const o = new Date(t.opened_at).getTime();
    return losses.some((c) => o >= c && o - c <= REOPEN_WINDOW_MIN * 60_000);
  });
  if (quick.length < 3) return null;
  return {
    id: 'reopen_after_loss',
    count: quick.length,
    of: opened.length,
    text: `In the last ${days} days you opened ${numWord(quick.length)} of ${opened.length} positions within ${REOPEN_WINDOW_MIN} minutes of closing one at a loss.`,
  };
}

/** An open position at LEVERAGE_MULTIPLE times the trader's own median leverage or more. */
export function leverageAboveMedian(trades: HistoryTrade[], open: Array<{ id: string; market: string; side: Side; leverage: number }>, now: Date, days = PATTERN_DAYS): Pattern | null {
  const since = now.getTime() - days * 86400_000;
  for (const p of [...open].sort((a, b) => b.leverage - a.leverage)) {
    const past = trades.filter((t) => t.id !== p.id && fin(t.leverage) && t.leverage > 0 && new Date(t.opened_at).getTime() >= since);
    if (past.length < PATTERN_MIN_TRADES) return null;
    const med = median(past.map((t) => t.leverage!));
    if (med > 0 && p.leverage >= med * LEVERAGE_MULTIPLE && p.leverage - med >= 2) {
      return {
        id: 'leverage_above_median',
        count: 1,
        of: past.length,
        text: `Your ${p.market} ${sideWord(p.side)} is at ${lev(p.leverage)}. Over your last ${past.length} positions in ${days} days, your median was ${lev(r(med, 1))}.`,
      };
    }
  }
  return null;
}

/** Share of closed trades in the period that had a plan, when it is under half. */
export function planShare(trades: HistoryTrade[], now: Date, days = PATTERN_DAYS): Pattern | null {
  const since = now.getTime() - days * 86400_000;
  const closed = trades.filter((t) => t.closed_at && new Date(t.closed_at).getTime() >= since);
  if (closed.length < PATTERN_MIN_TRADES) return null;
  const withPlan = closed.filter((t) => t.had_plan).length;
  if (withPlan * 2 >= closed.length) return null;
  return {
    id: 'plan_share',
    count: withPlan,
    of: closed.length,
    text: `${cap(numWord(withPlan))} of your ${closed.length} closed trades in the last ${days} days had a plan.`.replace(/^Zero/, 'None'),
  };
}

/** The first pattern that applies, most specific first. At most one is shown on the overview. */
export function firstPattern(trades: HistoryTrade[], open: Array<{ id: string; market: string; side: Side; leverage: number }>, now: Date): Pattern | null {
  return reopenAfterLoss(trades, now) ?? leverageAboveMedian(trades, open, now) ?? planShare(trades, now);
}

// ---------------------------------------------------------------- closed-trade comparisons (fingerprint)

/** A closed trade with what the fingerprint compares. */
export interface ClosedTrade extends HistoryTrade {
  closed_at: string;
  held_ms: number;
}

const known = (ts: ClosedTrade[]) => ts.filter((t) => fin(t.realized_pnl_usd));
const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

/** How long losing trades were held against winning ones, when one is clearly longer. */
export function holdRatio(trades: ClosedTrade[]): Pattern | null {
  const k = known(trades);
  const wins = k.filter((t) => t.realized_pnl_usd! > 0);
  const losses = k.filter((t) => t.realized_pnl_usd! < 0);
  if (wins.length < HOLD_GROUP_MIN || losses.length < HOLD_GROUP_MIN) return null;
  const w = avg(wins.map((t) => t.held_ms));
  const l = avg(losses.map((t) => t.held_ms));
  if (!(w > 0) || !(l > 0)) return null;
  const n = wins.length + losses.length;
  if (l / w >= HOLD_RATIO_MIN) return { id: 'hold_ratio', count: losses.length, of: n, text: `You held losing trades ${(l / w).toFixed(1)}× longer than winning ones.` };
  if (w / l >= HOLD_RATIO_MIN) return { id: 'hold_ratio', count: wins.length, of: n, text: `You held winning trades ${(w / l).toFixed(1)}× longer than losing ones.` };
  return null;
}

/** How often trades with a plan ended in profit against trades without one, when the rates differ clearly. */
export function planResults(trades: ClosedTrade[]): Pattern | null {
  const k = known(trades);
  const a = k.filter((t) => t.had_plan);
  const b = k.filter((t) => !t.had_plan);
  if (a.length < GROUP_MIN_TRADES || b.length < GROUP_MIN_TRADES) return null;
  const aw = a.filter((t) => t.realized_pnl_usd! > 0).length;
  const bw = b.filter((t) => t.realized_pnl_usd! > 0).length;
  if (Math.abs((aw / a.length - bw / b.length) * 100) < RATE_GAP_POINTS) return null;
  return {
    id: 'plan_results',
    count: aw + bw,
    of: a.length + b.length,
    text: `Trades with a plan ended in profit ${aw} of ${a.length} times; trades without one, ${bw} of ${b.length}.`,
  };
}

/** How often trades above the trader's median leverage ended in a loss against the rest, when the rates differ clearly. */
export function leverageResults(trades: ClosedTrade[]): Pattern | null {
  const k = known(trades).filter((t) => fin(t.leverage) && t.leverage > 0);
  if (k.length < PATTERN_MIN_TRADES) return null;
  const med = r(median(k.map((t) => t.leverage!)), 1);
  const hi = k.filter((t) => t.leverage! > med + 1e-9);
  const lo = k.filter((t) => t.leverage! <= med + 1e-9);
  if (hi.length < GROUP_MIN_TRADES || lo.length < GROUP_MIN_TRADES) return null;
  const hl = hi.filter((t) => t.realized_pnl_usd! < 0).length;
  const ll = lo.filter((t) => t.realized_pnl_usd! < 0).length;
  if (Math.abs((hl / hi.length - ll / lo.length) * 100) < RATE_GAP_POINTS) return null;
  return {
    id: 'leverage_results',
    count: hl + ll,
    of: k.length,
    text: `Trades above ${lev(med)} ended in a loss ${hl} of ${hi.length} times; at ${lev(med)} or below, ${ll} of ${lo.length}.`,
  };
}
