/**
 * The weekly reflection on a recap: counts, the net result and costs of the trades closed in the
 * period, a cumulative curve by day, and three template sentences over counted facts (one thing
 * consistent with the trader's own rules or plans, one trade worth a second look, one question).
 * Pure functions only: no model, no score, no judgement. null when nothing true can be said.
 */
import { fmtLev } from './insights.js';
import type { TradingRules } from './settings.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const round2 = (x: number) => Math.round(x * 100) / 100 + 0;

export interface ReflectionTrade {
  market: string;
  side: 'long' | 'short';
  closed_at: string;
  /** Highest leverage while open; null when not known. */
  leverage: number | null;
  margin_usd: number | null;
  /** Best known result (net, or the estimate); null when unknown. */
  realized_pnl_usd: number | null;
  /** null unless the result is exact. */
  fees_usd: number | null;
  funding_usd: number | null;
  had_plan: boolean;
}

export interface Reflection {
  trades: number;
  plans: number;
  net_usd: number | null;
  costs_usd: number | null;
  curve: Array<{ day: string; cumulative_usd: number }>;
  consistent: string | null;
  review: string | null;
  question: string | null;
}

const day = (iso: string) => iso.slice(0, 10);
const dayLabel = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
const name = (t: ReflectionTrade) => `${t.market} ${t.side}`;
const trades = (n: number) => `${n} closed trade${n === 1 ? '' : 's'}`;

/** One point per UTC day of the period (start to end), cumulative known results. */
export function resultCurve(ts: ReflectionTrade[], start: Date, end: Date): Reflection['curve'] {
  const byDay = new Map<string, number>();
  for (const t of ts) if (fin(t.realized_pnl_usd)) byDay.set(day(t.closed_at), (byDay.get(day(t.closed_at)) ?? 0) + t.realized_pnl_usd);
  const out: Reflection['curve'] = [];
  let sum = 0;
  const first = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  for (let d = first; d <= end.getTime(); d += 86400_000) {
    const key = new Date(d).toISOString().slice(0, 10);
    sum += byDay.get(key) ?? 0;
    out.push({ day: key, cumulative_usd: round2(sum) });
  }
  return out;
}

export function buildReflection(a: { trades: ReflectionTrade[]; rules: TradingRules; start: Date; end: Date }): Reflection | null {
  const ts = a.trades;
  if (!ts.length) return null;
  const known = ts.filter((t) => fin(t.realized_pnl_usd));
  const plans = ts.filter((t) => t.had_plan).length;
  const exact = ts.filter((t) => fin(t.fees_usd) && fin(t.funding_usd));
  const net = known.length ? round2(known.reduce((s, t) => s + t.realized_pnl_usd!, 0)) : null;
  const costs = exact.length ? round2(exact.reduce((s, t) => s + t.fees_usd! + t.funding_usd!, 0)) : null;

  // Against the trader's own rules: leverage and margin per trade.
  const maxLev = a.rules.max_leverage;
  const maxMargin = a.rules.max_margin_usd;
  const levKnown = fin(maxLev) ? ts.filter((t) => fin(t.leverage) && t.leverage! > 0) : [];
  const overLev = levKnown.filter((t) => t.leverage! > maxLev! + 1e-6);
  const marginKnown = fin(maxMargin) ? ts.filter((t) => fin(t.margin_usd) && t.margin_usd! > 0) : [];
  const overMargin = marginKnown.filter((t) => t.margin_usd! > maxMargin! + 0.005);

  let consistent: string | null = null;
  const all = (n: number) => (n === 1 ? 'Your one closed trade' : `All ${trades(n)}`);
  if (levKnown.length && !overLev.length) consistent = `${all(levKnown.length)} with a known leverage stayed within your ${fmtLev(maxLev!)} limit.`;
  else if (marginKnown.length && !overMargin.length) consistent = `${all(marginKnown.length)} stayed within your margin rule.`;
  else if (plans === ts.length) consistent = ts.length === 1 ? 'Your one closed trade had a plan.' : `Every one of your ${trades(ts.length)} had a plan.`;
  else if (plans > 0) consistent = `${plans} of your ${trades(ts.length)} had a plan.`;

  let review: string | null = null;
  let reviewTrade: ReflectionTrade | null = null;
  if (overLev.length) {
    reviewTrade = [...overLev].sort((x, y) => y.leverage! - x.leverage!)[0]!;
    review = `Your ${name(reviewTrade)} closed on ${dayLabel(reviewTrade.closed_at)} reached ${fmtLev(Number(reviewTrade.leverage!.toFixed(1)))}, above your ${fmtLev(maxLev!)} limit.`;
  } else if (overMargin.length) {
    reviewTrade = [...overMargin].sort((x, y) => y.margin_usd! - x.margin_usd!)[0]!;
    review = `Your ${name(reviewTrade)} closed on ${dayLabel(reviewTrade.closed_at)} used more margin than your rule.`;
  } else {
    const losses = known.filter((t) => t.realized_pnl_usd! < 0).sort((x, y) => x.realized_pnl_usd! - y.realized_pnl_usd!);
    if (losses.length) {
      reviewTrade = losses[0]!;
      review = `Your largest loss was the ${name(reviewTrade)} closed on ${dayLabel(reviewTrade.closed_at)}${reviewTrade.had_plan ? '' : ', which had no plan'}.`;
    }
  }

  const noPlan = ts.length - plans;
  const question = reviewTrade
    ? `What led you to close the ${name(reviewTrade)} when you did?`
    : noPlan > 0
      ? `What would a plan have said for the ${noPlan === 1 ? 'trade' : `${noPlan} trades`} without one?`
      : 'Which of these trades would you take again the same way?';

  return { trades: ts.length, plans, net_usd: net, costs_usd: costs, curve: resultCurve(ts, a.start, a.end), consistent, review, question };
}
