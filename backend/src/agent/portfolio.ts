/**
 * Reframed portfolio and check-less mode.
 *
 * Reframing (framing effect): P&L over each trade's own horizon, a single portfolio-level result,
 * the move since entry against the asset's typical daily volatility, and distance to liquidation
 * in plain words. Long-horizon positions are grouped separately and reported only at portfolio
 * level.
 *
 * hide_pnl (myopic loss aversion): show | positions | all. Hidden monetary fields are null and
 * hidden: true is set, so the client can show a calm state; ?reveal=true shows everything for
 * that one call. Risk is never hidden: liquidation price, distance and margin health always
 * come back, and so do high-severity alerts.
 */
import type { Db } from '../db/index.js';
import type { PositionDto } from '../api/schemas.js';
import type { MarketFeed } from '../perps/feed.js';
import type { Settings } from './settings.js';
import { fmtAbsPct, fmtPct } from './templates.js';
import { loadThesis } from './thesis.js';
import { externalIds } from './venue.js';

export type HideLevel = Settings['hide_pnl'];

const POSITION_PNL_FIELDS = ['unrealized_pnl_usd', 'unrealized_pnl_pct', 'realized_pnl_usd'] as const;
const POSITION_MONEY_FIELDS = ['collateral_usd', 'notional_usd', 'funding_paid_usd', 'fees_paid_usd', 'maintenance_margin_usd', 'fees_usd', 'funding_usd'] as const;

/** The hide level that applies to one position. Long-horizon positions default to hidden P&L. */
export function effectiveLevel(level: HideLevel, opts: { longTerm?: boolean; reveal?: boolean }): HideLevel {
  if (opts.reveal) return 'show';
  if (opts.longTerm && level === 'show') return 'positions';
  return level;
}

export function maskPosition<T extends PositionDto>(p: T, level: HideLevel): T {
  if (level === 'show') return { ...p, hidden: false };
  const out: Record<string, unknown> = { ...p, hidden: true };
  for (const f of POSITION_PNL_FIELDS) out[f] = null;
  if (level === 'all') for (const f of POSITION_MONEY_FIELDS) out[f] = null;
  return out as T;
}

export function maskAccount<T extends Record<string, unknown>>(a: T, level: HideLevel): T {
  if (level !== 'all') return a;
  const out: Record<string, unknown> = { ...a };
  for (const k of Object.keys(out)) if (k.endsWith('_usd') || k === 'total_pnl_pct') out[k] = null;
  return out as T;
}

export interface ReframedPosition {
  position_id: string;
  market: string;
  side: 'long' | 'short';
  group: 'active' | 'long_term';
  hidden: boolean;
  horizon: { class: 'short' | 'medium' | 'long' | null; ends_at: string | null; elapsed_days: number | null; total_days: number | null; elapsed_pct: number | null; reached: boolean } | null;
  pnl_over_horizon: { usd: number | null; pct_of_collateral: number | null; sentence: string | null };
  move: { since_entry_pct: number | null; daily_stdev_pct: number | null; in_daily_stdevs: number | null; within_typical_range: boolean | null; sentence: string | null };
  liquidation: { price: number | null; distance_pct: number | null; distance_in_daily_stdevs: number | null; level: 'ok' | 'warn' | 'critical' | 'unknown'; sentence: string };
}

export interface Reframed {
  portfolio: { equity_usd: number | null; total_pnl_usd: number | null; total_pnl_pct: number | null; open_pnl_usd: number | null; open_pnl_pct_of_margin: number | null; hidden: boolean; sentence: string };
  positions: ReframedPosition[];
  long_term: { count: number; open_pnl_usd: number | null; open_pnl_pct_of_margin: number | null; hidden: boolean; note: string };
  plan_score: PlanScore;
  risk: { never_hidden: true; positions_near_liquidation: Array<{ position_id: string; market: string; distance_pct: number | null; level: 'warn' | 'critical' }>; high_severity_alerts: Array<{ message_id: string; kind: string; position_id: string | null; created_at: string; body: string }> };
}

const r = (x: number | null | undefined, dp = 2) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toFixed(dp)));

export interface ReframeInput {
  db: Db;
  feed: MarketFeed;
  userId: string;
  settings: Settings;
  reveal: boolean;
  now: Date;
  /** Unmasked position DTOs. */
  positions: PositionDto[];
  account: { equity_usd: number | null; total_pnl_usd: number | null; total_pnl_pct: number | null; unrealized_pnl_usd: number | null; margin_used_usd: number | null };
  /** positions uuid holding the plan for each position id (paper ids map to themselves, venue ids to their row). */
  rowIds: Map<string, string>;
}

export interface PlanScore {
  window_days: number;
  closes_with_plan: number;
  followed: number;
  sentence: string | null;
}

export const PLAN_SCORE_DAYS = 30;

export function planScoreSentence(closesWithPlan: number, followed: number): string | null {
  if (!closesWithPlan) return null;
  return `You followed your plan on ${followed} of ${closesWithPlan} ${closesWithPlan === 1 ? 'close' : 'closes'}.`;
}

/**
 * Kept to plan: closes (full or partial) in the window that had a plan, and how many of them
 * followed it (a line hit, the horizon reached or the target reached when closing). From the
 * decision log written at close time.
 */
export async function planScore(db: Db, userId: string, now: Date, days = PLAN_SCORE_DAYS): Promise<PlanScore> {
  const since = new Date(now.getTime() - days * 86400_000).toISOString();
  const { rows } = await db.query<{ with_plan: unknown; followed: unknown }>(
    `select count(*) filter (where followed_plan is not null) as with_plan, count(*) filter (where followed_plan) as followed
     from decisions where user_id = $1 and action in ('close', 'reduce') and created_at >= $2 and created_at <= $3`,
    [userId, since, now.toISOString()],
  );
  const withPlan = Number(rows[0]?.with_plan ?? 0);
  const followed = Number(rows[0]?.followed ?? 0);
  return { window_days: days, closes_with_plan: withPlan, followed, sentence: planScoreSentence(withPlan, followed) };
}

export async function reframe(inp: ReframeInput): Promise<Reframed> {
  const { settings, reveal, now } = inp;
  const warn = settings.triggers.liq_distance.warn_pct;
  const crit = settings.triggers.liq_distance.critical_pct;
  const out: ReframedPosition[] = [];
  for (const p of inp.positions) {
    if (p.status !== 'open') continue;
    const point = await inp.feed.point(p.market).catch(() => null);
    const sd = point?.dailyStdevPct ?? null;
    const rowId = inp.rowIds.get(p.id);
    const thesis = rowId ? await loadThesis(inp.db, rowId).catch(() => null) : null;
    const longTerm = p.horizon_class === 'long';
    const level = effectiveLevel(settings.hide_pnl, { longTerm, reveal });
    const hidden = level !== 'show';

    let horizon: ReframedPosition['horizon'] = null;
    // Phoenix reports no open time: a venue plan counts from when sine first saw the position.
    const openedAt =
      p.opened_at ?? (thesis && rowId ? ((await inp.db.query<{ opened_at: unknown }>(`select opened_at from positions where id = $1`, [rowId])).rows[0]?.opened_at ?? null) : null);
    if (thesis?.horizon_ends_at && openedAt) {
      const start = new Date(openedAt as string | Date).getTime();
      const end = new Date(thesis.horizon_ends_at).getTime();
      const elapsed = (now.getTime() - start) / 86400_000;
      const total = (end - start) / 86400_000;
      horizon = { class: p.horizon_class, ends_at: thesis.horizon_ends_at, elapsed_days: r(elapsed, 1), total_days: r(total, 1), elapsed_pct: r(Math.min(100, (elapsed / total) * 100), 1), reached: now.getTime() >= end };
    }

    const move = p.mark_price !== null ? ((p.mark_price - p.entry_price) / p.entry_price) * 100 : null;
    const days = p.opened_at ? Math.max(1, (now.getTime() - new Date(p.opened_at).getTime()) / 86400_000) : 1;
    // Typical range over the holding period scales with the square root of time.
    const typical = sd !== null ? sd * Math.sqrt(days) : null;
    const inSd = move !== null && typical ? move / typical : null;
    const within = inSd === null ? null : Math.abs(inSd) < 2;
    const moveSentence =
      move === null
        ? null
        : `${p.market} is ${fmtPct(move)} since entry${typical ? `; over ${days < 1.5 ? 'a day' : `${Math.round(days)} days`} a typical move is about ${fmtAbsPct(typical)}, so this is ${within ? 'inside' : 'outside'} the usual range` : ''}.`;

    const pnlPct = p.unrealized_pnl_pct;
    const pnlSentence = hidden
      ? null
      : horizon
        ? `${fmtPct(pnlPct)} on margin, ${Math.round(horizon.elapsed_days ?? 0)} of ${Math.round(horizon.total_days ?? 0)} days into your plan.`
        : `${fmtPct(pnlPct)} on margin since entry (no horizon recorded).`;

    const dist = p.liquidation_distance_pct;
    const liqLevel: ReframedPosition['liquidation']['level'] = dist === null ? 'unknown' : dist <= crit ? 'critical' : dist <= warn ? 'warn' : 'ok';
    const distSd = dist !== null && sd ? dist / sd : null;
    const liqSentence =
      dist === null
        ? 'The venue does not report a liquidation price for this position.'
        : `Liquidation is ${fmtAbsPct(dist)} away${distSd !== null ? `, about ${distSd.toFixed(1)} typical daily moves` : ''}.`;

    out.push({
      position_id: p.id,
      market: p.market,
      side: p.side,
      group: longTerm ? 'long_term' : 'active',
      hidden,
      horizon,
      pnl_over_horizon: { usd: hidden ? null : p.unrealized_pnl_usd, pct_of_collateral: hidden ? null : pnlPct, sentence: pnlSentence },
      move: { since_entry_pct: r(move, 3), daily_stdev_pct: r(sd, 3), in_daily_stdevs: r(inSd, 2), within_typical_range: within, sentence: moveSentence },
      liquidation: { price: p.liquidation_price, distance_pct: dist, distance_in_daily_stdevs: r(distSd, 2), level: liqLevel, sentence: liqSentence },
    });
  }

  // Portfolio level.
  const acctLevel = reveal ? 'show' : settings.hide_pnl;
  const acctHidden = acctLevel === 'all';
  const a = inp.account;
  const openPctOfMargin = a.unrealized_pnl_usd !== null && a.margin_used_usd ? (a.unrealized_pnl_usd / a.margin_used_usd) * 100 : null;
  const portfolio: Reframed['portfolio'] = {
    equity_usd: acctHidden ? null : a.equity_usd,
    total_pnl_usd: acctHidden ? null : a.total_pnl_usd,
    total_pnl_pct: acctHidden ? null : r(a.total_pnl_pct, 3),
    open_pnl_usd: acctHidden ? null : r(a.unrealized_pnl_usd, 2),
    open_pnl_pct_of_margin: acctHidden ? null : r(openPctOfMargin, 2),
    hidden: acctHidden,
    sentence: acctHidden
      ? 'Numbers are hidden. Risk is still shown below.'
      : a.total_pnl_pct !== null
        ? `The whole portfolio is ${fmtPct(a.total_pnl_pct, 2)} since you started; open positions are ${fmtPct(openPctOfMargin)} on the margin they use.`
        : `Open positions are ${fmtPct(openPctOfMargin)} on the margin they use.`,
  };

  const lt = inp.positions.filter((p) => p.status === 'open' && p.horizon_class === 'long');
  const ltPnl = lt.reduce((s, p) => s + (p.unrealized_pnl_usd ?? 0), 0);
  const ltMargin = lt.reduce((s, p) => s + (p.collateral_usd ?? 0), 0);
  const long_term = {
    count: lt.length,
    open_pnl_usd: acctHidden || !lt.length ? null : r(ltPnl, 2),
    open_pnl_pct_of_margin: acctHidden || !ltMargin ? null : r((ltPnl / ltMargin) * 100, 2),
    hidden: acctHidden,
    note: 'Positions with a horizon over 30 days. Reported only as a group; per-position P&L stays hidden unless revealed.',
  };

  const { rows } = await inp.db.query<Record<string, any>>(
    `select id, kind, position_id, created_at, body from agent_messages where user_id = $1 and severity = 'high' and dismissed_at is null order by created_at desc limit 10`,
    [inp.userId],
  );
  const ext = await externalIds(inp.db, rows.map((x) => String(x.position_id ?? '')));
  return {
    portfolio,
    positions: out,
    long_term,
    plan_score: await planScore(inp.db, inp.userId, now),
    risk: {
      never_hidden: true,
      positions_near_liquidation: out
        .filter((p) => p.liquidation.level === 'warn' || p.liquidation.level === 'critical')
        .map((p) => ({ position_id: p.position_id, market: p.market, distance_pct: p.liquidation.distance_pct, level: p.liquidation.level as 'warn' | 'critical' })),
      high_severity_alerts: rows.map((x) => ({ message_id: String(x.id), kind: String(x.kind), position_id: x.position_id ? (ext.get(x.position_id) ?? x.position_id) : null, created_at: new Date(x.created_at).toISOString(), body: String(x.body) })),
    },
  };
}
