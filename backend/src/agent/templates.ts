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
  // under a dollar: four significant digits, so a coin at 0.00001234 does not read as 0.0000
  const dp = x >= 1000 ? 0 : x >= 10 ? 2 : x >= 1 || x <= 0 ? 4 : Math.min(10, Math.ceil(-Math.log10(x)) + 3);
  // Trailing zeros past the cents are dropped: $1.00, not $1.0000; $1.2345 keeps its digits.
  return x.toLocaleString('en-US', { minimumFractionDigits: Math.min(dp, 2), maximumFractionDigits: dp });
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

/** One short sentence tying the event to the user's own plan, or nothing when there is nothing checkable. */
function planLine(ctx: AlertContext, price: number | null): string | null {
  if (!ctx.thesis) return 'No plan on this position yet.';
  if (ctx.thesis.invalidations.some((i) => i.status === 'hit')) return 'A line in your plan has been reached.';
  const near = nearestPriceLevel(ctx.thesis.invalidations, price);
  if (near) return `Your line at ${fmtPrice(near.level)} is ${fmtAbsPct(near.distancePct)} away.`;
  if (ctx.thesis.invalidations.some((i) => i.status === 'active' && i.type !== 'custom_text')) return 'Nothing in your plan has been reached.';
  return null;
}

/** One or two short sentences in the app's words: what happened, then how it sits against the plan. */
export function alertTemplate(ctx: AlertContext): string {
  const s = ctx.snapshot;
  const pos = s.position ?? {};
  const m = s.market ?? {};
  const market: string = pos.market ?? s.market?.symbol ?? 'The market';
  const side: string = pos.side ?? 'position';
  const mine = `${market} ${side}`;
  const price: number | null = m.price ?? pos.mark_price ?? null;
  const fromEntry = pos.entry_price && price ? ((price - pos.entry_price) / pos.entry_price) * 100 : null;
  const join = (parts: Array<string | null | undefined>) => parts.filter(Boolean).join(' ');

  switch (ctx.kind) {
    case 'invalidation_hit': {
      const inv = s.invalidation ?? {};
      const cond = describeInvalidation({ type: inv.type, params: inv.params ?? {}, status: 'hit' }, market);
      const q = quoteThesis(s.thesis?.reasoning ?? ctx.thesis?.reasoning, 90);
      return join([`A line you set for your ${mine} was reached: ${cond}.`, q ? `You wrote: ${quoted(q)}` : null]);
    }
    case 'liq_distance':
      return join([
        pos.liq_distance_pct != null ? `Your ${mine} is ${fmtAbsPct(pos.liq_distance_pct)} from its liquidation price of ${fmtPrice(pos.liq_price)}.` : `Your ${mine} is near its liquidation price.`,
        planLine(ctx, price),
      ]);
    case 'abnormal_move':
      return join([
        `${market} moved ${fmtPct(m.change_24h_pct)} in a day, about ${Math.abs(Number(s.z_score ?? 0)).toFixed(1)} times its usual, ${s.move_against_position ? 'against' : 'with'} your ${side}.`,
        planLine(ctx, price),
      ]);
    case 'funding_extreme': {
      const perHour = m.funding_rate_pct_per_hour;
      const pays = s.position_pays_funding;
      return join([
        `Funding on ${market} is unusually high${perHour != null ? `, ${Number(perHour).toFixed(4)}% per hour` : ''}.`,
        pays === true ? `Your ${side} pays it.` : pays === false ? `Your ${side} receives it.` : null,
      ]);
    }
    case 'oi_shift':
      return join([`Open interest in ${market} ${s.direction === 'drop' ? 'fell' : 'rose'} ${fmtAbsPct(m.oi_change_1h_pct)} in the last hour.`, planLine(ctx, price)]);
    case 'horizon_reached':
      return join([
        `The time you gave your ${mine} is up.`,
        `${market} is at ${fmtPrice(price)}, ${fmtPct(fromEntry)} from your entry${s.thesis?.target ? `; your target was ${fmtPrice(s.thesis.target)}` : ''}.`,
      ]);
    case 'overtrading':
    {
      const usual = Number(s.baseline_trades_per_day ?? 0);
      const base = `${s.trades_in_window} trades in the last ${s.window_hours} hours.`;
      // a new account has no usual yet: "0.0 a day" reads like a fault
      if (usual < 0.5) return `${base} That is more than you usually make.`;
      return `${base} Your usual is about ${usual < 10 ? usual.toFixed(1).replace(/\.0$/, '') : Math.round(usual)} a day.`;
    }
    case 'liquidated': {
      const p = s.position ?? {};
      return `Your ${p.market ?? ''} ${p.side ?? 'position'} reached its liquidation price of ${fmtPrice(s.liquidation_price)} and was liquidated. The margin on it is gone.`;
    }
    case 'normal_move':
      return `${market} moved ${fmtPct(m.change_24h_pct)} in 24 hours, inside its typical range.`;
    default:
      return `${market}: ${ctx.kind.replace(/_/g, ' ')}.`;
  }
}

export const ALERT_TITLES: Record<string, string> = {
  invalidation_hit: 'A line in your plan was reached',
  liq_distance: 'Near liquidation',
  funding_extreme: 'Funding is unusually high',
  oi_shift: 'Open interest moved fast',
  horizon_reached: 'Your set time is up',
  abnormal_move: 'A bigger move than usual',
  overtrading: 'Trading pace',
  liquidated: 'Liquidated',
  close_checkin: 'Before you close',
  watch: 'Something you asked to watch',
};

/** What an alert told the trader, as plain words for a sentence ("being near liquidation"). */
export const ALERT_PHRASES: Record<string, string> = {
  invalidation_hit: 'a line in your plan being reached',
  liq_distance: 'being near liquidation',
  funding_extreme: 'unusually high funding',
  oi_shift: 'open interest moving fast',
  horizon_reached: 'the time you set being up',
  abnormal_move: 'a bigger move than usual',
  overtrading: 'your trading pace',
  liquidated: 'a liquidation',
  watch: 'something you asked to watch',
};

/** "being near liquidation, unusually high funding": distinct kinds in order, unknown kinds left out. */
export function alertPhrases(kinds: string[]): string {
  return [...new Set(kinds.map((k) => ALERT_PHRASES[k]).filter((x): x is string => Boolean(x)))].join(', ');
}
