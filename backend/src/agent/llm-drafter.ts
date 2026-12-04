/**
 * Thesis drafting with the small fast model, behind the ThesisDrafter interface. The rule-based
 * draft is computed first and is the fallback whenever the model is off, slow, fails, returns
 * something that does not parse or validate, or uses advice language. Nothing is saved: the user
 * confirms with PUT /positions/:id/thesis.
 */
import { z } from '@hono/zod-openapi';
import { checkAdvice } from './guard.js';
import type { Llm } from './llm.js';
import { InvalidationInputSchema, RuleBasedThesisDrafter, type DraftContext, type SuggestedInvalidation, type ThesisDraft, type ThesisDrafter } from './thesis.js';

export const DRAFT_SYSTEM = `You turn a perp trader's free-text reason for a trade into a structured draft they will review and edit. You do not judge the trade and give no advice.

Reply with one JSON object only, no prose, no code fences:
{"horizon_days": number|null, "target": number|null, "invalidations": [{"type": "price_level"|"time_elapsed"|"funding_above"|"oi_drop"|"custom_text", "params": {...}, "origin": "from_text"|"suggested", "why": string}], "notes": [string]}

Params by type: price_level {"price": number, "direction": "below"|"above"}; time_elapsed {"hours": number}; funding_above {"rate_pct": number, "per_hours": 8}; oi_drop {"pct": number, "window": "24h"|"1h"}; custom_text {"text": string}.
- "from_text" only for conditions the trader actually stated. Add at most one "suggested" price_level, and only if they gave none, using the volatility facts given (about two typical daily moves against the entry, inside the liquidation price).
- A long is proven wrong below entry, a short above. Keep "why" to one short sentence. Notes: at most two, about what is missing (for example no horizon).
- Never write "should", "recommend", "consider" or a prediction.`;

const LlmDraftSchema = z.object({
  horizon_days: z.number().positive().max(3650).nullable().optional(),
  target: z.number().positive().nullable().optional(),
  invalidations: z
    .array(z.object({ type: z.string(), params: z.record(z.string(), z.any()), origin: z.enum(['from_text', 'suggested']).optional(), why: z.string().max(300).optional() }))
    .max(6)
    .default([]),
  notes: z.array(z.string().max(300)).max(3).default([]),
});

export class LlmThesisDrafter implements ThesisDrafter {
  readonly name: string;
  private readonly rules = new RuleBasedThesisDrafter();

  constructor(
    private readonly llm: Llm,
    private readonly log: (m: string) => void = () => {},
  ) {
    this.name = llm.mode === 'off' ? 'rule_based' : 'llm';
  }

  async draft(ctx: DraftContext): Promise<ThesisDraft> {
    const fallback = await this.rules.draft(ctx);
    if (this.llm.mode === 'off') return fallback;
    const facts = {
      market: ctx.market,
      side: ctx.side,
      entry_price: ctx.entryPrice,
      mark_price: ctx.markPrice,
      liquidation_price: ctx.liqPrice,
      daily_move_stdev_pct: ctx.dailyStdevPct,
    };
    const res = await this.llm.complete({
      purpose: 'thesis_draft',
      tier: 'fast',
      system: DRAFT_SYSTEM,
      user: `Position facts (JSON): ${JSON.stringify(facts)}\n\nThe trader wrote:\n"""${ctx.text}"""`,
      maxTokens: 700,
      timeoutMs: 8000,
      fixtureKey: 'thesis_draft',
      userId: ctx.userId ?? null,
    });
    if (!res) return { ...fallback, notes: [...fallback.notes] };
    try {
      const json = res.text.slice(res.text.indexOf('{'), res.text.lastIndexOf('}') + 1);
      const parsed = LlmDraftSchema.parse(JSON.parse(json));
      const invalidations: SuggestedInvalidation[] = [];
      for (const i of parsed.invalidations) {
        const v = InvalidationInputSchema.safeParse({ type: i.type, params: i.params });
        if (!v.success) continue;
        if (v.data.type === 'price_level') {
          const wrongSide = ctx.side === 'long' ? v.data.params.price >= ctx.entryPrice : v.data.params.price <= ctx.entryPrice;
          const pastLiq = ctx.liqPrice !== null && (ctx.side === 'long' ? v.data.params.price <= ctx.liqPrice : v.data.params.price >= ctx.liqPrice);
          if (wrongSide || pastLiq) continue;
        }
        invalidations.push({ type: v.data.type, params: v.data.params as Record<string, unknown>, origin: i.origin ?? 'suggested', why: i.why ?? '' });
      }
      const text = [...invalidations.map((i) => i.why), ...parsed.notes].join(' ');
      if (!checkAdvice(text).ok) throw new Error('advice language');
      return {
        reasoning: ctx.text.trim(),
        horizon: parsed.horizon_days ? { days: parsed.horizon_days } : null,
        target: parsed.target ?? null,
        invalidations,
        notes: parsed.notes,
        drafter: `llm:${res.model}`,
      };
    } catch (err) {
      this.log(`agent: model thesis draft unusable (${(err as Error).message}); rule-based draft used`);
      return fallback;
    }
  }
}
