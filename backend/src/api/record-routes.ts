/**
 * The trade record as routes: playbooks (the trader's named setups), tagging a position with one,
 * results per playbook, the debrief of a closed position, and the one-tap reason for closing.
 * Plain code and templates: no model call on these routes. Every payload with figures carries as_of.
 */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { saveCloseReason, CLOSE_REASON_MAX } from '../agent/checkin.js';
import type { InsightService } from '../agent/insight-service.js';
import { isVenueId } from '../agent/venue.js';
import { OrderRejectedError } from '../perps/types.js';
import { PlaybookInputSchema, PlaybookSchema } from '../record/playbooks.js';
import { authErrors, errorResponse, security } from './schemas.js';
import { requireUser, type UserRouteDeps } from './user-routes.js';

export interface RecordRouteDeps extends UserRouteDeps {
  insights: InsightService;
}

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ description, content: { 'application/json': { schema } } });
const body = <T extends z.ZodTypeAny>(schema: T) => ({ body: { content: { 'application/json': { schema } }, required: true } });
const IdParam = z.object({ id: z.string().openapi({ param: { name: 'id', in: 'path' } }) });
const PositionIdParam = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' }, description: 'A position id: uuid (practice, or a closed live trade), or a live Phoenix id like phoenix:0:SOL for an open one' }),
});
const RevealQuery = z.object({ reveal: z.enum(['true', 'false', '1', '0']).optional() });
const isReveal = (q: { reveal?: string }) => q.reveal === 'true' || q.reveal === '1';
const Quality = z.enum(['exact', 'estimate', 'unknown']);
const nnum = z.number().nullable();

export const PlaybookResultsSchema = z
  .object({
    as_of: z.string(),
    period_days: z.number().nullable().openapi({ description: 'null: all time' }),
    rows: z.array(
      z
        .object({
          playbook_id: z.string().nullable().openapi({ description: 'null for "Own plan" (a written plan without a playbook) and "No plan"' }),
          name: z.string(),
          trades: z.number(),
          wins: z.number().nullable().openapi({ description: 'null under 5 trades with a known result' }),
          win_rate_pct: z.number().nullable().openapi({ description: 'null under 5 trades with a known result' }),
          net_usd: nnum.openapi({ description: 'Sum of known results (net when known, else the estimate); null when none is known or P&L is hidden' }),
          avg_hold_hours: nnum,
          estimated: z.boolean().openapi({ description: 'Some result in this row is an estimate' }),
        })
        .openapi('PlaybookResultRow'),
    ),
    note: z.string().openapi({ example: 'Past results, not a prediction.' }),
    hidden: z.boolean().openapi({ description: 'true when net_usd is withheld by the hide_pnl setting (?reveal=true shows it)' }),
  })
  .openapi('PlaybookResults');

export const DebriefSchema = z
  .object({
    as_of: z.string(),
    position_id: z.string().openapi({ description: 'The closed position (row uuid)' }),
    market: z.string(),
    side: z.enum(['long', 'short']),
    leverage: nnum.openapi({ description: 'Highest leverage while open; null when not known (imported live trades)' }),
    net_usd: nnum.openapi({ description: 'After fees and funding. With result_quality estimate: the estimated price result (fees and funding unknown)' }),
    gross_usd: nnum.openapi({ description: 'Price result before fees and funding' }),
    fees_usd: nnum,
    funding_usd: nnum.openapi({ description: 'Paid (negative = received)' }),
    result_quality: Quality,
    held: z.string().openapi({ example: '6h 24m' }),
    entry_price: z.number(),
    exit_price: nnum,
    plan: z.object({ text: z.string(), playbook: z.string().nullable() }).nullable(),
    what_happened: z.string().nullable().openapi({ description: 'Template sentence comparing the plan and the close; null without a plan' }),
    process: z.array(z.object({ label: z.string(), kept: z.boolean().nullable() })).openapi({ description: 'Observable facts against your own rules, playbook and plan. No score. [] when nothing was recorded' }),
    reason: z.string().nullable().openapi({ description: 'Your one-tap reason for closing, if you gave one' }),
    events: z.array(
      z
        .object({
          at: z.string(),
          kind: z.enum(['opened', 'added', 'reduced', 'alert', 'plan_changed', 'closed']),
          title: z.string(),
          detail: z.string().nullable(),
          price: nnum,
        })
        .openapi('PositionStoryEvent'),
    ),
    hidden: z.boolean().openapi({ description: 'true when money figures are withheld by the hide_pnl setting (?reveal=true shows them)' }),
  })
  .openapi('Debrief');

export function registerRecordRoutes(app: OpenAPIHono<any>, deps: RecordRouteDeps) {
  /** The positions row of a position the user owns: an open one by the id the app knows, or a closed one by uuid. */
  async function rowOf(userId: string, id: string): Promise<string> {
    const held = await deps.insights.findPosition(userId, id).catch(() => null);
    if (held) return held.rowId;
    if (!isVenueId(id)) {
      const rec = await deps.record.record(userId, id);
      if (rec) return rec.id;
    }
    throw new OrderRejectedError('not_found', 'Position not found');
  }

  app.openapi(
    createRoute({
      method: 'get',
      path: '/playbooks',
      tags: ['Record'],
      summary: 'Your playbooks (archived ones left out)',
      security,
      responses: { 200: json(z.object({ playbooks: z.array(PlaybookSchema) }), 'Playbooks'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json({ playbooks: await deps.record.playbooks(user.id) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/playbooks',
      tags: ['Record'],
      summary: 'Create a playbook',
      description:
        'wrong_if uses the typed conditions of a plan, plus move_against (percent against the entry), which becomes a price line for each position tagged with it.',
      security,
      request: body(PlaybookInputSchema),
      responses: { 200: json(PlaybookSchema, 'Created'), 400: errorResponse('Invalid playbook'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(await deps.record.createPlaybook(user.id, c.req.valid('json')), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/playbooks/{id}',
      tags: ['Record'],
      summary: 'Replace a playbook',
      description: 'Plans already saved from it on positions are not changed.',
      security,
      request: { params: IdParam, ...body(PlaybookInputSchema) },
      responses: { 200: json(PlaybookSchema, 'Updated'), 404: errorResponse('Not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const p = await deps.record.updatePlaybook(user.id, c.req.valid('param').id, c.req.valid('json'));
      if (!p) throw new OrderRejectedError('not_found', 'Playbook not found');
      return c.json(p, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/playbooks/{id}',
      tags: ['Record'],
      summary: 'Delete a playbook (archived instead when trades are tagged with it)',
      security,
      request: { params: IdParam },
      responses: { 200: json(z.object({ result: z.enum(['deleted', 'archived']) }), 'Done'), 404: errorResponse('Not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const r = await deps.record.deletePlaybook(user.id, c.req.valid('param').id);
      if (!r) throw new OrderRejectedError('not_found', 'Playbook not found');
      return c.json({ result: r }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/playbooks/results',
      tags: ['Record'],
      summary: 'Results of your closed trades per playbook, then "Own plan" and "No plan"',
      description:
        'Every closed trade, practice and live. A live result is exact once the venue\'s position history is imported, an estimate before that (estimated: true). wins and win_rate_pct stay null under 5 trades with a known result. No model call.',
      security,
      request: {
        query: z.object({
          days: z.coerce.number().int().min(1).max(3650).optional().openapi({ param: { name: 'days', in: 'query' }, description: 'Trades closed in the last N days; all time when absent' }),
          reveal: z.enum(['true', 'false', '1', '0']).optional(),
        }),
      },
      responses: { 200: json(PlaybookResultsSchema, 'Results'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const q = c.req.valid('query');
      await deps.record.refresh(user.id, { waitMs: 3000 });
      return c.json(await deps.record.results(user.id, q.days ?? null, { reveal: isReveal(q) }), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/positions/{id}/playbook',
      tags: ['Record'],
      summary: 'Tag a position with a playbook, or untag it with null',
      description: 'When the position has no plan yet, a plan built from the playbook for this position\'s entry price is saved too (plan_saved: true).',
      security,
      request: { params: PositionIdParam, ...body(z.object({ playbook_id: z.string().nullable() })) },
      responses: {
        200: json(z.object({ position_id: z.string(), playbook_id: z.string().nullable(), plan_saved: z.boolean() }), 'Tagged'),
        404: errorResponse('Position or playbook not found'),
        ...authErrors,
      },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const { id } = c.req.valid('param');
      const row = await rowOf(user.id, id);
      const r = await deps.record.tag(user.id, row, c.req.valid('json').playbook_id);
      return c.json({ position_id: id, ...r }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/positions/{id}/debrief',
      tags: ['Record'],
      summary: 'The debrief of a closed position: result, the plan against the close, observable process facts, and its story as events',
      description:
        'For a closed position (row uuid, as listed by GET /positions?status=closed). For an open position (its usual id) the story so far: events and plan, result_quality unknown, money null, what_happened null, process []. Figures from the trade record; sentences are templates; no model call. Money follows hide_pnl (?reveal=true shows it for this call).',
      security,
      request: { params: PositionIdParam, query: RevealQuery },
      responses: { 200: json(DebriefSchema, 'Debrief'), 404: errorResponse('Not found or still open'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const id = c.req.valid('param').id;
      const reveal = isReveal(c.req.valid('query'));
      let d = isVenueId(id) ? null : await deps.record.debrief(user.id, id, { reveal });
      // An open position (practice uuid or live phoenix:0:SOL): its story so far.
      if (!d) {
        const held = await deps.insights.findPosition(user.id, id).catch(() => null);
        if (held) d = await deps.record.debrief(user.id, held.rowId, { reveal, openToo: true });
      }
      if (!d) throw new OrderRejectedError('not_found', 'Position not found');
      return c.json(d, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/positions/{id}/close-reason',
      tags: ['Record'],
      summary: 'Keep your one-tap reason for closing (shown in the debrief)',
      description: 'Also accepted as `reason` on POST /tx/confirm. Use this for a close made elsewhere, or to change it. null or blank clears it.',
      security,
      request: { params: PositionIdParam, ...body(z.object({ reason: z.string().max(CLOSE_REASON_MAX).nullable() })) },
      responses: { 204: { description: 'Stored' }, 404: errorResponse('Position not found'), ...authErrors },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      const row = await rowOf(user.id, c.req.valid('param').id);
      await saveCloseReason(db, row, c.req.valid('json').reason);
      return c.body(null, 204);
    },
  );
}
