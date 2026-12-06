/**
 * Playbooks: the trader's named setups ("Breakout continuation"), each with when they take it, what
 * would prove it wrong (the same typed conditions a plan uses, with relative forms), how long they
 * hold and the leverage they allow themselves. Pure parts only: schemas, turning a playbook into a
 * plan for one position, and the results tally.
 */
import { z } from '@hono/zod-openapi';
import { CustomTextParams, FundingAboveParams, OiDropParams, PriceLevelParams, TimeElapsedParams, type InvalidationInput, type ThesisInput } from '../agent/thesis.js';
import type { Side } from '../perps/types.js';

export const MoveAgainstParams = z
  .object({ pct: z.number().positive().max(100).openapi({ description: 'Percent the price moves against the position from its entry' }) })
  .openapi('MoveAgainstParams');

/** A plan condition, plus move_against (relative to the entry): what a playbook's wrong_if holds. */
export const PlaybookConditionSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('move_against'), params: MoveAgainstParams }),
    z.object({ type: z.literal('price_level'), params: PriceLevelParams }),
    z.object({ type: z.literal('time_elapsed'), params: TimeElapsedParams }),
    z.object({ type: z.literal('funding_above'), params: FundingAboveParams }),
    z.object({ type: z.literal('oi_drop'), params: OiDropParams }),
    z.object({ type: z.literal('custom_text'), params: CustomTextParams }),
  ])
  .openapi('PlaybookCondition');
export type PlaybookCondition = z.infer<typeof PlaybookConditionSchema>;

export const PlaybookInputSchema = z
  .object({
    name: z.string().trim().min(1).max(40).openapi({ example: 'Breakout continuation' }),
    entry: z.string().trim().max(300).default('').openapi({ description: 'When I take it, in plain words' }),
    wrong_if: z.array(PlaybookConditionSchema).max(10).default([]),
    hold_hours: z.number().positive().max(24 * 365).nullable().default(null),
    max_leverage: z.number().positive().max(1000).nullable().default(null),
  })
  .openapi('PlaybookInput');
export type PlaybookInput = z.infer<typeof PlaybookInputSchema>;

export const PlaybookSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    entry: z.string(),
    wrong_if: z.array(PlaybookConditionSchema),
    hold_hours: z.number().nullable(),
    max_leverage: z.number().nullable(),
    created_at: z.string(),
    archived: z.boolean(),
  })
  .openapi('Playbook');
export type Playbook = z.infer<typeof PlaybookSchema>;

/** Prices on the plan keep the precision a trader would type (5 significant figures). */
const level = (x: number) => Number(x.toPrecision(5));

/** One playbook condition made concrete for a position entered at `entry`. */
export function concreteCondition(c: PlaybookCondition, side: Side, entry: number): InvalidationInput {
  if (c.type !== 'move_against') return c;
  const f = c.params.pct / 100;
  return side === 'long'
    ? { type: 'price_level', params: { price: level(entry * (1 - f)), direction: 'below' } }
    : { type: 'price_level', params: { price: level(entry * (1 + f)), direction: 'above' } };
}

/** The plan a playbook gives one position: its entry words as the reasoning, its conditions made concrete, its hold as the horizon. */
export function planFromPlaybook(p: Pick<Playbook, 'name' | 'entry' | 'wrong_if' | 'hold_hours'>, side: Side, entry: number): ThesisInput {
  return {
    reasoning: p.entry.trim() ? p.entry.trim() : p.name,
    horizon: p.hold_hours ? { days: p.hold_hours / 24 } : null,
    target: null,
    invalidations: p.wrong_if.map((c) => concreteCondition(c, side, entry)),
  };
}

// ---------------------------------------------------------------- results

/** Win rate and win count are only given from this many trades with a known result. */
export const MIN_TRADES_FOR_RATE = 5;
export const NO_PLAN = 'No plan';
export const OWN_PLAN = 'Own plan';
export const RESULTS_NOTE = 'Past results, not a prediction.';

export interface TalliedTrade {
  playbook_id: string | null;
  had_plan: boolean;
  /** Best known result (net when known, else the gross estimate); null when unknown. */
  result_usd: number | null;
  quality: 'exact' | 'estimate' | 'unknown';
  held_ms: number | null;
}

export interface ResultRow {
  playbook_id: string | null;
  name: string;
  trades: number;
  wins: number | null;
  win_rate_pct: number | null;
  net_usd: number | null;
  avg_hold_hours: number | null;
  estimated: boolean;
}

/**
 * Closed trades counted per playbook, then "Own plan" (a written plan without a playbook) and
 * "No plan". Wins and the win rate stay null under five trades with a known result: too few to say.
 * Playbooks with no trades are listed with zero so the trader sees every setup.
 */
export function tallyResults(trades: TalliedTrade[], playbooks: Array<{ id: string; name: string }>): ResultRow[] {
  const groups = new Map<string, { id: string | null; name: string; list: TalliedTrade[] }>();
  for (const p of playbooks) groups.set(`pb:${p.id}`, { id: p.id, name: p.name, list: [] });
  const names = new Map(playbooks.map((p) => [p.id, p.name]));
  for (const t of trades) {
    const key = t.playbook_id && names.has(t.playbook_id) ? `pb:${t.playbook_id}` : t.had_plan ? 'own' : 'none';
    if (!groups.has(key)) groups.set(key, { id: null, name: key === 'own' ? OWN_PLAN : NO_PLAN, list: [] });
    groups.get(key)!.list.push(t);
  }
  const order = [...playbooks.map((p) => `pb:${p.id}`), 'own', 'none'];
  const rows: ResultRow[] = [];
  for (const key of order) {
    const g = groups.get(key);
    if (!g) continue;
    const known = g.list.filter((t) => t.quality !== 'unknown' && typeof t.result_usd === 'number' && Number.isFinite(t.result_usd));
    const wins = known.filter((t) => t.result_usd! > 0).length;
    const holds = g.list.map((t) => t.held_ms).filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0);
    const enough = known.length >= MIN_TRADES_FOR_RATE;
    rows.push({
      playbook_id: g.id,
      name: g.name,
      trades: g.list.length,
      wins: enough ? wins : null,
      win_rate_pct: enough ? Number(((wins / known.length) * 100).toFixed(1)) : null,
      net_usd: known.length ? Number(known.reduce((s, t) => s + t.result_usd!, 0).toFixed(2)) : null,
      avg_hold_hours: holds.length ? Number((holds.reduce((s, x) => s + x, 0) / holds.length / 3600_000).toFixed(1)) : null,
      estimated: known.some((t) => t.quality === 'estimate'),
    });
  }
  return rows;
}
