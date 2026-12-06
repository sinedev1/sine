/**
 * The debrief of one closed position: what it made, how it went against the plan, and its story as
 * events. Pure functions only: every sentence is a template, every number computed here. No score,
 * no judgement: process items are observable facts with kept true / false / null (not applicable).
 */
import { factMoney, factPrice } from '../agent/chat-facts.js';
import { fmtLev } from '../agent/insights.js';
import type { TradingRules } from '../agent/settings.js';
import type { Side } from '../perps/types.js';
import { heldLabel } from './math.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
/** Three significant figures, never fewer than the whole number: 3.25297 reads 3.25, 1234.5 reads 1,235. */
const fmtSize = (x: number) => Number(x.toPrecision(Math.max(3, Math.floor(Math.log10(Math.abs(x) || 1)) + 1))).toLocaleString('en-US', { maximumFractionDigits: 8 });

export type DebriefEventKind = 'opened' | 'added' | 'reduced' | 'alert' | 'plan_changed' | 'closed';
export interface DebriefEvent {
  at: string;
  kind: DebriefEventKind;
  title: string;
  detail: string | null;
  price: number | null;
}

export interface StoredEvent {
  at: string;
  kind: 'opened' | 'added' | 'reduced' | 'closed';
  size_before: number | null;
  size_after: number | null;
  price: number | null;
  realized_pnl: number | null;
  liquidation: boolean;
  quality: 'exact' | 'estimate';
}

/** Fills (or size changes sine saw) as story events. Money is left out while P&L is hidden. */
export function fillEvents(market: string, events: StoredEvent[], hidePnl: boolean): DebriefEvent[] {
  return events.map((e) => {
    const approx = e.quality === 'estimate' ? 'About ' : '';
    const traded = fin(e.size_before) && fin(e.size_after) ? Math.abs(e.size_after - e.size_before) : null;
    const at = fin(e.price) ? ` at ${factPrice(e.price)}` : '';
    let title: string;
    let detail: string | null;
    switch (e.kind) {
      case 'opened':
        title = 'Opened';
        detail = fin(e.size_after) && e.size_after > 0 ? `${fmtSize(e.size_after)} ${market}${at}` : at ? at.trim() : null;
        break;
      case 'added':
        title = 'Added';
        detail = traded !== null ? `${approx}${fmtSize(traded)} ${market}${at}, now ${fmtSize(e.size_after!)} ${market}` : null;
        break;
      case 'reduced':
        title = 'Reduced';
        detail = traded !== null ? `${approx}${fmtSize(traded)} ${market}${at}, ${fmtSize(e.size_after!)} ${market} left` : null;
        if (!hidePnl && fin(e.realized_pnl) && detail) detail += `, ${factMoney(e.realized_pnl, true)} realized`;
        break;
      default:
        title = e.liquidation ? 'Liquidated' : 'Closed';
        detail = traded !== null && traded > 0 ? `${fmtSize(traded)} ${market}${at}` : at ? at.trim() : null;
        if (!hidePnl && fin(e.realized_pnl) && detail && !e.liquidation) detail += `, ${factMoney(e.realized_pnl, true)} realized`;
    }
    return { at: e.at, kind: e.kind, title, detail: detail ? detail.charAt(0).toUpperCase() + detail.slice(1) : null, price: fin(e.price) ? e.price : null };
  });
}

/** The story in time order (stable: fills before alerts at the same instant). */
export function sortEvents(events: DebriefEvent[]): DebriefEvent[] {
  const rank: Record<DebriefEventKind, number> = { opened: 0, plan_changed: 1, added: 2, reduced: 2, alert: 3, closed: 4 };
  return [...events].sort((a, b) => a.at.localeCompare(b.at) || rank[a.kind] - rank[b.kind]);
}

// ---------------------------------------------------------------- plan against close

export interface PlanLine {
  price: number;
  direction: 'below' | 'above';
  /** When the engine marked the line reached, if it did. */
  hit_at: string | null;
}

export interface PlanFacts {
  lines: PlanLine[];
  /** End of the horizon the trader set, ISO. */
  horizon_ends_at: string | null;
  target: number | null;
}

export interface CloseFacts {
  side: Side;
  opened_at: string;
  closed_at: string;
  exit_price: number | null;
  liquidated: boolean;
}

/** Closes within this long of a line being reached count as closing on the line. */
export const ON_LINE_MS = 60 * 60_000;

const linePhrase = (l: PlanLine) => `your line at ${factPrice(l.price)}`;
const span = (ms: number) => heldLabel(Math.abs(ms));

function reachedBy(l: PlanLine, closedAt: number, exit: number | null): number | null {
  if (l.hit_at && new Date(l.hit_at).getTime() <= closedAt) return new Date(l.hit_at).getTime();
  // A line crossed by the exit price itself counts as reached at the close.
  if (fin(exit) && (l.direction === 'below' ? exit <= l.price : exit >= l.price)) return closedAt;
  return null;
}

/** One template sentence comparing the plan with the close. null without a plan. */
export function whatHappened(plan: PlanFacts | null, c: CloseFacts): string | null {
  if (!plan) return null;
  const closed = new Date(c.closed_at).getTime();
  const verb = c.liquidated ? 'The position was liquidated' : 'You closed';
  const parts: string[] = [];
  const line = plan.lines[0] ?? null;
  if (line) {
    const at = reachedBy(line, closed, c.exit_price);
    if (at === null) parts.push(`${verb} while ${linePhrase(line)} had not been reached`);
    else if (closed - at <= 60_000) parts.push(`${verb} as ${linePhrase(line)} was reached`);
    else parts.push(`${verb} ${span(closed - at)} after ${linePhrase(line)} was reached`);
  }
  if (plan.horizon_ends_at) {
    const end = new Date(plan.horizon_ends_at).getTime();
    const rel = end > closed ? `${span(end - closed)} before your horizon` : `${span(closed - end)} after your horizon ended`;
    parts.push(parts.length ? rel : `${verb} ${rel}`);
  }
  let sentence = parts.length ? `${parts.join(', ')}.` : null;
  if (fin(plan.target) && fin(c.exit_price)) {
    const reached = c.side === 'long' ? c.exit_price >= plan.target : c.exit_price <= plan.target;
    const t = reached ? `Your target of ${factPrice(plan.target)} was reached.` : `Your target of ${factPrice(plan.target)} was not reached.`;
    sentence = sentence ? `${sentence} ${t}` : `${verb} at ${factPrice(c.exit_price)}. ${t}`;
  }
  return sentence ?? (c.liquidated ? 'The position was liquidated.' : null);
}

export interface ProcessItem {
  label: string;
  kept: boolean | null;
}

/**
 * Observable facts about the trade against what the trader set themselves: their rules, their
 * playbook, their plan. kept: true when it matched, false when it did not, null when it is a fact
 * with nothing to keep (for example closing before a stop line). [] when nothing was recorded.
 */
export function processItems(a: {
  max_leverage: number | null;
  margin_usd: number | null;
  rules: TradingRules;
  playbook: { name: string; max_leverage: number | null; hold_hours: number | null } | null;
  plan: PlanFacts | null;
  close: CloseFacts;
}): ProcessItem[] {
  const out: ProcessItem[] = [];
  const lev = a.max_leverage;
  if (fin(a.rules.max_leverage) && fin(lev) && lev > 0) {
    out.push(
      lev <= a.rules.max_leverage + 1e-6
        ? { label: `Leverage stayed within your ${fmtLev(a.rules.max_leverage)} rule`, kept: true }
        : { label: `Leverage reached ${fmtLev(Number(lev.toFixed(1)))}, above your ${fmtLev(a.rules.max_leverage)} rule`, kept: false },
    );
  }
  if (fin(a.rules.max_margin_usd) && fin(a.margin_usd) && a.margin_usd > 0) {
    out.push(
      a.margin_usd <= a.rules.max_margin_usd + 0.005
        ? { label: `Size matched your rule of ${factMoney(a.rules.max_margin_usd)} margin`, kept: true }
        : { label: `Margin of ${factMoney(a.margin_usd)} was above your rule of ${factMoney(a.rules.max_margin_usd)}`, kept: false },
    );
  }
  if (a.playbook && fin(a.playbook.max_leverage) && fin(lev) && lev > 0) {
    out.push(
      lev <= a.playbook.max_leverage + 1e-6
        ? { label: `Leverage within ${a.playbook.name}'s ${fmtLev(a.playbook.max_leverage)}`, kept: true }
        : { label: `Leverage above ${a.playbook.name}'s ${fmtLev(a.playbook.max_leverage)}`, kept: false },
    );
  }
  const closed = new Date(a.close.closed_at).getTime();
  const held = closed - new Date(a.close.opened_at).getTime();
  if (a.playbook && fin(a.playbook.hold_hours)) {
    const planned = a.playbook.hold_hours * 3600_000;
    out.push(
      held <= planned
        ? { label: `Held ${heldLabel(held)}, within ${a.playbook.name}'s ${heldLabel(planned)} hold`, kept: true }
        : { label: `Held ${heldLabel(held)}, past ${a.playbook.name}'s ${heldLabel(planned)} hold`, kept: false },
    );
  }
  const line = a.plan?.lines[0] ?? null;
  if (line) {
    const at = reachedBy(line, closed, a.close.exit_price);
    if (a.close.liquidated && at === null) out.push({ label: `Liquidated before ${linePhrase(line)} was reached`, kept: false });
    else if (at === null) out.push({ label: 'Closed before your line was hit', kept: null });
    else if (closed - at <= ON_LINE_MS) out.push({ label: 'Closed when your line was hit', kept: true });
    else out.push({ label: `Held ${heldLabel(closed - at)} after your line was hit`, kept: false });
  }
  if (a.plan?.horizon_ends_at && !(a.playbook && fin(a.playbook.hold_hours))) {
    const end = new Date(a.plan.horizon_ends_at).getTime();
    out.push(end >= closed ? { label: 'Closed within your horizon', kept: null } : { label: `Held ${heldLabel(closed - end)} past your horizon`, kept: false });
  }
  return out;
}
