/**
 * "How you trade": the trader's fingerprint over a period, from their closed trades. A few plain
 * figures (average hold, median leverage, most traded market, share with a plan, average win and
 * loss, fees and funding) and up to four patterns counted from the same trades. Pure functions
 * only: code computes every number, every sentence is a template, no model.
 *
 * Under the minimum sample (8 closed trades with a known result) there are no figures and no
 * patterns: the app says "Not enough trades yet". Every pattern carries its sample and period.
 */
import { heldLabel } from '../record/math.js';
import { factMoney } from './chat-facts.js';
import { holdRatio, leverageResults, median, PATTERN_MIN_TRADES, planResults, planShare, reopenAfterLoss, type ClosedTrade, type HistoryTrade, type Pattern } from './patterns.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const lev = (x: number) => `${Number.isInteger(x) ? x : Number(x.toFixed(1))}×`;

export const FINGERPRINT_DAYS = 90;
export const FINGERPRINT_MAX_PATTERNS = 4;

export type StatKey = 'avg_hold' | 'median_leverage' | 'top_market' | 'plan_share' | 'avg_win' | 'avg_loss' | 'fees_total' | 'funding_total';
export interface FingerprintStat {
  key: StatKey;
  label: string;
  value: string;
  pnl?: boolean;
}

export interface FingerprintTrade extends ClosedTrade {
  /** null when not known (an estimated live result). */
  fees_usd: number | null;
  /** Paid (negative = received); null when not known. */
  funding_usd: number | null;
}

export interface Fingerprint {
  period_days: number;
  trades: number;
  enough: boolean;
  stats: FingerprintStat[];
  patterns: Array<{ id: string; text: string; sample: string }>;
  hidden: boolean;
}

export const sampleLabel = (n: number, days: number) => `${n} trade${n === 1 ? '' : 's'}, ${days} days`;

/**
 * The fingerprint of the trades closed in the period. `history` also holds trades opened in the
 * period that are still open (for "opened within 15 minutes of a loss"). hidePnl leaves the money
 * rows out and sets hidden.
 */
export function buildFingerprint(a: { closed: FingerprintTrade[]; history: HistoryTrade[]; days: number; now: Date; hidePnl: boolean }): Fingerprint {
  const since = a.now.getTime() - a.days * 86400_000;
  const closed = a.closed.filter((t) => new Date(t.closed_at).getTime() >= since);
  const withResult = closed.filter((t) => fin(t.realized_pnl_usd));
  const enough = withResult.length >= PATTERN_MIN_TRADES;
  const base = { period_days: a.days, trades: closed.length, enough, hidden: a.hidePnl };
  if (!enough) return { ...base, stats: [], patterns: [] };

  const stats: FingerprintStat[] = [];
  stats.push({ key: 'avg_hold', label: 'Average hold', value: heldLabel(closed.reduce((s, t) => s + t.held_ms, 0) / closed.length) });
  const levs = closed.map((t) => t.leverage).filter((x): x is number => fin(x) && x > 0);
  if (levs.length) stats.push({ key: 'median_leverage', label: 'Median leverage', value: lev(Number(median(levs).toFixed(1))) });
  const byMarket = new Map<string, number>();
  for (const t of closed) byMarket.set(t.market, (byMarket.get(t.market) ?? 0) + 1);
  const [topMarket, topCount] = [...byMarket.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]!;
  stats.push({ key: 'top_market', label: 'Most traded', value: `${topMarket}, ${topCount} of ${closed.length}` });
  stats.push({ key: 'plan_share', label: 'With a plan', value: `${closed.filter((t) => t.had_plan).length} of ${closed.length}` });
  if (!a.hidePnl) {
    const wins = withResult.filter((t) => t.realized_pnl_usd! > 0).map((t) => t.realized_pnl_usd!);
    const losses = withResult.filter((t) => t.realized_pnl_usd! < 0).map((t) => t.realized_pnl_usd!);
    if (wins.length) stats.push({ key: 'avg_win', label: 'Average win', value: factMoney(wins.reduce((s, x) => s + x, 0) / wins.length, true), pnl: true });
    if (losses.length) stats.push({ key: 'avg_loss', label: 'Average loss', value: factMoney(losses.reduce((s, x) => s + x, 0) / losses.length, true), pnl: true });
    const fees = closed.map((t) => t.fees_usd).filter(fin);
    if (fees.length) stats.push({ key: 'fees_total', label: 'Fees paid', value: factMoney(fees.reduce((s, x) => s + x, 0)), pnl: true });
    const funding = closed.map((t) => t.funding_usd).filter(fin);
    if (funding.length) {
      const f = funding.reduce((s, x) => s + x, 0);
      stats.push({ key: 'funding_total', label: 'Funding', value: Math.abs(f) < 0.005 ? '$0.00' : `${factMoney(Math.abs(f))} ${f > 0 ? 'paid' : 'received'}`, pnl: true });
    }
  }

  const found: Array<Pattern | null> = [
    holdRatio(closed),
    reopenAfterLoss(a.history, a.now, a.days),
    planResults(closed),
    leverageResults(closed),
    planShare(a.history, a.now, a.days),
  ];
  const patterns = found
    .filter((p): p is Pattern => p !== null)
    .slice(0, FINGERPRINT_MAX_PATTERNS)
    .map((p) => ({ id: p.id, text: p.text, sample: sampleLabel(p.of, a.days) }));
  return { ...base, stats, patterns };
}
