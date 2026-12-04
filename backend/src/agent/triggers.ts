/**
 * Trigger rules in plain code. Pure functions: given a position, its thesis, the market point
 * and the user's settings, return the trigger candidates. The engine (engine.ts) handles
 * de-duplication, cooldowns, re-arming, storage and the notify decision.
 */
import type { MarketPoint } from '../perps/feed.js';
import type { Side } from '../perps/types.js';
import { storedSeverity, type Severity, type TriggerKind } from './index.js';
import { inQuietHours, type Settings, type TriggerSettings } from './settings.js';
import type { Thesis } from './thesis.js';

export interface PositionView {
  id: string;
  market: string;
  side: Side;
  size: number;
  entryPrice: number;
  markPrice: number | null;
  leverage: number;
  liqPrice: number | null;
  liqDistancePct: number | null;
  marginHealth: number | null;
  unrealizedPnlUsd: number | null;
  collateralUsd: number;
  openedAt: string | null;
}

export interface Candidate {
  kind: TriggerKind;
  severity: Severity;
  positionId: string | null;
  /** Same key within the cooldown (or ever, when cooldownHours is null) fires only once. */
  dedupeKey: string;
  cooldownHours: number | null;
  snapshot: Record<string, unknown>;
  /** For invalidation_hit: the condition to mark as hit. */
  invalidationId?: string;
  /** For liq_distance: the level (percent) this candidate is for; re-armed by the engine. */
  liqLevelPct?: number;
}

const r = (x: number | null | undefined, dp = 4) => (x === null || x === undefined ? null : Number(x.toFixed(dp)));

function positionSnapshot(p: PositionView) {
  return {
    market: p.market,
    side: p.side,
    size: r(p.size, 8),
    entry_price: r(p.entryPrice, 6),
    mark_price: r(p.markPrice, 6),
    leverage: r(p.leverage, 2),
    liq_price: r(p.liqPrice, 6),
    liq_distance_pct: r(p.liqDistancePct, 3),
    margin_health: r(p.marginHealth, 4),
    unrealized_pnl_usd: r(p.unrealizedPnlUsd, 2),
    pnl_pct_of_collateral: p.unrealizedPnlUsd !== null && p.collateralUsd ? r((p.unrealizedPnlUsd / p.collateralUsd) * 100, 2) : null,
    opened_at: p.openedAt,
  };
}

function marketSnapshot(m: MarketPoint) {
  return {
    price: m.price,
    at: m.at,
    change_24h_pct: r(m.change24hPct, 3),
    daily_stdev_pct: r(m.dailyStdevPct, 3),
    funding_rate_pct_per_hour: r(m.fundingRatePctPerHour, 6),
    funding_source: m.fundingSource,
    funding_percentile: r(m.fundingPercentile, 1),
    funding_percentile_source: m.fundingPercentileSource,
    oi_change_1h_pct: r(m.oiChange1hPct, 3),
    oi_change_24h_pct: r(m.oiChange24hPct, 3),
  };
}

/** Whether one invalidation condition is true now. custom_text is never evaluated. */
export function invalidationHit(
  inv: Thesis['invalidations'][number],
  p: PositionView,
  m: MarketPoint,
  now: Date,
): { hit: boolean; observed: Record<string, unknown> } {
  const params = inv.params as Record<string, any>;
  switch (inv.type) {
    case 'price_level': {
      const price = Number(params.price);
      const hit = params.direction === 'above' ? m.price >= price : m.price <= price;
      return { hit, observed: { mark_price: m.price, level: price, direction: params.direction } };
    }
    case 'time_elapsed': {
      if (!p.openedAt) return { hit: false, observed: {} };
      const elapsedH = (now.getTime() - new Date(p.openedAt).getTime()) / 3600_000;
      return { hit: elapsedH >= Number(params.hours), observed: { elapsed_hours: r(elapsedH, 2), limit_hours: Number(params.hours) } };
    }
    case 'funding_above': {
      if (m.fundingRatePctPerHour === null) return { hit: false, observed: { funding: null } };
      const per = Number(params.per_hours ?? 8);
      const rate = m.fundingRatePctPerHour * per;
      return { hit: rate >= Number(params.rate_pct), observed: { funding_rate_pct: r(rate, 6), per_hours: per, threshold_pct: Number(params.rate_pct) } };
    }
    case 'oi_drop': {
      const change = params.window === '1h' ? m.oiChange1hPct : m.oiChange24hPct;
      if (change === null) return { hit: false, observed: { oi_change_pct: null } };
      return { hit: change <= -Number(params.pct), observed: { oi_change_pct: r(change, 3), window: params.window, threshold_pct: Number(params.pct) } };
    }
    case 'custom_text':
    default:
      return { hit: false, observed: {} };
  }
}

export interface PositionContext {
  position: PositionView;
  thesis: Thesis | null;
  market: MarketPoint;
  triggers: TriggerSettings;
  now: Date;
}

/** Position-level rules: invalidations, liquidation distance, funding, OI, horizon, moves. */
export function evaluatePosition(ctx: PositionContext): Candidate[] {
  const { position: p, thesis, market: m, triggers: t, now } = ctx;
  const out: Candidate[] = [];
  const base = () => ({ position: positionSnapshot(p), market: marketSnapshot(m) });

  if (t.invalidation_hit.enabled && thesis) {
    for (const inv of thesis.invalidations) {
      if (inv.status !== 'active' || inv.type === 'custom_text') continue;
      const res = invalidationHit(inv, p, m, now);
      if (!res.hit) continue;
      out.push({
        kind: 'invalidation_hit',
        severity: storedSeverity('invalidation_hit'),
        positionId: p.id,
        dedupeKey: `invalidation_hit:${inv.id}`,
        cooldownHours: null,
        invalidationId: inv.id,
        snapshot: {
          ...base(),
          invalidation: { id: inv.id, type: inv.type, params: inv.params, observed: res.observed },
          thesis: { reasoning: thesis.reasoning, horizon: thesis.horizon, target: thesis.target },
        },
      });
    }
  }

  if (t.liq_distance.enabled && p.liqDistancePct !== null && p.liqPrice) {
    // Only the tightest level crossed fires; a wider one that was skipped is not reported late.
    const levels = [t.liq_distance.critical_pct, t.liq_distance.warn_pct].sort((a, b) => a - b);
    const crossed = levels.find((lvl) => p.liqDistancePct! <= lvl);
    if (crossed !== undefined) {
      out.push({
        kind: 'liq_distance',
        severity: storedSeverity('liq_distance'),
        positionId: p.id,
        dedupeKey: `liq_distance:${p.id}:${crossed}`,
        cooldownHours: null,
        liqLevelPct: crossed,
        snapshot: { ...base(), level_pct: crossed, level: crossed === t.liq_distance.critical_pct ? 'critical' : 'warn' },
      });
    }
  }

  if (t.funding_extreme.enabled && m.fundingPercentile !== null && m.fundingPercentile >= t.funding_extreme.percentile) {
    const pays = m.fundingRatePctPerHour !== null ? (m.fundingRatePctPerHour > 0) === (p.side === 'long') : null;
    out.push({
      kind: 'funding_extreme',
      severity: storedSeverity('funding_extreme'),
      positionId: p.id,
      dedupeKey: `funding_extreme:${p.id}`,
      cooldownHours: t.funding_extreme.cooldown_hours,
      snapshot: { ...base(), threshold_percentile: t.funding_extreme.percentile, position_pays_funding: pays },
    });
  }

  if (t.oi_shift.enabled && m.oiChange1hPct !== null && Math.abs(m.oiChange1hPct) >= t.oi_shift.change_1h_pct) {
    out.push({
      kind: 'oi_shift',
      severity: storedSeverity('oi_shift'),
      positionId: p.id,
      dedupeKey: `oi_shift:${p.id}`,
      cooldownHours: t.oi_shift.cooldown_hours,
      snapshot: { ...base(), threshold_1h_pct: t.oi_shift.change_1h_pct, direction: m.oiChange1hPct > 0 ? 'rise' : 'drop' },
    });
  }

  if (t.horizon_reached.enabled && thesis?.horizon_ends_at && now.getTime() >= new Date(thesis.horizon_ends_at).getTime()) {
    out.push({
      kind: 'horizon_reached',
      severity: storedSeverity('horizon_reached'),
      positionId: p.id,
      dedupeKey: `horizon_reached:${p.id}`,
      cooldownHours: null,
      snapshot: {
        ...base(),
        horizon: thesis.horizon,
        horizon_ends_at: thesis.horizon_ends_at,
        thesis: { reasoning: thesis.reasoning, target: thesis.target },
      },
    });
  }

  if (m.change24hPct !== null && m.dailyStdevPct) {
    const z = m.change24hPct / m.dailyStdevPct;
    const against = (m.change24hPct < 0) === (p.side === 'long');
    const moveSnap = { ...base(), z_score: r(z, 3), move_against_position: against };
    if (Math.abs(z) >= t.abnormal_move.sigma) {
      if (t.abnormal_move.enabled) {
        out.push({
          kind: 'abnormal_move',
          severity: storedSeverity('abnormal_move'),
          positionId: p.id,
          dedupeKey: `abnormal_move:${p.id}`,
          cooldownHours: t.abnormal_move.cooldown_hours,
          snapshot: { ...moveSnap, threshold_sigma: t.abnormal_move.sigma },
        });
      }
    } else if (t.normal_move.enabled && Math.abs(z) >= t.normal_move.min_sigma) {
      out.push({
        kind: 'normal_move',
        severity: storedSeverity('normal_move'),
        positionId: p.id,
        dedupeKey: `normal_move:${p.id}`,
        cooldownHours: t.normal_move.cooldown_hours,
        snapshot: { ...moveSnap, typical_range_sigma: t.abnormal_move.sigma, note: 'Inside the asset\'s typical range. Logged only.' },
      });
    }
  }

  return out;
}

/**
 * close_in_drawdown: the user asked to close while the position is at a loss and none of their
 * invalidation conditions has been hit. Advisory only; the close goes ahead regardless.
 */
export function evaluateCloseRequest(ctx: {
  position: PositionView;
  thesis: Thesis | null;
  market: MarketPoint;
  settings: Settings;
  pct: number;
  now: Date;
}): Candidate | null {
  const { position: p, thesis, settings } = ctx;
  if (!settings.agent_enabled || !settings.checkins_enabled || !settings.triggers.close_in_drawdown.enabled) return null;
  if (p.unrealizedPnlUsd === null || p.unrealizedPnlUsd >= 0) return null;
  const lossPct = p.collateralUsd ? (-p.unrealizedPnlUsd / p.collateralUsd) * 100 : 0;
  if (lossPct < settings.triggers.close_in_drawdown.min_loss_pct) return null;
  const hitNow = thesis
    ? thesis.invalidations.filter((i) => i.status === 'hit' || (i.status === 'active' && invalidationHit(i, p, ctx.market, ctx.now).hit))
    : [];
  if (hitNow.length) return null;
  return {
    kind: 'close_in_drawdown',
    severity: storedSeverity('close_in_drawdown'),
    positionId: p.id,
    dedupeKey: `close_in_drawdown:${p.id}:${ctx.now.toISOString()}`,
    cooldownHours: null,
    snapshot: {
      position: positionSnapshot(p),
      market: marketSnapshot(ctx.market),
      close_pct: ctx.pct,
      loss_pct_of_collateral: r(lossPct, 3),
      has_thesis: Boolean(thesis),
      thesis: thesis ? { reasoning: thesis.reasoning, horizon: thesis.horizon, horizon_ends_at: thesis.horizon_ends_at, target: thesis.target } : null,
      invalidations: thesis?.invalidations.map((i) => ({ id: i.id, type: i.type, params: i.params, status: i.status })) ?? [],
      invalidation_hit: false,
    },
  };
}

/** overtrading: a burst of opens and closes versus the user's own baseline. */
export function evaluateOvertrading(ctx: {
  recentCount: number;
  baselineDailyAvg: number;
  baselineDays: number;
  triggers: TriggerSettings;
  now: Date;
}): Candidate | null {
  const t = ctx.triggers.overtrading;
  if (!t.enabled) return null;
  const expected = ctx.baselineDailyAvg * (t.window_hours / 24);
  const threshold = Math.max(t.min_trades, Math.ceil(expected * t.baseline_multiple));
  if (ctx.recentCount < threshold) return null;
  return {
    kind: 'overtrading',
    severity: storedSeverity('overtrading'),
    positionId: null,
    dedupeKey: 'overtrading',
    cooldownHours: t.cooldown_hours,
    snapshot: {
      trades_in_window: ctx.recentCount,
      window_hours: t.window_hours,
      baseline_trades_per_day: r(ctx.baselineDailyAvg, 3),
      baseline_days: ctx.baselineDays,
      threshold,
    },
  };
}

/** Whether a fired trigger notifies, and why. High severity ignores notify level and quiet hours. */
export function notifyDecision(kind: TriggerKind, severity: Severity, settings: Settings, at: Date): { notify: boolean; reason: string } {
  if (kind === 'normal_move') return { notify: false, reason: 'log_only' };
  if (kind === 'close_in_drawdown') return { notify: false, reason: 'inline_checkin' };
  if (severity === 'high') return { notify: true, reason: 'high_severity' };
  const min: Record<Settings['notify_level'], Severity[]> = {
    all: ['low', 'medium', 'high'],
    important: ['medium', 'high'],
    critical: ['high'],
  };
  if (!min[settings.notify_level].includes(severity)) return { notify: false, reason: 'notify_level' };
  if (inQuietHours(settings.quiet_hours, at)) return { notify: false, reason: 'quiet_hours' };
  return { notify: true, reason: 'notify' };
}
