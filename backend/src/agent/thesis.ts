/**
 * Thesis capture: why the user entered, the intended horizon, a target, and typed
 * invalidation conditions (what would prove them wrong). Optional per position.
 *
 * POST /positions/:id/thesis/draft structures free text into a draft. Nothing is saved until
 * the user confirms with PUT /positions/:id/thesis. The drafter is an interface: this build
 * ships a rule-based one that needs no LLM key; milestone 3 can plug in an LLM drafter.
 */
import { z } from '@hono/zod-openapi';
import type { Db } from '../db/index.js';
import { iso, nn } from '../db/index.js';

// ---------------------------------------------------------------- invalidation types

export const PriceLevelParams = z
  .object({
    price: z.number().positive(),
    direction: z.enum(['below', 'above']).openapi({ description: 'Hit when the mark price is at or below / at or above price' }),
  })
  .openapi('PriceLevelParams');
export const TimeElapsedParams = z
  .object({ hours: z.number().positive().openapi({ description: 'Hit once this many hours have passed since the position opened' }) })
  .openapi('TimeElapsedParams');
export const FundingAboveParams = z
  .object({
    rate_pct: z.number().openapi({ description: 'Funding threshold, percent per per_hours' }),
    per_hours: z.number().positive().default(8).openapi({ description: 'Period the threshold is expressed in (default 8h)' }),
  })
  .openapi('FundingAboveParams');
export const OiDropParams = z
  .object({
    pct: z.number().positive().openapi({ description: 'Hit when open interest falls at least this many percent' }),
    window: z.enum(['1h', '24h']).default('24h'),
  })
  .openapi('OiDropParams');
export const CustomTextParams = z
  .object({ text: z.string().min(1).max(500).openapi({ description: 'Recorded for the user and the agent; not evaluated automatically' }) })
  .openapi('CustomTextParams');

export const InvalidationInputSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('price_level'), params: PriceLevelParams }),
    z.object({ type: z.literal('time_elapsed'), params: TimeElapsedParams }),
    z.object({ type: z.literal('funding_above'), params: FundingAboveParams }),
    z.object({ type: z.literal('oi_drop'), params: OiDropParams }),
    z.object({ type: z.literal('custom_text'), params: CustomTextParams }),
  ])
  .openapi('InvalidationInput');
export type InvalidationInput = z.infer<typeof InvalidationInputSchema>;
export type InvalidationType = InvalidationInput['type'];

export const HorizonSchema = z
  .object({
    days: z.number().positive().optional(),
    until: z.string().datetime().optional().openapi({ description: 'ISO 8601 end date' }),
  })
  .refine((h) => h.days !== undefined || h.until !== undefined, { message: 'horizon needs days or until' })
  .openapi('Horizon');
export type Horizon = z.infer<typeof HorizonSchema>;

export const ThesisInputSchema = z
  .object({
    reasoning: z.string().min(1).max(4000).openapi({ description: "The user's own words" }),
    horizon: HorizonSchema.nullable().optional(),
    target: z.number().positive().nullable().optional().openapi({ description: 'Target price, USD' }),
    invalidations: z.array(InvalidationInputSchema).max(10).default([]),
  })
  .openapi('ThesisInput');
export type ThesisInput = z.infer<typeof ThesisInputSchema>;

export const InvalidationSchema = z
  .object({
    id: z.string(),
    type: z.enum(['price_level', 'time_elapsed', 'funding_above', 'oi_drop', 'custom_text']),
    params: z.record(z.string(), z.any()),
    status: z.enum(['active', 'hit', 'cleared']),
    evaluated: z.boolean().openapi({ description: 'false for custom_text, which the engine cannot check' }),
    hit_at: z.string().nullable(),
    hit_snapshot: z.record(z.string(), z.any()).nullable(),
  })
  .openapi('Invalidation');

export const ThesisSchema = z
  .object({
    id: z.string(),
    position_id: z.string(),
    reasoning: z.string(),
    horizon: z.object({ days: z.number().optional(), until: z.string().optional() }).nullable(),
    horizon_ends_at: z.string().nullable(),
    target: z.number().nullable(),
    invalidations: z.array(InvalidationSchema),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Thesis');
export type Thesis = z.infer<typeof ThesisSchema>;

// ---------------------------------------------------------------- storage

export function horizonEndsAt(horizon: Horizon | null | undefined, openedAt: string | null): string | null {
  if (!horizon) return null;
  if (horizon.until) return new Date(horizon.until).toISOString();
  if (horizon.days !== undefined && openedAt) return new Date(new Date(openedAt).getTime() + horizon.days * 86400_000).toISOString();
  return null;
}

export function horizonClass(horizon: Horizon | null | undefined, openedAt: string | null, now: Date): 'short' | 'medium' | 'long' | null {
  const end = horizonEndsAt(horizon, openedAt ?? now.toISOString());
  if (!end) return null;
  const days = (new Date(end).getTime() - new Date(openedAt ?? now.toISOString()).getTime()) / 86400_000;
  return days <= 3 ? 'short' : days <= 30 ? 'medium' : 'long';
}

export async function loadThesis(db: Db, positionId: string): Promise<Thesis | null> {
  const { rows } = await db.query<Record<string, unknown>>(
    `select t.*, p.opened_at from theses t join positions p on p.id = t.position_id where t.position_id = $1`,
    [positionId],
  );
  const t = rows[0];
  if (!t) return null;
  const inv = await db.query<Record<string, unknown>>(
    `select * from invalidations where thesis_id = $1 order by created_at, id`,
    [t.id],
  );
  const horizon = (t.horizon as Horizon | null) ?? null;
  return {
    id: String(t.id),
    position_id: String(t.position_id),
    reasoning: String(t.reasoning),
    horizon,
    horizon_ends_at: horizonEndsAt(horizon, iso(t.opened_at)),
    target: nn(t.target),
    invalidations: inv.rows.map((r) => ({
      id: String(r.id),
      type: r.type as InvalidationType,
      params: r.params as Record<string, unknown>,
      status: r.status as 'active' | 'hit' | 'cleared',
      evaluated: r.type !== 'custom_text',
      hit_at: iso(r.hit_at),
      hit_snapshot: (r.hit_snapshot as Record<string, unknown> | null) ?? null,
    })),
    created_at: iso(t.created_at)!,
    updated_at: iso(t.updated_at)!,
  };
}

/** Create or replace the thesis for a position (the user's confirmation). */
export async function saveThesis(db: Db, positionId: string, input: ThesisInput, now: Date): Promise<Thesis> {
  return db.transaction(async (tx) => {
    const pos = await tx.query<{ opened_at: unknown }>(`select opened_at from positions where id = $1`, [positionId]);
    const openedAt = iso(pos.rows[0]?.opened_at);
    const existing = await tx.query<{ id: string }>(`select id from theses where position_id = $1`, [positionId]);
    let thesisId: string;
    const ts = now.toISOString();
    if (existing.rows[0]) {
      thesisId = existing.rows[0].id;
      await tx.query(`update theses set reasoning = $2, horizon = $3, target = $4, updated_at = $5 where id = $1`, [
        thesisId,
        input.reasoning,
        input.horizon ? JSON.stringify(input.horizon) : null,
        input.target ?? null,
        ts,
      ]);
      await tx.query(`delete from invalidations where thesis_id = $1`, [thesisId]);
    } else {
      const ins = await tx.query<{ id: string }>(
        `insert into theses (position_id, reasoning, horizon, target, created_at, updated_at) values ($1, $2, $3, $4, $5, $5) returning id`,
        [positionId, input.reasoning, input.horizon ? JSON.stringify(input.horizon) : null, input.target ?? null, ts],
      );
      thesisId = ins.rows[0]!.id;
    }
    // One millisecond apart, so the conditions read back in the order the trader gave them.
    for (const [i, inv] of input.invalidations.entries()) {
      await tx.query(`insert into invalidations (thesis_id, type, params, created_at) values ($1, $2, $3, $4)`, [
        thesisId,
        inv.type,
        JSON.stringify(inv.params),
        new Date(now.getTime() + i).toISOString(),
      ]);
    }
    await tx.query(`update positions set horizon_class = $2 where id = $1`, [positionId, horizonClass(input.horizon, openedAt, now)]);
    return (await loadThesis(tx, positionId))!;
  });
}

// ---------------------------------------------------------------- drafting

export interface DraftContext {
  /** The signed-in user (for usage logging). */
  userId?: string;
  text: string;
  market: string;
  side: 'long' | 'short';
  entryPrice: number;
  markPrice: number | null;
  liqPrice: number | null;
  /** Standard deviation of daily moves, percent (for suggested levels). */
  dailyStdevPct: number | null;
}

export interface SuggestedInvalidation {
  type: InvalidationType;
  params: Record<string, unknown>;
  /** "from_text" when it came from the user's words; "suggested" when sine proposed it. */
  origin: 'from_text' | 'suggested';
  why: string;
}

export interface ThesisDraft {
  reasoning: string;
  horizon: Horizon | null;
  target: number | null;
  invalidations: SuggestedInvalidation[];
  notes: string[];
  drafter: string;
}

/** Turns free text into a structured draft. Implementations must not save anything. */
export interface ThesisDrafter {
  readonly name: string;
  draft(ctx: DraftContext): Promise<ThesisDraft>;
}

const NUM = String.raw`\$?\s*(\d+(?:[.,]\d+)?)(k)?`;
const parseNum = (s: string, k?: string) => Number(s.replace(',', '.')) * (k ? 1000 : 1);
const UNIT_HOURS: Record<string, number> = { h: 1, hr: 1, hrs: 1, hour: 1, hours: 1, d: 24, day: 24, days: 24, w: 168, wk: 168, week: 168, weeks: 168, month: 720, months: 720, mo: 720 };

/**
 * Rule-based drafter: regular expressions over the user's text plus volatility-based suggestions.
 * Deterministic and offline. It keeps the user's words verbatim as the reasoning.
 */
export class RuleBasedThesisDrafter implements ThesisDrafter {
  readonly name = 'rule_based';

  async draft(ctx: DraftContext): Promise<ThesisDraft> {
    const text = ctx.text.trim();
    const lower = text.toLowerCase();
    const notes: string[] = [];
    const invalidations: SuggestedInvalidation[] = [];

    // Horizon: "for 2 weeks", "over 3 days", "48h", "hold until ...", or words.
    let horizon: Horizon | null = null;
    const hm = lower.match(/(?:for|over|within|next|hold(?:ing)?(?: it)?(?: for)?|in)\s+(?:the\s+)?(?:next\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mo)\b/);
    if (hm) horizon = { days: (Number(hm[1]) * UNIT_HOURS[hm[2]!]!) / 24 };
    else if (/\b(swing|couple of weeks)\b/.test(lower)) horizon = { days: 14 };
    else if (/\b(long[- ]term|months|cycle)\b/.test(lower)) horizon = { days: 90 };
    else if (/\b(scalp|intraday|today)\b/.test(lower)) horizon = { days: 1 };
    else if (/\b(this week|few days)\b/.test(lower)) horizon = { days: 7 };
    if (!horizon) notes.push('No time horizon found in the text. Add one so the agent can tell you when it has passed.');

    // Target: "target 250", "tp 250", "to 250", "take profit at 250".
    let target: number | null = null;
    const tm = lower.match(new RegExp(String.raw`(?:target|tp|take[- ]profit(?: at)?|aiming for|up to|towards?)\s*(?:of|at|is|:)?\s*${NUM}`));
    if (tm) target = parseNum(tm[1]!, tm[2]);

    // Price invalidation: "wrong if it loses 180", "below 180", "stop at 180", "breaks 180".
    const wrongBelow = lower.match(new RegExp(String.raw`(?:below|under|loses|lose|breaks?(?: below)?|closes? below|stop(?: loss)?(?: at)?|sl)\s*(?:of|at|:)?\s*${NUM}`));
    const wrongAbove = lower.match(new RegExp(String.raw`(?:above|over|breaks? above|reclaims?|closes? above)\s*(?:of|at|:)?\s*${NUM}`));
    const pickPrice = (m: RegExpMatchArray | null) => (m ? parseNum(m[1]!, m[2]) : null);
    const below = pickPrice(wrongBelow);
    const above = pickPrice(wrongAbove);
    // A long is proven wrong below; a short above. Ignore a level on the wrong side of entry.
    if (ctx.side === 'long' && below !== null && below < ctx.entryPrice) {
      invalidations.push({ type: 'price_level', params: { price: below, direction: 'below' }, origin: 'from_text', why: `You said ${below} would prove the long wrong.` });
    }
    if (ctx.side === 'short' && above !== null && above > ctx.entryPrice) {
      invalidations.push({ type: 'price_level', params: { price: above, direction: 'above' }, origin: 'from_text', why: `You said ${above} would prove the short wrong.` });
    }

    // Time: "if nothing happens in 3 days", "if it hasn't moved within a week".
    const tim = lower.match(/(?:nothing happens|hasn'?t (?:moved|worked)|no move|doesn'?t work)\s*(?:in|within|after|by)\s*(?:a\s+)?(\d+(?:\.\d+)?)?\s*(hours?|hrs?|h|days?|d|weeks?|w)\b/);
    if (tim) {
      const hours = Number(tim[1] ?? 1) * UNIT_HOURS[tim[2]!]!;
      invalidations.push({ type: 'time_elapsed', params: { hours }, origin: 'from_text', why: 'You set a time limit for the idea to work.' });
    }

    // Funding: "funding above 0.05%".
    const fm = lower.match(/funding\s*(?:rate)?\s*(?:goes\s*)?(?:above|over|>|exceeds?)\s*(-?\d+(?:\.\d+)?)\s*%?/);
    if (fm) invalidations.push({ type: 'funding_above', params: { rate_pct: Number(fm[1]), per_hours: 8 }, origin: 'from_text', why: 'You named a funding level that would change the trade.' });

    // Open interest: "open interest drops 10%", "OI falls 15%".
    const om = lower.match(/(?:open interest|\boi\b)\s*(?:drops?|falls?|declines?|dumps?)\s*(?:by\s*)?(\d+(?:\.\d+)?)\s*%/);
    if (om) invalidations.push({ type: 'oi_drop', params: { pct: Number(om[1]), window: '24h' }, origin: 'from_text', why: 'You tied the trade to open interest.' });

    // Anything phrased as "wrong if ..." that was not structured is kept as custom text.
    const cm = text.match(/(?:wrong if|invalid(?:ated)? if|exit if|i'?m out if)\s+([^.;\n]+)/i);
    if (cm && !invalidations.some((i) => i.origin === 'from_text')) {
      invalidations.push({ type: 'custom_text', params: { text: cm[1]!.trim() }, origin: 'from_text', why: 'Kept in your words; the agent cannot check this one automatically.' });
    }

    // Suggest a price level when the user gave none: two typical daily moves against the position,
    // kept inside the liquidation price.
    if (!invalidations.some((i) => i.type === 'price_level') && ctx.dailyStdevPct) {
      const move = (2 * ctx.dailyStdevPct) / 100;
      let level = ctx.side === 'long' ? ctx.entryPrice * (1 - move) : ctx.entryPrice * (1 + move);
      if (ctx.liqPrice) level = ctx.side === 'long' ? Math.max(level, ctx.liqPrice * 1.02) : Math.min(level, ctx.liqPrice * 0.98);
      const rounded = Number(level.toPrecision(4));
      invalidations.push({
        type: 'price_level',
        params: { price: rounded, direction: ctx.side === 'long' ? 'below' : 'above' },
        origin: 'suggested',
        why: `About two typical daily moves (${(2 * ctx.dailyStdevPct).toFixed(1)}%) against your entry for ${ctx.market}. Edit or remove it.`,
      });
      notes.push('No price level found in the text, so one is suggested from recent volatility. It is only saved if you keep it.');
    }

    return { reasoning: text, horizon, target, invalidations, notes, drafter: this.name };
  }
}
