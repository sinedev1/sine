/**
 * The agent across the app, as plain figures: the overview for the home screen, "since you last
 * looked" and plan status on a position's screen, and the order preview. Every number is computed
 * in code (agent/insights.ts) and every sentence is a template: no model call on these routes.
 * Every payload carries as_of, the time the figures were read.
 */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { InsightService } from '../agent/insight-service.js';
import { previewOrder } from '../agent/insights.js';
import { OrderRejectedError } from '../perps/types.js';
import { authErrors, errorResponse, security } from './schemas.js';
import { requireUser, type UserRouteDeps } from './user-routes.js';

export interface InsightRouteDeps extends UserRouteDeps {
  insights: InsightService;
}

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ description, content: { 'application/json': { schema } } });
const IdParam = z.object({ id: z.string().openapi({ param: { name: 'id', in: 'path' }, description: 'A practice position id (uuid) or a live Phoenix id like phoenix:0:SOL' }) });
const RevealQuery = z.object({ reveal: z.enum(['true', 'false', '1', '0']).optional() });
const SideEnum = z.enum(['long', 'short']);

// ---------------------------------------------------------------- schemas

const OverviewActionSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('open_market'), symbol: z.string(), label: z.string() }),
    z.object({ type: z.literal('ask'), prompt: z.string().openapi({ description: 'A question to send to the agent chat' }), label: z.string() }),
  ])
  .nullable()
  .openapi('OverviewAction');

export const OverviewSchema = z
  .object({
    as_of: z.string(),
    quiet: z.boolean().openapi({ description: 'true: nothing material; items is []' }),
    headline: z.string().openapi({ example: "Here's what matters to you." }),
    items: z
      .array(
        z
          .object({
            id: z.string(),
            kind: z.enum(['position_risk', 'plan', 'watch', 'exposure', 'funding', 'pattern']),
            tone: z.enum(['calm', 'notice', 'warn']),
            title: z.string().openapi({ example: 'Position risk' }),
            body: z.string().openapi({ description: 'One or two sentences with the numbers' }),
            action: OverviewActionSchema,
          })
          .openapi('OverviewItem'),
      )
      .max(3)
      .openapi({ description: 'At most 3, most important first' }),
    watching: z
      .array(
        z
          .object({ id: z.string(), title: z.string(), detail: z.string(), market: z.string().nullable(), position_id: z.string().nullable() })
          .openapi('WatchEntry'),
      )
      .openapi({ description: 'Everything the agent monitors for you: your plans\' conditions, the alerts switched on in settings, your own rules' }),
  })
  .openapi('AgentOverview');

export const PositionChangesSchema = z
  .object({
    as_of: z.string(),
    since: z.string().nullable().openapi({ description: 'When you last looked; null on a first look (rows is [])' }),
    changed: z.boolean().openapi({ description: 'false: nothing significant has changed (thresholds decided in code)' }),
    rows: z.array(
      z
        .object({
          key: z.enum(['mark', 'pnl', 'liq_distance', 'funding']),
          label: z.string(),
          before: z.string().openapi({ description: 'Already formatted' }),
          after: z.string(),
          direction: z.enum(['better', 'worse', 'flat']).openapi({ description: 'For this position (a price fall is better for a short)' }),
          pnl: z.boolean().optional().openapi({ description: 'A profit or loss figure: hide while the trader hides P&L (left out by the server when hidden)' }),
        })
        .openapi('PositionChangeRow'),
    ),
    summary: z.string().openapi({ description: 'One or two template sentences' }),
    plan: z.array(
      z
        .object({
          label: z.string().openapi({ example: 'Price at or below $180.00' }),
          status: z.enum(['met', 'not_met', 'mixed', 'pending', 'manual']).openapi({ description: 'mixed: reached earlier, not now. manual: in your words, not checked automatically' }),
          detail: z.string().openapi({ example: '19 hours remaining' }),
        })
        .openapi('PlanConditionStatus'),
    ).openapi({ description: 'One per recorded condition of the plan, then the target and the horizon when set; [] without a plan' }),
  })
  .openapi('PositionChanges');

const PreviewRequestSchema = z
  .object({
    market: z.string().openapi({ example: 'SOL' }),
    side: SideEnum,
    margin_usd: z.number().positive().openapi({ example: 100 }),
    leverage: z.number().positive().openapi({ example: 10 }),
  })
  .openapi('OrderPreviewRequest');

export const PreviewSchema = z
  .object({
    as_of: z.string(),
    notional_usd: z.number(),
    liq_move_pct: z.number().nullable().openapi({ description: 'Adverse price move from the fill that reaches liquidation, percent; null when it cannot be liquidated' }),
    scenarios: z
      .array(
        z.object({
          move_pct: z.number().openapi({ description: 'Price move in the position\'s favour (+) or against it (−): −5, −2, −1, 1, 2, 5' }),
          pnl_usd: z.number().openapi({ description: 'Before fees and funding. Past liquidation: minus the margin' }),
          roe_pct: z.number().openapi({ description: 'pnl_usd as percent of margin' }),
          beyond_liquidation: z.boolean(),
        }),
      )
      .openapi({ description: 'Estimates from the quote, before fees and funding' }),
    sentence: z.string().openapi({ example: 'At 10× a 1% move against you is about 10% of your margin, before fees and funding.' }),
    account: z.object({
      exposure_before_usd: z.number().openapi({ description: 'Open exposure on the same side now' }),
      exposure_after_usd: z.number(),
      free_collateral_after_usd: z.number().nullable().openapi({ description: 'Practice: cash left after margin and the opening fee. null on the live venue (cross margin: not estimated)' }),
      line: z.string().nullable().openapi({ description: 'null with no other open positions' }),
    }),
    reminders: z
      .array(z.object({ id: z.enum(['max_leverage', 'max_margin', 'max_daily_loss']), text: z.string() }))
      .openapi({ description: 'Only your own rules (settings.rules) this order would cross; never blocks anything. [] when none or the agent is off' }),
  })
  .openapi('OrderPreview');

// ---------------------------------------------------------------- routes

export function registerInsightRoutes(app: OpenAPIHono<any>, deps: InsightRouteDeps) {
  const isPaper = deps.execution.id === 'paper';

  app.openapi(
    createRoute({
      method: 'get',
      path: '/agent/overview',
      tags: ['Agent'],
      summary: 'What matters now, in at most three items, and everything the agent watches for you',
      description:
        'Built in code from your positions, plans, settings and trade history; no model call. quiet: true with items [] and the headline "Nothing significant has changed." when nothing is material. Items: position_risk (liquidation distance inside your alert level, or much closer than when you last looked), plan (a line, target or horizon newly met since you last looked at the position), funding (a position pays a lot or unusually high funding), exposure (open exposure all on one side or mostly in one coin), pattern (a count from your own history, only with enough trades), watch (a watch you set that fired in the last 24 hours and still holds; tone notice).',
      security,
      responses: { 200: json(OverviewSchema, 'Overview'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(await deps.insights.overview(user.id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/positions/{id}/changes',
      tags: ['Agent'],
      summary: 'What changed in a position since you last looked, and the status of each part of its plan',
      description:
        'Compares the position now with the snapshot stored by POST /positions/{id}/seen. Reading does not move that baseline. Thresholds (price 0.5% or 5% of margin, P&L 5% of margin, liquidation distance 1 point or crossing an alert level, funding changing sign or by half) are decided in code. The P&L row is left out while P&L is hidden (?reveal=true shows it for this call).',
      security,
      request: { params: IdParam, query: RevealQuery },
      responses: { 200: json(PositionChangesSchema, 'Changes'), 404: errorResponse('Position not found or not open'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const { id } = c.req.valid('param');
      const q = c.req.valid('query');
      return c.json(await deps.insights.changes(user.id, id, { reveal: q.reveal === 'true' || q.reveal === '1' }), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/positions/{id}/seen',
      tags: ['Agent'],
      summary: "Store the position's figures now as the baseline for \"since you last looked\"",
      description: 'Call when the trader leaves the position\'s market screen. No body.',
      security,
      request: { params: IdParam },
      responses: { 204: { description: 'Stored' }, 404: errorResponse('Position not found or not open'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      await deps.insights.markSeen(user.id, c.req.valid('param').id);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/orders/preview',
      tags: ['Trading'],
      summary: 'What an order would mean before you place it: scenario table, distance to liquidation, effect on the account, your own rules',
      description:
        'Read-only, builds nothing. Uses the same quote as POST /orders/quote. Scenarios are price moves of −5, −2, −1, 1, 2 and 5 percent in the position\'s favour or against it, before fees and funding. reminders lists only the rules you set yourself (settings.rules) that this order would cross; it never blocks.',
      security,
      request: { body: { content: { 'application/json': { schema: PreviewRequestSchema } }, required: true } },
      responses: { 200: json(PreviewSchema, 'Preview'), 400: errorResponse('Order rejected (code says why)'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const b = c.req.valid('json');
      const now = deps.now();
      const quote = (await deps.execution.quoteOrder({ wallet: user.wallet, market: b.market, side: b.side, collateralUsd: b.margin_usd, leverage: b.leverage })) as Awaited<
        ReturnType<typeof deps.execution.quoteOrder>
      > & { markPrice?: number };
      if (!(quote.notionalUsd > 0)) throw new OrderRejectedError('invalid_request', 'The order has no size');
      const [held, settings, realized, free] = await Promise.all([
        deps.insights.openPositions(user.id),
        deps.insights.settings(user.id),
        deps.insights.realized24h(user.id),
        isPaper ? deps.paper.accountFor(user.id).then((a) => a.freeCollateralUsd) : Promise.resolve(null),
      ]);
      const p = previewOrder({
        market: quote.market,
        side: b.side,
        margin_usd: b.margin_usd,
        leverage: b.leverage,
        notional_usd: quote.notionalUsd,
        est_fill_price: quote.estFillPrice,
        liq_price: quote.liqPrice,
        fee_usd: quote.feesUsd,
        open: held.map((h) => ({ market: h.pos.market, side: h.pos.side, notional_usd: Math.abs(h.pos.notionalUsd ?? h.pos.size * (h.pos.markPrice ?? h.pos.entryPrice)) })),
        free_collateral_usd: free,
        rules: settings.rules,
        realized_24h_usd: realized,
        agent_enabled: settings.agent_enabled,
      });
      return c.json({ as_of: now.toISOString(), ...p }, 200);
    },
  );
}
