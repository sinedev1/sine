/**
 * Deterministic message templates built only from stored data (trigger snapshots, theses,
 * derived market stats). They are the fallback for every LLM-backed feature: no key, offline,
 * a slow or failed call, or output that fails the advice guard.
 *
 * No dollar P&L in alerts (the user may hide numbers); percentages of price and distance to
 * liquidation only. No advice, no predictions.
 */
import type { TriggerKind } from './index.js';

type Snap = Record<string, any>;

export const fmtPct = (x: number | null | undefined, dp = 1) => (x === null || x === undefined || !Number.isFinite(x) ? 'n/a' : `${x > 0 ? '+' : ''}${x.toFixed(dp)}%`);
export const fmtAbsPct = (x: number | null | undefined, dp = 1) => (x === null || x === undefined || !Number.isFinite(x) ? 'n/a' : `${Math.abs(x).toFixed(dp)}%`);
export function fmtPrice(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return 'n/a';
  const dp = x >= 1000 ? 0 : x >= 10 ? 2 : 4;
  return x.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
export function fmtDuration(ms: number): string {
  const h = ms / 3600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} minutes`;
  if (h < 48) return `${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'}`;
  return `${Math.round(h / 24)} days`;
}

/** The user's thesis, shortened for a quote. */
export function quoteThesis(reasoning: string | null | undefined, max = 140): string | null {
  if (!reasoning) return null;
  const t = reasoning.trim().replace(/\s+/g, ' ');
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** A quote of the user followed by a full stop, unless their words already end a sentence. */
export const quoted = (q: string) => `"${q}"${/[.!?…]$/.test(q) ? '' : '.'}`;

export interface InvalidationFact {
  type: string;
  params: Record<string, any>;
  status: string;
}

/** One plain line per invalidation condition. */
export function describeInvalidation(i: InvalidationFact, market: string): string {
  const p = i.params ?? {};
  switch (i.type) {
    case 'price_level':
      return `${market} ${p.direction === 'above' ? 'at or above' : 'at or below'} ${fmtPrice(Number(p.price))}`;
    case 'time_elapsed':
      return `${p.hours} hours passing without the idea working`;
    case 'funding_above':
      return `funding above ${p.rate_pct}% per ${p.per_hours ?? 8}h`;
    case 'oi_drop':
      return `open interest falling ${p.pct}% in ${p.window ?? '24h'}`;
    case 'custom_text':
      return `"${p.text}" (not checked automatically)`;
    default:
      return i.type;
  }
}

/** Nearest active price-level invalidation and how far price is from it. */
export function nearestPriceLevel(invs: InvalidationFact[], price: number | null): { level: number; direction: string; distancePct: number } | null {
  if (price === null) return null;
  let best: { level: number; direction: string; distancePct: number } | null = null;
  for (const i of invs) {
    if (i.type !== 'price_level' || i.status !== 'active') continue;
    const level = Number(i.params.price);
    const distancePct = (Math.abs(price - level) / price) * 100;
    if (!best || distancePct < best.distancePct) best = { level, direction: String(i.params.direction), distancePct };
  }
  return best;
}

export interface AlertContext {
  kind: TriggerKind;
  snapshot: Snap;
  thesis: { reasoning: string; horizon_ends_at: string | null; invalidations: InvalidationFact[] } | null;
  /** "A daily drop of 9% or more happens about once every 40 days for SOL." */
  frequencySentence: string | null;
}

function thesisLine(ctx: AlertContext, market: string, price: number | null): string {
  if (!ctx.thesis) return 'You did not record a thesis for this position.';
  const q = quoteThesis(ctx.thesis.reasoning);
  const active = ctx.thesis.invalidations.filter((i) => i.status === 'active' && i.type !== 'custom_text');
  const near = nearestPriceLevel(ctx.thesis.invalidations, price);
  let inv: string;
  if (ctx.thesis.invalidations.some((i) => i.status === 'hit')) inv = 'One of your invalidation conditions has been hit.';
  else if (near) inv = `None of your invalidation conditions has been hit; the nearest, ${market} ${near.direction} ${fmtPrice(near.level)}, is ${fmtAbsPct(near.distancePct)} away.`;
  else if (active.length) inv = 'None of your invalidation conditions has been hit.';
  else inv = 'You set no condition the agent can check.';
  return `Your thesis: ${quoted(q ?? '')} ${inv}`;
}

/** Two to four sentences: what happened, how it relates to the thesis, the facts. */
export function alertTemplate(ctx: AlertContext): string {
  const s = ctx.snapshot;
  const pos = s.position ?? {};
  const m = s.market ?? {};
  const market: string = pos.market ?? s.market?.symbol ?? 'The market';
  const side: string = pos.side ?? '';
  const price: number | null = m.price ?? pos.mark_price ?? null;
  const fromEntry = pos.entry_price && price ? ((price - pos.entry_price) / pos.entry_price) * 100 : null;
  const liq = pos.liq_distance_pct != null ? `${fmtAbsPct(pos.liq_distance_pct)} from its liquidation price of ${fmtPrice(pos.liq_price)}` : null;

  switch (ctx.kind) {
    case 'invalidation_hit': {
      const inv = s.invalidation ?? {};
      const cond = describeInvalidation({ type: inv.type, params: inv.params ?? {}, status: 'hit' }, market);
      const q = quoteThesis(s.thesis?.reasoning ?? ctx.thesis?.reasoning);
      return [
        `An invalidation condition you set for your ${market} ${side} has been met: ${cond}.`,
        q ? `You wrote: ${quoted(q)}` : null,
        `${market} is at ${fmtPrice(price)}, ${fmtPct(fromEntry)} from your entry${liq ? `, and the position is ${liq}` : ''}.`,
      ]
        .filter(Boolean)
        .join(' ');
    }
    case 'liq_distance':
      return [
        `Your ${market} ${side} is now ${liq ?? 'close to liquidation'} (${market} at ${fmtPrice(price)}).`,
        `That crossed your ${s.level === 'critical' ? 'critical' : 'warning'} level of ${s.level_pct}%.`,
        ctx.frequencySentence,
        thesisLine(ctx, market, price),
      ]
        .filter(Boolean)
        .join(' ');
    case 'abnormal_move':
      return [
        `${market} moved ${fmtPct(m.change_24h_pct)} in 24 hours, about ${Math.abs(Number(s.z_score ?? 0)).toFixed(1)} times its typical daily move of ${fmtAbsPct(m.daily_stdev_pct)}${s.move_against_position ? `, against your ${side}` : `, in favour of your ${side}`}${liq && !ctx.frequencySentence ? `; the position is ${liq}` : ''}.`,
        ctx.frequencySentence,
        thesisLine(ctx, market, price),
      ]
        .filter(Boolean)
        .join(' ');
    case 'funding_extreme': {
      const perHour = m.funding_rate_pct_per_hour;
      const pays = s.position_pays_funding;
      return [
        `Funding on ${market} is at the ${Math.round(m.funding_percentile ?? 0)}th percentile of its own recent range (${perHour != null ? `${Number(perHour).toFixed(4)}% per hour` : 'rate n/a'}).`,
        pays === true ? `At this rate your ${side} pays funding.` : pays === false ? `At this rate your ${side} receives funding.` : null,
        thesisLine(ctx, market, price),
      ]
        .filter(Boolean)
        .join(' ');
    }
    case 'oi_shift':
      return [
        `Open interest in ${market} ${s.direction === 'drop' ? 'fell' : 'rose'} ${fmtAbsPct(m.oi_change_1h_pct)} in the last hour, more than your ${s.threshold_1h_pct}% threshold.`,
        `${market} is at ${fmtPrice(price)}, ${fmtPct(fromEntry)} from your entry.`,
        thesisLine(ctx, market, price),
      ].join(' ');
    case 'horizon_reached': {
      const q = quoteThesis(s.thesis?.reasoning ?? ctx.thesis?.reasoning);
      return [
        `The time horizon you set for your ${market} ${side} ended ${s.horizon_ends_at ? `on ${new Date(s.horizon_ends_at).toUTCString().slice(5, 16)}` : 'now'}.`,
        `${market} is at ${fmtPrice(price)}, ${fmtPct(fromEntry)} from your entry${s.thesis?.target ? `; your target was ${fmtPrice(s.thesis.target)}` : ''}.`,
        q ? `You wrote: ${quoted(q)}` : null,
      ]
        .filter(Boolean)
        .join(' ');
    }
    case 'overtrading':
      return [
        `You have made ${s.trades_in_window} trades in the last ${s.window_hours} hours.`,
        `Your own average over the previous ${s.baseline_days} days was ${Number(s.baseline_trades_per_day ?? 0).toFixed(1)} a day.`,
        'This is a note on pace, for your own records.',
      ].join(' ');
    case 'liquidated': {
      const p = s.position ?? {};
      return [
        `Your ${p.market ?? ''} ${p.side ?? ''} was liquidated at ${fmtPrice(s.liquidation_price)}.`,
        `It was opened at ${fmtPrice(p.entry_price)} with ${p.leverage ?? '?'}x leverage, and its collateral is gone.`,
      ].join(' ');
    }
    case 'normal_move':
      return `${market} moved ${fmtPct(m.change_24h_pct)} in 24 hours, inside its typical range.`;
    default:
      return `${market}: ${ctx.kind.replace(/_/g, ' ')}.`;
  }
}

export const ALERT_TITLES: Record<string, string> = {
  invalidation_hit: 'Invalidation condition met',
  liq_distance: 'Close to liquidation',
  funding_extreme: 'Funding at an extreme',
  oi_shift: 'Sharp open interest change',
  horizon_reached: 'Your time horizon has ended',
  abnormal_move: 'Unusually large move',
  overtrading: 'Trading pace',
  liquidated: 'Position liquidated',
  close_checkin: 'Before you close',
};
