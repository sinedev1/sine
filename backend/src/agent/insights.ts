/**
 * Deterministic figures behind the agent's presence across the app: the overview on the home
 * screen, "since you last looked" on a position, plan condition status, the order preview and
 * patterns from the trader's own history. Pure functions only (no database, no network, no model):
 * code computes every number and writes every sentence from templates.
 *
 * Second rule: know when to say nothing. Thresholds below decide what is material; below them the
 * answer is "Nothing significant has changed." and nothing else.
 *
 * Copy rules: plain Long/Short, "×" for leverage, typographic minus (−), sentence case, neutral
 * wording (facts with numbers, never a judgement or a suggestion).
 */
import type { MarketPoint } from '../perps/feed.js';
import type { Side } from '../perps/types.js';
import { factMoney, factPct, factPrice } from './chat-facts.js';
import type { TradingRules, TriggerSettings } from './settings.js';
import type { Thesis } from './thesis.js';
import { invalidationHit, type PositionView } from './triggers.js';

const MINUS = '−';
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const r = (x: number, dp = 2) => Number(x.toFixed(dp));
const sideWord = (s: Side) => (s === 'short' ? 'short' : 'long');
const dirOf = (s: Side) => (s === 'short' ? -1 : 1);

/** "10×", "2.5×". */
export const fmtLev = (x: number) => `${Number.isInteger(x) ? x : Number(x.toFixed(1))}×`;
/** A plain percent without sign: "12.2%". */
const pct = (x: number, dp = 1) => factPct(Math.abs(x), dp);
/** Whole-dollar amounts for exposure lines: "$3,200". */
export const fmtUsd0 = (x: number) => `${x < 0 ? MINUS : ''}$${Math.round(Math.abs(x)).toLocaleString('en-US')}`;
/** "0.0012% an hour" with a typographic minus. */
export const fmtFundingHourly = (x: number) => `${x < 0 ? MINUS : ''}${Math.abs(x).toFixed(4)}% an hour`;

/** "45 minutes", "3 hours", "2 days". */
export function fmtAgo(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`;
  const h = Math.round(ms / 3600_000);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'}`;
  const d = Math.round(ms / 86400_000);
  return `${d} days`;
}

// ---------------------------------------------------------------- position snapshot and changes

/** The figures of one position at one moment; stored as the "last seen" baseline. */
export interface PositionSnapshot {
  at: string;
  mark: number | null;
  size: number;
  collateral_usd: number | null;
  pnl_usd: number | null;
  liq_distance_pct: number | null;
  funding_rate_pct_per_hour: number | null;
  /** Labels of the plan rows that were met at this moment (so a newly met line can be told apart). */
  plan_met?: string[];
}

export function snapshotOf(
  p: { markPrice: number | null; size: number; collateralUsd: number | null; unrealizedPnlUsd: number | null; liqDistancePct?: number | null },
  fundingRatePctPerHour: number | null,
  at: Date,
  plan: PlanRow[] = [],
): PositionSnapshot {
  return {
    plan_met: plan.filter((x) => x.status === 'met').map((x) => x.label),
    at: at.toISOString(),
    mark: fin(p.markPrice) ? p.markPrice : null,
    size: p.size,
    collateral_usd: fin(p.collateralUsd) ? p.collateralUsd : null,
    pnl_usd: fin(p.unrealizedPnlUsd) ? p.unrealizedPnlUsd : null,
    liq_distance_pct: fin(p.liqDistancePct) ? p.liqDistancePct : null,
    funding_rate_pct_per_hour: fin(fundingRatePctPerHour) ? fundingRatePctPerHour : null,
  };
}

/** What counts as a material change since the trader last looked. */
export const CHANGE_THRESHOLDS = {
  /** A price move of at least this many percent... */
  markPct: 0.5,
  /** ...or one worth at least this many percent of margin at the position's leverage. */
  markPctOfMargin: 5,
  /** P&L change of at least this many percent of margin. */
  pnlPctOfMargin: 5,
  /** Liquidation distance change of at least this many percentage points (or crossing an alert level). */
  liqPoints: 1,
  /** Funding: a change of sign, or at least this much per hour and half the earlier rate. */
  fundingAbsPerHour: 0.005,
  fundingRelative: 0.5,
  /** Size changed by more than this fraction: the P&L comparison is not like for like. */
  sizeChange: 0.01,
} as const;

export type ChangeKey = 'mark' | 'pnl' | 'liq_distance' | 'funding';
export interface ChangeRow {
  key: ChangeKey;
  label: string;
  before: string;
  after: string;
  direction: 'better' | 'worse' | 'flat';
  pnl?: boolean;
}

export interface ChangesInput {
  market: string;
  side: Side;
  leverage: number;
  before: PositionSnapshot;
  after: PositionSnapshot;
  /** The trader's alert levels for liquidation distance. */
  liqLevels: { warn_pct: number; critical_pct: number };
  /** Leave the P&L row out (the trader hides profit and loss). */
  hidePnl: boolean;
}

export interface ChangesResult {
  changed: boolean;
  rows: ChangeRow[];
  summary: string;
}

export const NOTHING_CHANGED = 'Nothing significant has changed.';

const dirFrom = (delta: number, eps = 1e-9): 'better' | 'worse' | 'flat' => (delta > eps ? 'better' : delta < -eps ? 'worse' : 'flat');

/** Price move as a percent, signed (+ up). */
const movePct = (a: number, b: number) => ((b - a) / a) * 100;

export function markMaterial(move: number, leverage: number): boolean {
  return Math.abs(move) >= CHANGE_THRESHOLDS.markPct || Math.abs(move) * Math.max(1, leverage) >= CHANGE_THRESHOLDS.markPctOfMargin;
}

export function liqMaterial(before: number, after: number, levels: { warn_pct: number; critical_pct: number }): boolean {
  if (Math.abs(after - before) >= CHANGE_THRESHOLDS.liqPoints) return true;
  return [levels.warn_pct, levels.critical_pct].some((l) => (before > l) !== (after > l));
}

export function fundingMaterial(before: number, after: number): boolean {
  if (before !== 0 && after !== 0 && Math.sign(before) !== Math.sign(after)) return true;
  const d = Math.abs(after - before);
  return d >= CHANGE_THRESHOLDS.fundingAbsPerHour && d >= Math.abs(before) * CHANGE_THRESHOLDS.fundingRelative;
}

/** Compare two snapshots of one position. Rows are already formatted; no row is material, no rows. */
export function diffSnapshots(a: ChangesInput, now: Date): ChangesResult {
  const { before: b, after: n, side } = a;
  const rows: ChangeRow[] = [];
  let priceMove: number | null = null;
  let anyMaterial = false;

  if (fin(b.mark) && fin(n.mark) && b.mark > 0) {
    priceMove = movePct(b.mark, n.mark);
    if (markMaterial(priceMove, a.leverage)) anyMaterial = true;
  }

  const sameSize = b.size > 0 && Math.abs(n.size - b.size) / b.size <= CHANGE_THRESHOLDS.sizeChange;
  let pnlRow: ChangeRow | null = null;
  if (!a.hidePnl && sameSize && fin(b.pnl_usd) && fin(n.pnl_usd)) {
    const margin = n.collateral_usd ?? b.collateral_usd;
    const d = n.pnl_usd - b.pnl_usd;
    if (fin(margin) && margin > 0 && (Math.abs(d) / margin) * 100 >= CHANGE_THRESHOLDS.pnlPctOfMargin) {
      anyMaterial = true;
      pnlRow = { key: 'pnl', label: 'Unrealized P&L', before: factMoney(b.pnl_usd, true), after: factMoney(n.pnl_usd, true), direction: dirFrom(d, 0.005), pnl: true };
    }
  }

  let liqRow: ChangeRow | null = null;
  if (fin(b.liq_distance_pct) && fin(n.liq_distance_pct) && liqMaterial(b.liq_distance_pct, n.liq_distance_pct, a.liqLevels)) {
    anyMaterial = true;
    liqRow = { key: 'liq_distance', label: 'From liquidation', before: pct(b.liq_distance_pct), after: pct(n.liq_distance_pct), direction: dirFrom(n.liq_distance_pct - b.liq_distance_pct, 0.05) };
  }

  let fundingRow: ChangeRow | null = null;
  if (fin(b.funding_rate_pct_per_hour) && fin(n.funding_rate_pct_per_hour) && fundingMaterial(b.funding_rate_pct_per_hour, n.funding_rate_pct_per_hour)) {
    anyMaterial = true;
    // A long pays when the rate is positive: a lower rate is better for a long, a higher one for a short.
    const d = (n.funding_rate_pct_per_hour - b.funding_rate_pct_per_hour) * -dirOf(side);
    fundingRow = { key: 'funding', label: 'Funding', before: fmtFundingHourly(b.funding_rate_pct_per_hour), after: fmtFundingHourly(n.funding_rate_pct_per_hour), direction: dirFrom(d) };
  }

  if (!anyMaterial) return { changed: false, rows: [], summary: NOTHING_CHANGED };

  // The price row anchors every change: it is always shown when anything changed.
  if (priceMove !== null && fin(b.mark) && fin(n.mark)) {
    rows.push({ key: 'mark', label: 'Price', before: factPrice(b.mark), after: factPrice(n.mark), direction: Math.abs(priceMove) < 0.05 ? 'flat' : dirFrom(priceMove * dirOf(side)) });
  }
  for (const row of [pnlRow, liqRow, fundingRow]) if (row) rows.push(row);

  const ago = fmtAgo(now.getTime() - new Date(b.at).getTime());
  const sentences: string[] = [];
  if (priceMove !== null && markMaterial(priceMove, a.leverage)) sentences.push(`Since you last looked ${ago} ago, ${a.market} is ${priceMove >= 0 ? 'up' : 'down'} ${pct(priceMove)}.`);
  else sentences.push(`Since you last looked ${ago} ago, ${a.market} is about where it was.`);
  if (liqRow) sentences.push(`Liquidation is now ${liqRow.after} away, from ${liqRow.before}.`);
  else if (fundingRow) {
    const pays = (x: number) => x !== 0 && (x > 0) === (side === 'long');
    const nowPays = pays(n.funding_rate_pct_per_hour!);
    const wasPays = pays(b.funding_rate_pct_per_hour!);
    sentences.push(
      nowPays && !wasPays
        ? `Funding now runs against your ${sideWord(side)}.`
        : !nowPays && wasPays
          ? `Funding no longer runs against your ${sideWord(side)}.`
          : `Funding moved from ${fundingRow.before} to ${fundingRow.after}.`,
    );
  }
  return { changed: true, rows, summary: sentences.join(' ') };
}

// ---------------------------------------------------------------- plan condition status

export type PlanStatus = 'met' | 'not_met' | 'mixed' | 'pending' | 'manual';
export interface PlanRow {
  label: string;
  status: PlanStatus;
  detail: string;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A plan condition in plain words: "Price at or below $180". */
export function conditionLabel(type: string, params: Record<string, any>): string {
  switch (type) {
    case 'price_level':
      return `Price at or ${params.direction === 'above' ? 'above' : 'below'} ${factPrice(Number(params.price))}`;
    case 'time_elapsed':
      return `${fmtHours(Number(params.hours))} since opening`;
    case 'funding_above':
      return `Funding above ${Number(params.rate_pct)}% per ${Number(params.per_hours ?? 8)}h`;
    case 'oi_drop':
      return `Open interest down ${Number(params.pct)}% in ${params.window ?? '24h'}`;
    case 'custom_text':
      return cap(String(params.text ?? '').trim()) || 'In your own words';
    default:
      return type;
  }
}

function fmtHours(h: number): string {
  if (h >= 72 && h % 24 === 0) return `${h / 24} days`;
  return `${Number(h.toFixed(1))} hour${h === 1 ? '' : 's'}`;
}

function remaining(ms: number): string {
  const h = ms / 3600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} minutes remaining`;
  if (h < 48) return `${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'} remaining`;
  return `${Math.round(h / 24)} days remaining`;
}

const fmtDay = (isoTime: string) => new Date(isoTime).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/**
 * One row per recorded condition of the plan, then the target and the horizon when they were set.
 * met: true now. mixed: reached earlier, not true now. pending: not decidable yet (time still
 * running, no reading). manual: in the trader's words, never checked automatically.
 */
export function planStatuses(thesis: Thesis | null, p: PositionView, m: MarketPoint, now: Date): PlanRow[] {
  if (!thesis) return [];
  const out: PlanRow[] = [];
  const price = fin(p.markPrice) ? p.markPrice : m.price;
  const pos = { ...p, markPrice: price };
  const mk = { ...m, price };
  for (const inv of thesis.invalidations) {
    const label = conditionLabel(inv.type, inv.params as Record<string, any>);
    const params = inv.params as Record<string, any>;
    if (inv.type === 'custom_text') {
      out.push({ label, status: 'manual', detail: 'Not checked automatically' });
      continue;
    }
    const res = invalidationHit(inv, pos, mk, now);
    const wasHit = inv.status === 'hit';
    if (res.hit) {
      out.push({ label, status: 'met', detail: 'Condition met' });
      continue;
    }
    switch (inv.type) {
      case 'price_level': {
        const level = Number(params.price);
        const dist = price > 0 ? (Math.abs(price - level) / price) * 100 : null;
        out.push(wasHit ? { label, status: 'mixed', detail: 'Reached earlier, not now' } : { label, status: 'not_met', detail: dist === null ? 'No price reading' : `Price is ${pct(dist)} away` });
        break;
      }
      case 'time_elapsed': {
        if (!p.openedAt) {
          out.push({ label, status: 'pending', detail: 'Open time not known' });
          break;
        }
        const end = new Date(p.openedAt).getTime() + Number(params.hours) * 3600_000;
        out.push({ label, status: 'pending', detail: remaining(end - now.getTime()) });
        break;
      }
      case 'funding_above': {
        if (!fin(m.fundingRatePctPerHour)) {
          out.push({ label, status: 'pending', detail: 'No funding reading yet' });
          break;
        }
        const per = Number(params.per_hours ?? 8);
        const detail = `Funding is ${factPct(m.fundingRatePctPerHour * per, 4)} per ${per}h`;
        out.push(wasHit ? { label, status: 'mixed', detail: `Reached earlier. ${detail}` } : { label, status: 'not_met', detail });
        break;
      }
      case 'oi_drop': {
        const ch = params.window === '1h' ? m.oiChange1hPct : m.oiChange24hPct;
        if (!fin(ch)) {
          out.push({ label, status: 'pending', detail: 'No open interest reading yet' });
          break;
        }
        const detail = `Open interest ${factPct(ch, 1, true)} over ${params.window ?? '24h'}`;
        out.push(wasHit ? { label, status: 'mixed', detail: `Reached earlier. ${detail}` } : { label, status: 'not_met', detail });
        break;
      }
      default:
        out.push({ label, status: 'pending', detail: 'Not checked yet' });
    }
  }
  if (fin(thesis.target)) {
    const t = thesis.target;
    const reached = p.side === 'long' ? price >= t : price <= t;
    out.push({ label: `Target ${factPrice(t)}`, status: reached ? 'met' : 'not_met', detail: reached ? 'Target reached' : `Price is ${pct((Math.abs(price - t) / price) * 100)} from your target` });
  }
  if (thesis.horizon_ends_at) {
    const end = new Date(thesis.horizon_ends_at).getTime();
    const label = `Horizon ${fmtDay(thesis.horizon_ends_at)}`;
    out.push(end <= now.getTime() ? { label, status: 'met', detail: 'Horizon reached' } : { label, status: 'pending', detail: remaining(end - now.getTime()) });
  }
  return out;
}

// ---------------------------------------------------------------- order preview

export const PREVIEW_MOVES = [-5, -2, -1, 1, 2, 5] as const;

export interface ExposurePosition {
  market: string;
  side: Side;
  notional_usd: number;
}

export interface PreviewInput {
  market: string;
  side: Side;
  margin_usd: number;
  leverage: number;
  /** From the adapter's own quote. */
  notional_usd: number;
  est_fill_price: number;
  liq_price: number | null;
  fee_usd: number | null;
  /** The trader's open positions (same account), before this order. */
  open: ExposurePosition[];
  /** Free collateral now; null when the venue does not give a figure that this maths can use. */
  free_collateral_usd: number | null;
  rules: TradingRules;
  /** Realized result of the last 24 hours (negative = loss); null when not known (live venue). */
  realized_24h_usd: number | null;
  /** The agent's master switch: off means no reminders. */
  agent_enabled: boolean;
}

export interface PreviewResult {
  notional_usd: number;
  liq_move_pct: number | null;
  scenarios: Array<{ move_pct: number; pnl_usd: number; roe_pct: number; beyond_liquidation: boolean }>;
  sentence: string;
  account: { exposure_before_usd: number; exposure_after_usd: number; free_collateral_after_usd: number | null; line: string | null };
  reminders: Array<{ id: RuleId; text: string }>;
}

export type RuleId = 'max_leverage' | 'max_margin' | 'max_daily_loss';

/** Adverse move, percent, from the fill to liquidation. null when the position cannot be liquidated (a long at 1×). */
export function liqMovePct(side: Side, fill: number, liq: number | null): number | null {
  if (!fin(liq) || liq <= 0 || !(fill > 0)) return null;
  const d = ((fill - liq) / fill) * 100 * dirOf(side);
  return d > 0 ? r(d, 2) : 0;
}

/** Plain number for copy: 10, 2.5. */
const plain = (x: number) => (Number.isInteger(x) ? String(x) : String(Number(x.toFixed(1))));

/** Exposure on one side, and its concentration after adding this order. */
export function exposureLine(side: Side, market: string, notional: number, open: ExposurePosition[]): { before: number; after: number; line: string | null } {
  const same = open.filter((p) => p.side === side);
  const before = same.reduce((s, p) => s + p.notional_usd, 0);
  const after = before + notional;
  if (!open.length) return { before: r(before), after: r(after), line: null };
  const word = sideWord(side);
  if (!same.length) {
    const other = open.reduce((s, p) => s + p.notional_usd, 0);
    return { before: 0, after: r(after), line: `This would be your only ${word}. Your ${side === 'long' ? 'short' : 'long'} exposure is ${fmtUsd0(other)}.` };
  }
  const byCoin = new Map<string, number>();
  for (const p of same) byCoin.set(p.market, (byCoin.get(p.market) ?? 0) + p.notional_usd);
  byCoin.set(market, (byCoin.get(market) ?? 0) + notional);
  const ranked = [...byCoin.entries()].sort((a, b) => b[1] - a[1]);
  let clause = '';
  if (ranked.length === 2) {
    const share = (ranked[0]![1] / after) * 100;
    if (share >= 60) clause = `; ${Math.round(share)}% would be in ${ranked[0]![0]}`;
  } else if (ranked.length >= 3) {
    const share = ((ranked[0]![1] + ranked[1]![1]) / after) * 100;
    if (share >= 75) clause = `; ${Math.round(share)}% would be in two coins, ${ranked[0]![0]} and ${ranked[1]![0]}`;
  }
  return { before: r(before), after: r(after), line: `Your ${word} exposure would go from ${fmtUsd0(before)} to ${fmtUsd0(after)}${clause}.` };
}

/** Only the trader's own rules this order would cross. Neutral, never blocking. */
export function ruleReminders(a: { margin_usd: number; leverage: number; rules: TradingRules; realized_24h_usd: number | null }): Array<{ id: RuleId; text: string }> {
  const out: Array<{ id: RuleId; text: string }> = [];
  const { rules } = a;
  if (fin(rules.max_leverage) && a.leverage > rules.max_leverage) {
    out.push({ id: 'max_leverage', text: `You set a maximum of ${fmtLev(rules.max_leverage)} for yourself. This order is ${fmtLev(a.leverage)}.` });
  }
  if (fin(rules.max_margin_usd) && a.margin_usd > rules.max_margin_usd) {
    out.push({ id: 'max_margin', text: `You set a maximum margin of ${factMoney(rules.max_margin_usd)} per trade. This order uses ${factMoney(a.margin_usd)}.` });
  }
  if (fin(rules.max_daily_loss_usd) && fin(a.realized_24h_usd)) {
    const lost = Math.max(0, -a.realized_24h_usd);
    const left = rules.max_daily_loss_usd - lost;
    if (left <= 0) {
      out.push({ id: 'max_daily_loss', text: `You set a daily loss limit of ${factMoney(rules.max_daily_loss_usd)}. Trades closed in the last 24 hours lost ${factMoney(lost)}.` });
    } else if (a.margin_usd > left) {
      out.push({
        id: 'max_daily_loss',
        text: `You set a daily loss limit of ${factMoney(rules.max_daily_loss_usd)}, with ${factMoney(left)} of it left today. This order puts ${factMoney(a.margin_usd)} of margin at risk.`,
      });
    }
  }
  return out;
}

export function previewOrder(a: PreviewInput): PreviewResult {
  const liq = liqMovePct(a.side, a.est_fill_price, a.liq_price);
  const scenarios = PREVIEW_MOVES.map((m) => {
    const beyond = liq !== null && m < 0 && -m >= liq;
    // A move against the position past liquidation loses the margin, not more.
    const pnl = beyond ? -a.margin_usd : (a.notional_usd * m) / 100;
    return { move_pct: m, pnl_usd: r(pnl), roe_pct: r((pnl / a.margin_usd) * 100, 2), beyond_liquidation: beyond };
  });
  const exp = exposureLine(a.side, a.market, a.notional_usd, a.open);
  const free = fin(a.free_collateral_usd) ? r(a.free_collateral_usd - a.margin_usd - (a.fee_usd ?? 0)) : null;
  return {
    notional_usd: r(a.notional_usd),
    liq_move_pct: liq,
    scenarios,
    sentence: `At ${fmtLev(a.leverage)} a 1% move against you is about ${plain(a.leverage)}% of your margin, before fees and funding.`,
    account: { exposure_before_usd: exp.before, exposure_after_usd: exp.after, free_collateral_after_usd: free, line: exp.line },
    reminders: a.agent_enabled ? ruleReminders(a) : [],
  };
}

// ---------------------------------------------------------------- patterns from history

/** Too few trades say nothing: patterns need at least this many in the period. */
export const PATTERN_MIN_TRADES = 8;
export const PATTERN_DAYS = 30;
/** "Within 15 minutes of closing a loss." */
export const REOPEN_WINDOW_MIN = 15;
/** An open position at this multiple of the trader's median leverage, or more, is mentioned. */
export const LEVERAGE_MULTIPLE = 2;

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

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const numWord = (n: number) => (n >= 1 && n <= 9 ? ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][n - 1]! : String(n));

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
        text: `Your ${p.market} ${sideWord(p.side)} is at ${fmtLev(p.leverage)}. Over your last ${past.length} positions in ${days} days, your median was ${fmtLev(r(med, 1))}.`,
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

/** The first pattern that applies, most specific first. At most one is shown. */
export function firstPattern(trades: HistoryTrade[], open: Array<{ id: string; market: string; side: Side; leverage: number }>, now: Date): Pattern | null {
  return reopenAfterLoss(trades, now) ?? leverageAboveMedian(trades, open, now) ?? planShare(trades, now);
}

// ---------------------------------------------------------------- overview

export type ItemKind = 'position_risk' | 'plan' | 'exposure' | 'funding' | 'pattern';
export type Tone = 'calm' | 'notice' | 'warn';
export type ItemAction = { type: 'open_market'; symbol: string; label: string } | { type: 'ask'; prompt: string; label: string } | null;

export interface OverviewItem {
  id: string;
  kind: ItemKind;
  tone: Tone;
  title: string;
  body: string;
  action: ItemAction;
}

export interface WatchEntry {
  id: string;
  title: string;
  detail: string;
  market: string | null;
  position_id: string | null;
}

export interface Overview {
  quiet: boolean;
  headline: string;
  items: OverviewItem[];
  watching: WatchEntry[];
}

export const QUIET_HEADLINE = NOTHING_CHANGED;
export const BUSY_HEADLINE = "Here's what matters to you.";
export const MAX_ITEMS = 3;

/** One open position with everything the overview needs. */
export interface OverviewPosition {
  /** The id the app knows (uuid or phoenix:0:SOL). */
  id: string;
  market: string;
  side: Side;
  leverage: number;
  notional_usd: number | null;
  collateral_usd: number | null;
  liq_distance_pct: number | null;
  /** Plan rows from planStatuses; [] without a plan. */
  plan: PlanRow[];
  has_plan: boolean;
  /** The snapshot from when the trader last left this position's screen. */
  last_seen: { at: string; liq_distance_pct: number | null; plan_met?: string[] } | null;
  funding_rate_pct_per_hour: number | null;
  funding_percentile: number | null;
}

/** Overview thresholds for items that are not alert levels from settings. */
export const OVERVIEW_THRESHOLDS = {
  /** Liquidation distance shrank by at least this many points since the last look... */
  liqDropPoints: 3,
  /** ...and by at least this fraction of where it was. */
  liqDropFraction: 0.25,
  /** Funding: the position pays at least this percent of its margin a day. */
  fundingPctOfMarginPerDay: 1,
  /** Exposure: share on one side (with 3 or more positions) or in one coin (with 2 or more). */
  sideShare: 100,
  sideMinPositions: 3,
  coinShare: 75,
} as const;

const TONE_RANK: Record<Tone, number> = { warn: 0, notice: 1, calm: 2 };
const KIND_RANK: Record<ItemKind, number> = { position_risk: 0, plan: 1, funding: 2, exposure: 3, pattern: 4 };

const posName = (p: { market: string; side: Side }) => `${p.market} ${sideWord(p.side)}`;

export function riskItem(p: OverviewPosition, levels: TriggerSettings['liq_distance']): OverviewItem | null {
  const d = p.liq_distance_pct;
  if (!fin(d)) return null;
  const open = { type: 'open_market' as const, symbol: p.market, label: `Open ${p.market}` };
  if (levels.enabled && d <= levels.warn_pct) {
    const crit = d <= levels.critical_pct;
    const lvl = crit ? levels.critical_pct : levels.warn_pct;
    return {
      id: `position_risk:${p.id}`,
      kind: 'position_risk',
      tone: crit ? 'warn' : 'notice',
      title: 'Position risk',
      body: `Your ${posName(p)} is ${pct(d)} from liquidation, inside your ${plain(lvl)}% alert level.`,
      action: open,
    };
  }
  const before = p.last_seen?.liq_distance_pct;
  if (fin(before) && before - d >= OVERVIEW_THRESHOLDS.liqDropPoints && before - d >= before * OVERVIEW_THRESHOLDS.liqDropFraction) {
    return {
      id: `position_risk:${p.id}`,
      kind: 'position_risk',
      tone: 'notice',
      title: 'Position risk',
      body: `Your ${posName(p)} is ${pct(d)} from liquidation, down from ${pct(before)} when you last looked.`,
      action: open,
    };
  }
  return null;
}

export function planItem(p: OverviewPosition): OverviewItem | null {
  // Only what changed state since the trader last looked at the position: a met line they already saw says nothing new.
  const seen = new Set(p.last_seen?.plan_met ?? []);
  const met = p.plan.filter((x) => x.status === 'met' && !seen.has(x.label));
  if (!met.length) return null;
  const first = met[0]!;
  const what =
    first.detail === 'Horizon reached'
      ? `The horizon you set for your ${posName(p)} has passed.`
      : first.detail === 'Target reached'
        ? `Your ${posName(p)} reached the target you set (${first.label.replace(/^Target /, '')}).`
        : `A line you set for your ${posName(p)} was reached: ${first.label.charAt(0).toLowerCase()}${first.label.slice(1)}.`;
  const more = met.length > 1 ? ` ${cap(numWord(met.length - 1))} more ${met.length - 1 === 1 ? 'part' : 'parts'} of the plan ${met.length - 1 === 1 ? 'is' : 'are'} met too.` : '';
  return { id: `plan:${p.id}`, kind: 'plan', tone: 'notice', title: 'Your plan', body: `${what}${more}`, action: { type: 'open_market', symbol: p.market, label: `Open ${p.market}` } };
}

/** Funding the position pays: per day in dollars and as a share of margin. null when it receives or there is no rate. */
export function fundingCost(p: { side: Side; notional_usd: number | null; collateral_usd: number | null; funding_rate_pct_per_hour: number | null }) {
  if (!fin(p.funding_rate_pct_per_hour) || !fin(p.notional_usd) || p.funding_rate_pct_per_hour === 0) return null;
  const pays = (p.funding_rate_pct_per_hour > 0) === (p.side === 'long');
  if (!pays) return null;
  const perDay = (Math.abs(p.notional_usd) * Math.abs(p.funding_rate_pct_per_hour) * 24) / 100;
  return { per_day_usd: perDay, pct_of_margin_per_day: fin(p.collateral_usd) && p.collateral_usd > 0 ? (perDay / p.collateral_usd) * 100 : null };
}

export function fundingItem(p: OverviewPosition, t: TriggerSettings['funding_extreme'], hideMoney: boolean): OverviewItem | null {
  const c = fundingCost(p);
  if (!c) return null;
  const extreme = t.enabled && fin(p.funding_percentile) && p.funding_percentile >= t.percentile;
  const heavy = fin(c.pct_of_margin_per_day) && c.pct_of_margin_per_day >= OVERVIEW_THRESHOLDS.fundingPctOfMarginPerDay;
  if (!extreme && !heavy) return null;
  const rate = fmtFundingHourly(p.funding_rate_pct_per_hour!);
  const top = extreme ? `, in the top ${plain(100 - t.percentile)}% of the last 30 days` : '';
  const body = hideMoney
    ? `Your ${posName(p)} pays funding at ${rate}${top}.`
    : `Your ${posName(p)} pays funding at ${rate}${top}. That is about ${factMoney(c.per_day_usd)} a day${fin(c.pct_of_margin_per_day) ? `, ${pct(c.pct_of_margin_per_day)} of its margin` : ''}.`;
  return { id: `funding:${p.id}`, kind: 'funding', tone: 'notice', title: 'Funding', body, action: { type: 'ask', prompt: 'How much am I paying in funding?', label: 'Ask about funding' } };
}

export function exposureItem(positions: OverviewPosition[], hideMoney: boolean): OverviewItem | null {
  const ps = positions.filter((p) => fin(p.notional_usd) && p.notional_usd! > 0);
  if (ps.length < 2) return null;
  const total = ps.reduce((s, p) => s + p.notional_usd!, 0);
  const longs = ps.filter((p) => p.side === 'long');
  const longShare = (longs.reduce((s, p) => s + p.notional_usd!, 0) / total) * 100;
  const byCoin = new Map<string, number>();
  for (const p of ps) byCoin.set(p.market, (byCoin.get(p.market) ?? 0) + p.notional_usd!);
  const [topCoin, topUsd] = [...byCoin.entries()].sort((a, b) => b[1] - a[1])[0]!;
  const coinShare = (topUsd / total) * 100;
  const oneSide = ps.length >= OVERVIEW_THRESHOLDS.sideMinPositions && (longShare >= OVERVIEW_THRESHOLDS.sideShare || 100 - longShare >= OVERVIEW_THRESHOLDS.sideShare);
  const oneCoin = byCoin.size >= 2 && coinShare >= OVERVIEW_THRESHOLDS.coinShare;
  if (!oneSide && !oneCoin) return null;
  const parts: string[] = [];
  if (oneSide) parts.push(`All ${numWord(ps.length)} of your open positions are ${longShare >= 50 ? 'long' : 'short'}${hideMoney ? '' : `, ${fmtUsd0(total)} in all`}.`);
  if (oneCoin) parts.push(`${Math.round(coinShare)}% of your open exposure is in ${topCoin}.`);
  return { id: 'exposure', kind: 'exposure', tone: 'calm', title: 'Exposure', body: parts.join(' '), action: { type: 'ask', prompt: 'How is my exposure split?', label: 'Ask about exposure' } };
}

export function patternItem(p: Pattern | null): OverviewItem | null {
  if (!p) return null;
  return { id: `pattern:${p.id}`, kind: 'pattern', tone: 'calm', title: 'From your history', body: p.text, action: null };
}

export function rankItems(items: Array<OverviewItem | null>): OverviewItem[] {
  return items
    .filter((x): x is OverviewItem => x !== null)
    .sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone] || KIND_RANK[a.kind] - KIND_RANK[b.kind])
    .slice(0, MAX_ITEMS);
}

/** What the agent monitors for this trader: their plans' conditions, the alerts switched on, their own rules. */
export function watchingList(a: {
  agentEnabled: boolean;
  checkinsEnabled: boolean;
  triggers: TriggerSettings;
  rules: TradingRules;
  positions: Array<{ id: string; market: string; side: Side; has_plan: boolean; plan: PlanRow[] }>;
}): WatchEntry[] {
  if (!a.agentEnabled) return [];
  const out: WatchEntry[] = [];
  for (const p of a.positions) {
    p.plan.forEach((row, i) => {
      out.push({
        id: `plan:${p.id}:${i}`,
        title: row.label,
        detail: `${cap(posName(p))}, ${row.status === 'manual' ? 'not checked automatically' : row.label.startsWith('Horizon') ? 'you hear when it passes' : 'checked every minute'}`,
        market: p.market,
        position_id: p.id,
      });
    });
  }
  const t = a.triggers;
  const any = a.positions.length > 0;
  if (t.liq_distance.enabled) {
    out.push({ id: 'trigger:liq_distance', title: 'Liquidation distance', detail: `You hear when a position is within ${plain(t.liq_distance.warn_pct)}% and ${plain(t.liq_distance.critical_pct)}% of liquidation`, market: null, position_id: null });
  }
  if (t.funding_extreme.enabled) {
    out.push({ id: 'trigger:funding_extreme', title: 'Funding', detail: `When funding on a position is in the top ${plain(100 - t.funding_extreme.percentile)}% of its last 30 days`, market: null, position_id: null });
  }
  if (t.abnormal_move.enabled) {
    out.push({ id: 'trigger:abnormal_move', title: 'Large moves', detail: `A day's move of ${plain(t.abnormal_move.sigma)} typical moves or more${any ? ' in markets you hold' : ''}`, market: null, position_id: null });
  }
  if (t.oi_shift.enabled) {
    out.push({ id: 'trigger:oi_shift', title: 'Open interest', detail: `A change of ${plain(t.oi_shift.change_1h_pct)}% or more in an hour${any ? ' in markets you hold' : ''}`, market: null, position_id: null });
  }
  if (t.overtrading.enabled) {
    out.push({ id: 'trigger:overtrading', title: 'Trading pace', detail: `${t.overtrading.min_trades} or more trades in ${plain(t.overtrading.window_hours)} hours, well above your usual pace`, market: null, position_id: null });
  }
  if (a.checkinsEnabled && t.close_in_drawdown.enabled) {
    out.push({ id: 'trigger:close_in_drawdown', title: 'Closing at a loss', detail: 'A short look at your plan before you close at a loss', market: null, position_id: null });
  }
  if (fin(a.rules.max_leverage)) out.push({ id: 'rule:max_leverage', title: 'Your maximum leverage', detail: fmtLev(a.rules.max_leverage), market: null, position_id: null });
  if (fin(a.rules.max_margin_usd)) out.push({ id: 'rule:max_margin', title: 'Your maximum margin per trade', detail: factMoney(a.rules.max_margin_usd), market: null, position_id: null });
  if (fin(a.rules.max_daily_loss_usd)) out.push({ id: 'rule:max_daily_loss', title: 'Your daily loss limit', detail: factMoney(a.rules.max_daily_loss_usd), market: null, position_id: null });
  return out;
}

export function buildOverview(a: {
  agentEnabled: boolean;
  checkinsEnabled: boolean;
  triggers: TriggerSettings;
  rules: TradingRules;
  positions: OverviewPosition[];
  pattern: Pattern | null;
  /** hide_pnl = all: no dollar figures in item text. */
  hideMoney: boolean;
}): Overview {
  const watching = watchingList(a);
  if (!a.agentEnabled) return { quiet: true, headline: QUIET_HEADLINE, items: [], watching };
  const items = rankItems([
    ...a.positions.map((p) => riskItem(p, a.triggers.liq_distance)),
    ...a.positions.map(planItem),
    ...a.positions.map((p) => fundingItem(p, a.triggers.funding_extreme, a.hideMoney)),
    exposureItem(a.positions, a.hideMoney),
    patternItem(a.pattern),
  ]);
  return { quiet: items.length === 0, headline: items.length ? BUSY_HEADLINE : QUIET_HEADLINE, items, watching };
}

// ---------------------------------------------------------------- chart range (chat context)

export interface RangeCandle {
  t: string;
  t_unix: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

/** Candles before the range used as a yardstick for "how big was this". */
export const CHART_BASELINE_CANDLES = 20;
export const CHART_MAX_POINTS = 30;

/**
 * The trader's chart selection as figures: the candles in [from, to], what they add up to, and how
 * the range compares with the candles just before it. Pure; null when nothing in the range was traded.
 */
export function chartRange(candles: RangeCandle[], intervalS: number, from: Date, to: Date) {
  const f = Math.floor(from.getTime() / 1000);
  const t = Math.floor(to.getTime() / 1000);
  // A candle is in the range when any part of its interval overlaps [from, to].
  const inside = candles.filter((c) => c.t_unix + intervalS > f && c.t_unix <= t);
  const firstIdx = inside.length ? candles.indexOf(inside[0]!) : -1;
  const before = firstIdx > 0 ? candles.slice(Math.max(0, firstIdx - CHART_BASELINE_CANDLES), firstIdx) : [];
  if (!inside.length) {
    return { covered: false as const, note: 'No candles in the selected range: the chart pool had no trades then, or the range is older than the history kept.' };
  }
  const open = inside[0]!.o;
  const close = inside[inside.length - 1]!.c;
  const high = Math.max(...inside.map((c) => c.h));
  const low = Math.min(...inside.map((c) => c.l));
  const rangePct = open > 0 ? ((high - low) / open) * 100 : null;
  const vols = inside.map((c) => c.v).filter(fin);
  const volume = vols.length ? vols.reduce((s, v) => s + v, 0) : null;
  const ranges = before.filter((c) => c.o > 0).map((c) => ((c.h - c.l) / c.o) * 100);
  const avgRange = ranges.length ? ranges.reduce((s, x) => s + x, 0) / ranges.length : null;
  const bVols = before.map((c) => c.v).filter(fin);
  const avgVol = bVols.length ? bVols.reduce((s, v) => s + v, 0) / bVols.length : null;
  const perCandleRange = rangePct !== null ? rangePct / inside.length : null;
  const perCandleVol = volume !== null ? volume / inside.length : null;
  const step = inside.length > CHART_MAX_POINTS ? (inside.length - 1) / (CHART_MAX_POINTS - 1) : 1;
  const points = inside.length > CHART_MAX_POINTS ? Array.from({ length: CHART_MAX_POINTS }, (_, i) => inside[Math.round(i * step)]!) : inside;
  return {
    covered: true as const,
    candles: inside.length,
    first_candle_at: inside[0]!.t,
    last_candle_at: inside[inside.length - 1]!.t,
    open_usd: open,
    close_usd: close,
    high_usd: high,
    low_usd: low,
    change_pct: open > 0 ? r(((close - open) / open) * 100, 2) : null,
    high_low_range_pct: rangePct === null ? null : r(rangePct, 2),
    volume_usd: volume === null ? null : r(volume, 0),
    baseline: {
      candles: before.length,
      avg_candle_range_pct: avgRange === null ? null : r(avgRange, 3),
      avg_candle_volume_usd: avgVol === null ? null : r(avgVol, 0),
    },
    /** Range per candle against the average candle before it: 2 means twice as wide as usual. */
    range_vs_before: perCandleRange !== null && avgRange ? r(perCandleRange / avgRange, 2) : null,
    volume_vs_before: perCandleVol !== null && avgVol ? r(perCandleVol / avgVol, 2) : null,
    points: points.map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v })),
  };
}

export type ChartRange = ReturnType<typeof chartRange>;

/** A short template answer about a chart selection (the model is off, slow or rejected). */
export function chartRangeTemplate(market: string, interval: string, cr: ChartRange): string {
  if (!cr.covered) return `I have no ${market} candles for that range, so I can't say what happened in it.`;
  const one = cr.candles === 1;
  const move = cr.change_pct === null ? '' : ` (${factPct(cr.change_pct, 1, true)})`;
  const s1 = `${one ? `In that ${interval} candle` : `Over those ${cr.candles} ${interval} candles`} ${market} went from ${factPrice(cr.open_usd)} to ${factPrice(cr.close_usd)}${move}, with a high of ${factPrice(cr.high_usd)} and a low of ${factPrice(cr.low_usd)}.`;
  const s2 =
    cr.range_vs_before !== null && cr.baseline.candles >= 5
      ? ` Its high-to-low range was ${cr.range_vs_before.toFixed(1)} times the average of the ${cr.baseline.candles} candles before it.`
      : '';
  return `${s1}${s2} The candles show what price did, not why; news or orders elsewhere are not in this data.`;
}
