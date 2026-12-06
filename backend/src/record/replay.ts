/**
 * Trade replay: one position (closed or open) drawn over the market's candles, with its events as
 * markers, its entry, plan lines and liquidation as lines, and a few facts (best and worst point
 * while it was open, funding, how the plan read at the close). Pure functions only: code computes
 * every number, sentences are templates, no model.
 */
import { factMoney, factPct, factPrice } from '../agent/chat-facts.js';
import type { Side } from '../perps/types.js';
import type { DebriefEvent, PlanFacts } from './debrief.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const dirOf = (s: Side) => (s === 'short' ? -1 : 1);

/** Candle intervals the chart pool offers, finest first, in seconds. */
export const REPLAY_INTERVALS: Array<{ interval: '1m' | '5m' | '15m' | '1h' | '4h' | '1d'; seconds: number }> = [
  { interval: '1m', seconds: 60 },
  { interval: '5m', seconds: 300 },
  { interval: '15m', seconds: 900 },
  { interval: '1h', seconds: 3600 },
  { interval: '4h', seconds: 14_400 },
  { interval: '1d', seconds: 86_400 },
];
/** The candle source keeps the latest 200 candles of each interval; a little room is left. */
export const REPLAY_MAX_CANDLES = 190;

/** Time shown before the open and after the close: 15% of the trade's life, at least three candles. */
export const padMs = (spanMs: number, intervalS: number) => Math.max(spanMs * 0.15, intervalS * 3 * 1000);

/**
 * The finest interval whose latest REPLAY_MAX_CANDLES candles reach back to a little before the
 * open (the source only serves the latest candles). '1d' when nothing finer does.
 */
export function replayInterval(openedMs: number, endMs: number, nowMs: number) {
  const span = Math.max(0, endMs - openedMs);
  for (const it of REPLAY_INTERVALS) {
    const start = openedMs - padMs(span, it.seconds);
    if ((nowMs - start) / 1000 / it.seconds <= REPLAY_MAX_CANDLES) return it;
  }
  return REPLAY_INTERVALS[REPLAY_INTERVALS.length - 1]!;
}

export interface ReplayCandle {
  t: string;
  t_unix: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface ReplayInput {
  market: string;
  side: Side;
  opened_at: string;
  /** null while open. */
  closed_at: string | null;
  now: Date;
  entry_price: number;
  /** Exit price when closed; the current price while open. */
  exit_price: number | null;
  /** Size in base units the dollar figures use (the largest size held when known). */
  size: number;
  liq_price: number | null;
  plan: PlanFacts | null;
  events: DebriefEvent[];
  candles: ReplayCandle[];
  interval_s: number;
  /** Funding paid over the position's life (negative = received); null when not known. */
  funding_usd: number | null;
  hidePnl: boolean;
}

export type MarkerKind = 'opened' | 'added' | 'reduced' | 'alert' | 'plan_changed' | 'closed';
export interface ReplayFact {
  label: string;
  value: string;
  pnl?: boolean;
}

export interface Replay {
  candles: Array<{ t: string; o: number; h: number; l: number; c: number }>;
  markers: Array<{ at: string; price: number | null; kind: MarkerKind; title: string }>;
  lines: Array<{ label: string; price: number }>;
  facts: ReplayFact[];
}

export function buildReplay(a: ReplayInput): Replay {
  const opened = new Date(a.opened_at).getTime();
  const end = a.closed_at ? new Date(a.closed_at).getTime() : a.now.getTime();
  const pad = padMs(end - opened, a.interval_s);
  const from = (opened - pad) / 1000;
  const to = Math.min(a.now.getTime(), end + pad) / 1000;
  const candles = a.candles.filter((c) => c.t_unix + a.interval_s > from && c.t_unix <= to).map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c }));

  const markers = a.events.map((e) => ({ at: e.at, price: fin(e.price) ? e.price : null, kind: e.kind, title: e.title }));

  const lines: Replay['lines'] = [{ label: 'Entry', price: a.entry_price }];
  for (const l of a.plan?.lines ?? []) if (fin(l.price)) lines.push({ label: 'Your line', price: l.price });
  if (fin(a.plan?.target)) lines.push({ label: 'Your target', price: a.plan!.target! });
  if (fin(a.liq_price) && a.liq_price > 0) lines.push({ label: 'Liquidation', price: a.liq_price });

  const facts: ReplayFact[] = [];
  // Best and worst prices while the position was open: candles that overlap its life.
  const during = a.candles.filter((c) => c.t_unix + a.interval_s > opened / 1000 && c.t_unix <= end / 1000);
  if (during.length) {
    const hi = Math.max(...during.map((c) => c.h));
    const lo = Math.min(...during.map((c) => c.l));
    const [best, worst] = a.side === 'short' ? [lo, hi] : [hi, lo];
    const money = (p: number) => (a.size > 0 ? (p - a.entry_price) * a.size * dirOf(a.side) : null);
    const row = (label: string, p: number): ReplayFact => {
      const m = money(p);
      const move = factPct(((p - a.entry_price) / a.entry_price) * 100, 1, true);
      return !a.hidePnl && m !== null ? { label, value: `${factPrice(p)}, ${factMoney(m, true)}`, pnl: true } : { label, value: `${factPrice(p)}, ${move} from entry` };
    };
    facts.push(row('Best point', best), row('Worst point', worst));
  }
  if (!a.hidePnl && fin(a.funding_usd)) {
    const f = a.funding_usd;
    facts.push({ label: 'Funding', value: Math.abs(f) < 0.005 ? '$0.00' : `${factMoney(Math.abs(f))} ${f > 0 ? 'paid' : 'received'}`, pnl: true });
  }
  facts.push(...planAtClose(a));
  return { candles, markers, lines, facts };
}

/** How each part of the plan read at the close (or now, while open). */
export function planAtClose(a: Pick<ReplayInput, 'plan' | 'side' | 'exit_price' | 'closed_at' | 'now'>): ReplayFact[] {
  const out: ReplayFact[] = [];
  if (!a.plan) return out;
  const when = a.closed_at ? 'at the close' : 'now';
  const at = a.closed_at ? new Date(a.closed_at).getTime() : a.now.getTime();
  const px = a.exit_price;
  for (const l of a.plan.lines) {
    const label = `Your line at ${factPrice(l.price)}`;
    const hit = (l.hit_at && new Date(l.hit_at).getTime() <= at) || (fin(px) && (l.direction === 'below' ? px <= l.price : px >= l.price));
    out.push({ label, value: hit ? 'Reached' : fin(px) && px > 0 ? `Not reached, ${factPct((Math.abs(px - l.price) / px) * 100)} away ${when}` : 'Not reached' });
  }
  if (fin(a.plan.target)) {
    const t = a.plan.target;
    const reached = fin(px) && (a.side === 'long' ? px >= t : px <= t);
    out.push({ label: `Your target of ${factPrice(t)}`, value: reached ? 'Reached' : fin(px) && px > 0 ? `Not reached, ${factPct((Math.abs(px - t) / px) * 100)} away ${when}` : 'Not reached' });
  }
  if (a.plan.horizon_ends_at) {
    const ended = new Date(a.plan.horizon_ends_at).getTime() <= at;
    out.push({ label: 'Your horizon', value: ended ? (a.closed_at ? 'Ended before the close' : 'Ended') : a.closed_at ? 'Still running at the close' : 'Still running' });
  }
  return out;
}
