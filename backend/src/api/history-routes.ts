/**
 * Wave 3 routes: how you trade (fingerprint), a position's replay, notable markets, the daily brief
 * and the trader's watches. Plain code and templates; the one model call is in POST /watches/draft
 * (text to a structured rule, validated by the rule-based parser, never saved by that call).
 * Every payload with figures carries as_of.
 */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { HistoryService } from '../agent/history-service.js';
import type { WatchService } from '../agent/watch-service.js';
import { WATCH_METRICS, WATCH_TEXT_MAX } from '../agent/watches.js';
import { OrderRejectedError } from '../perps/types.js';
import { authErrors, errorResponse, security } from './schemas.js';
import { requireUser, type UserRouteDeps } from './user-routes.js';

export interface HistoryRouteDeps extends UserRouteDeps {
  history: HistoryService;
  watches: WatchService;
}

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ description, content: { 'application/json': { schema } } });
const body = <T extends z.ZodTypeAny>(schema: T) => ({ body: { content: { 'application/json': { schema } }, required: true } });
const RevealQuery = z.object({ reveal: z.enum(['true', 'false', '1', '0']).optional() });
const isReveal = (q: { reveal?: string }) => q.reveal === 'true' || q.reveal === '1';
const PositionIdParam = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' }, description: 'An open position by the id the app knows (uuid, or phoenix:0:SOL), or a closed one by row uuid' }),
});
const WatchIdParam = z.object({ id: z.string().openapi({ param: { name: 'id', in: 'path' } }) });

// ---------------------------------------------------------------- schemas

export const FingerprintSchema = z
  .object({
    as_of: z.string(),
    period_days: z.number(),
    trades: z.number().openapi({ description: 'Closed trades in the period, both accounts' }),
    enough: z.boolean().openapi({ description: 'At least 8 closed trades with a known result; false: stats and patterns are [] ("Not enough trades yet")' }),
    stats: z.array(
      z
        .object({
          key: z.enum(['avg_hold', 'median_leverage', 'top_market', 'plan_share', 'avg_win', 'avg_loss', 'fees_total', 'funding_total']),
          label: z.string(),
          value: z.string().openapi({ description: 'Formatted' }),
          pnl: z.boolean().optional().openapi({ description: 'A money row; left out while P&L is hidden' }),
        })
        .openapi('FingerprintStat'),
    ),
    patterns: z
      .array(
        z
          .object({
            id: z.string(),
            text: z.string().openapi({ example: 'You held losing trades 2.1× longer than winning ones.' }),
            sample: z.string().openapi({ example: '31 trades, 90 days' }),
          })
          .openapi('FingerprintPattern'),
      )
      .max(4),
    hidden: z.boolean().openapi({ description: 'Money rows withheld by hide_pnl (?reveal=true shows them)' }),
  })
  .openapi('Fingerprint');

export const ReplaySchema = z
  .object({
    as_of: z.string(),
    market: z.string(),
    side: z.enum(['long', 'short']),
    interval: z.enum(['1m', '5m', '15m', '1h', '4h', '1d']),
    candles: z.array(z.object({ t: z.string(), o: z.number(), h: z.number(), l: z.number(), c: z.number() })).openapi({ description: 'A little before the open to a little after the close (or now). [] when the candle source is unavailable' }),
    markers: z.array(
      z.object({
        at: z.string(),
        price: z.number().nullable(),
        kind: z.enum(['opened', 'added', 'reduced', 'alert', 'plan_changed', 'closed']),
        title: z.string(),
      }),
    ),
    lines: z.array(z.object({ label: z.string().openapi({ example: 'Entry' }), price: z.number() })).openapi({ description: 'Entry, your plan lines and target, liquidation when known' }),
    facts: z.array(z.object({ label: z.string(), value: z.string(), pnl: z.boolean().optional() })).openapi({
      description: 'Best and worst point while open (price and what it meant in dollars; a percent from entry while P&L is hidden), funding paid, how each part of the plan read at the close',
    }),
  })
  .openapi('PositionReplay');

export const NotableSchema = z
  .object({
    as_of: z.string(),
    items: z
      .array(
        z
          .object({
            symbol: z.string(),
            tag: z.enum(['Funding', 'Market structure', 'Volatility', 'Your position']),
            title: z.string(),
            body: z.string(),
            held: z.boolean(),
          })
          .openapi('NotableMarket'),
      )
      .max(4)
      .openapi({ description: 'At most 4, held markets first; at most 2 with the tag Volatility about markets you do not hold' }),
    note: z.string().openapi({ example: 'Selected for relevance, not predicted returns.' }),
  })
  .openapi('NotableMarkets');

export const BriefSchema = z
  .object({
    as_of: z.string(),
    since: z.string().nullable().openapi({ description: 'When the app was last opened (POST /agent/brief/seen); null on the first open' }),
    show: z.boolean().openapi({ description: 'false: opened within the last 4 hours, first open, or nothing to say' }),
    greeting: z.string().openapi({ example: 'Good morning.' }),
    account: z.object({ value_usd: z.number().nullable(), change_usd: z.number().nullable() }).nullable().openapi({ description: 'Practice account value; null on the live server or while all money is hidden' }),
    sections: z
      .array(z.object({ key: z.enum(['positions', 'market', 'costs', 'plan', 'watch']), title: z.string(), body: z.string() }).openapi('BriefSection'))
      .openapi({ description: 'Only sections with something true. Quiet: one positions section "Nothing significant has changed." (with show false)' }),
    hidden: z.boolean(),
  })
  .openapi('DailyBrief');

export const WatchRuleSchema = z
  .object({
    metric: z.enum(WATCH_METRICS),
    market: z.string().nullable(),
    position_id: z.string().nullable(),
    op: z.enum(['above', 'below']),
    value: z.number(),
    window: z.string().nullable().openapi({ description: '30d (funding percentile), 1h or 24h (open interest change), else null' }),
    unit: z.string().openapi({ description: 'funding: percentile or %/h; liq_distance and open_interest_change: %; price: usd; holding_cost: usd/day; plan_condition: lines' }),
  })
  .openapi('WatchRule');

export const WatchDraftSchema = z
  .object({
    text: z.string(),
    summary: z.string().openapi({ example: 'SOL funding above the top 10% of its last 30 days' }),
    rule: WatchRuleSchema,
  })
  .openapi('WatchDraft');

export const WatchSchema = WatchDraftSchema.extend({
  id: z.string(),
  paused: z.boolean(),
  created_at: z.string(),
  last_fired_at: z.string().nullable(),
}).openapi('Watch');

// ---------------------------------------------------------------- routes

export function registerHistoryRoutes(app: OpenAPIHono<any>, deps: HistoryRouteDeps) {
  app.openapi(
    createRoute({
      method: 'get',
      path: '/agent/fingerprint',
      tags: ['Agent'],
      summary: 'How you trade: a few figures and patterns from your closed trades',
      description: 'Plain code over the trade record (practice and live). Under 8 closed trades with a known result: enough false, no figures. Every pattern carries its sample and period. No model call.',
      security,
      request: { query: RevealQuery.extend({ days: z.coerce.number().int().min(7).max(365).optional().openapi({ example: 90 }) }) },
      responses: { 200: json(FingerprintSchema, 'Fingerprint'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const q = c.req.valid('query');
      return c.json(await deps.history.fingerprint(user.id, { days: q.days, reveal: isReveal(q) }), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/positions/{id}/replay',
      tags: ['Record'],
      summary: "A position over the market's candles, with its events, lines and a few facts",
      description: 'Open or closed, practice or live. No model call.',
      security,
      request: { params: PositionIdParam, query: RevealQuery },
      responses: { 200: json(ReplaySchema, 'Replay'), 404: errorResponse('Position not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const r = await deps.history.replay(user.id, c.req.valid('param').id, { reveal: isReveal(c.req.valid('query')) });
      if (!r) throw new OrderRejectedError('not_found', 'Position not found');
      return c.json(r, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/markets/notable',
      tags: ['Markets'],
      summary: 'Markets where something measurably unusual is happening',
      description:
        'Rules in code: funding at the edge of its own 30-day range (95th percentile or 5th), open interest up or down 10% in 24 hours while price moved under 1.5%, a 24-hour move of 2.5 typical daily moves or more, and your own position inside your liquidation alert level. One item per market, your markets first, at most 6. An empty list is a valid answer. Never a prediction.',
      security,
      responses: { 200: json(NotableSchema, 'Notable markets'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(await deps.history.notable(user.id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/agent/brief',
      tags: ['Agent'],
      summary: 'What changed since you last opened the app',
      description: 'Compares now with the figures stored by POST /agent/brief/seen. Reading does not move that baseline. No model call.',
      security,
      request: { query: RevealQuery.extend({ tz_offset_min: z.coerce.number().int().min(-840).max(840).optional().openapi({ description: 'Minutes east of UTC (UTC+1 is 60), for the greeting' }) }) },
      responses: { 200: json(BriefSchema, 'Brief'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const q = c.req.valid('query');
      return c.json(await deps.history.brief(user.id, { tzOffsetMin: q.tz_offset_min, reveal: isReveal(q) }), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/agent/brief/seen',
      tags: ['Agent'],
      summary: 'Store this open as the baseline for the next brief',
      security,
      responses: { 204: { description: 'Stored' }, ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      await deps.history.briefSeen(user.id);
      return c.body(null, 204);
    },
  );

  // ---------------------------------------------------------------- watches

  app.openapi(
    createRoute({
      method: 'post',
      path: '/watches/draft',
      tags: ['Agent'],
      summary: 'What sine understood from your words: a watch to confirm (never saved here)',
      description:
        'The one place a model may be called: text to a structured rule through a strict tool. The rule-based parser is the fallback and wins when both understood but disagree; every rule is validated (listed markets, your open positions, values in range) and the summary is built from the rule. understood false: note says what can be watched.',
      security,
      request: body(z.object({ text: z.string().min(1).max(WATCH_TEXT_MAX * 2) }).openapi('WatchDraftRequest')),
      responses: {
        200: json(z.object({ understood: z.boolean(), watch: WatchDraftSchema.nullable(), note: z.string().nullable() }).openapi('WatchDraftResult'), 'Draft'),
        ...authErrors,
      },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(await deps.watches.draft(user.id, c.req.valid('json').text), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/watches',
      tags: ['Agent'],
      summary: 'Save a watch you confirmed',
      description: 'The rule is validated again and the summary rebuilt from it. At most 20 watches.',
      security,
      request: body(z.object({ text: z.string().min(1).max(WATCH_TEXT_MAX * 2), rule: WatchRuleSchema, summary: z.string().optional() }).openapi('WatchCreateRequest')),
      responses: { 200: json(WatchSchema, 'Saved'), 400: errorResponse('invalid_rule or watch_limit'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(await deps.watches.create(user.id, c.req.valid('json')), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/watches',
      tags: ['Agent'],
      summary: 'Your watches, oldest first',
      security,
      responses: { 200: json(z.object({ watches: z.array(WatchSchema) }), 'Watches'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json({ watches: await deps.watches.list(user.id) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/watches/{id}',
      tags: ['Agent'],
      summary: 'Pause or resume a watch',
      security,
      request: { params: WatchIdParam, ...body(z.object({ paused: z.boolean() }).openapi('WatchUpdateRequest')) },
      responses: { 200: json(WatchSchema, 'Updated'), 404: errorResponse('Watch not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const w = await deps.watches.setPaused(user.id, c.req.valid('param').id, c.req.valid('json').paused);
      if (!w) throw new OrderRejectedError('not_found', 'Watch not found');
      return c.json(w, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/watches/{id}',
      tags: ['Agent'],
      summary: 'Remove a watch',
      security,
      request: { params: WatchIdParam },
      responses: { 204: { description: 'Removed' }, 404: errorResponse('Watch not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      if (!(await deps.watches.remove(user.id, c.req.valid('param').id))) throw new OrderRejectedError('not_found', 'Watch not found');
      return c.body(null, 204);
    },
  );
}
