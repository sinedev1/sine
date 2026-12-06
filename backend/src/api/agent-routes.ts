/**
 * Agent routes (milestone 3): the agent feed and dismiss, the close check-in, recap digests and
 * the dev-only demo scenario. None of these touch a trade: the check-in is a separate call from
 * close/build and the close never waits for it.
 */
import { WatchDraftSchema } from './history-routes.js';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { ChatService } from '../agent/chat.js';
import { CalcRequestSchema, CalcResultSchema, type CalcService } from '../agent/calc-service.js';
import { MemoryItemSchema, MemorySchema, NOTE_MAX, type MemoryService } from '../agent/memory.js';
import { InvalidationInputSchema } from '../agent/thesis.js';
import type { CheckinService } from '../agent/checkin.js';
import type { DigestService } from '../agent/digest.js';
import type { Llm } from '../agent/llm.js';
import type { AgentMessenger } from '../agent/messages.js';
import { loadSettings } from '../agent/settings.js';
import type { MarketService } from '../market/service.js';
import { findAsset } from '../market/assets.js';
import { CANDLE_INTERVALS } from '../market/dto.js';
import { HTTPException } from 'hono/http-exception';
import { demoAllowed } from '../config.js';
import { AdapterNotEnabledError, OrderRejectedError } from '../perps/types.js';
import { DEMO_SCENARIOS, recordedDip, type DemoOverlayFeed } from '../sim/demo.js';
import { isVenueId } from '../agent/venue.js';
import { authErrors, errorResponse, security } from './schemas.js';
import { requireUser, type UserRouteDeps } from './user-routes.js';

export interface AgentRouteDeps extends UserRouteDeps {
  market: MarketService;
  llm: Llm;
  messenger: AgentMessenger;
  checkins: CheckinService;
  digests: DigestService;
  chat: ChatService;
  calc: CalcService;
  memory: MemoryService;
  demoFeed: DemoOverlayFeed;
  config: { demoEnabled: boolean; demoWallets: string[]; demoOpen: boolean; adminToken?: string; authRatePerMinute?: number };
}

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ description, content: { 'application/json': { schema } } });
const IdParam = z.object({ id: z.string().openapi({ param: { name: 'id', in: 'path' } }) });
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export const AgentMessageSchema = z
  .object({
    id: z.string(),
    kind: z.string().openapi({ description: 'Trigger kind (abnormal_move, liq_distance, invalidation_hit, ...) or close_checkin' }),
    type: z.enum(['alert', 'checkin']),
    title: z.string(),
    severity: z.string().nullable(),
    position_id: z.string().nullable(),
    trigger_id: z.string().nullable(),
    body: z.string().openapi({ description: 'Two to four sentences. Information, not advice.' }),
    generator: z.enum(['llm', 'template']).openapi({ description: 'llm: written by Claude; template: built from stored data (no key, offline, slow or rejected)' }),
    model: z.string().nullable(),
    notified: z.boolean().openapi({ description: 'Whether the trigger behind it notified (push). The feed shows every message.' }),
    notify_reason: z.string().nullable(),
    created_at: z.string(),
    delivered_at: z.string().nullable(),
    dismissed_at: z.string().nullable(),
    user_action: z.string().nullable(),
    card: z.record(z.string(), z.any()).nullable(),
    evidence: z.record(z.string(), z.any()).openapi({ description: 'The data the message relied on: trigger snapshot, every tool call and result, model and tokens' }),
  })
  .openapi('AgentMessage');

const SideEnum = z.enum(['long', 'short']);

export const ChatCardSchema = z
  .discriminatedUnion('type', [
    z
      .object({
        type: z.literal('market'),
        symbol: z.string().openapi({ example: 'SOL' }),
        name: z.string().openapi({ example: 'Solana' }),
        price_usd: z.number().nullable(),
        change_24h_pct: z.number().nullable(),
        funding_rate_pct: z.number().nullable().openapi({ description: 'Funding, percent per hour (positive: longs pay shorts)' }),
      })
      .openapi('ChatMarketCard'),
    z
      .object({
        type: z.literal('position'),
        position_id: z.string(),
        market: z.string(),
        side: SideEnum,
        leverage: z.number(),
        move_since_entry_pct: z.number().nullable().openapi({ description: 'Price move since entry, percent (not profit or loss)' }),
        liquidation_distance_pct: z.number().nullable().openapi({ description: 'How far the price can move against the position before liquidation, percent' }),
      })
      .openapi('ChatPositionCard'),
    z
      .object({
        type: z.literal('facts'),
        kind: z.enum(['position', 'scenario', 'funding']),
        title: z.string().openapi({ example: 'Your live SOL long' }),
        position_id: z.string().nullable().openapi({ description: 'The position the figures are about; null for a hypothetical position' }),
        market: z.string(),
        side: SideEnum.nullable(),
        rows: z.array(
          z
            .object({
              label: z.string().openapi({ example: 'From liquidation' }),
              value: z.string().openapi({ example: '2.3%' }),
              sub: z.string().nullable().optional().openapi({ example: 'Long · 25×' }),
              tone: z.enum(['gain', 'loss', 'risk']).nullable().optional(),
              pnl: z.boolean().optional().openapi({ description: 'A profit, loss or money result: leave it out while the trader hides P&L' }),
            })
            .openapi('ChatFactRow'),
        ),
        warning: z.string().nullable().openapi({ description: 'For example: the scenario crosses the liquidation price' }),
        note: z.string().nullable().openapi({ example: 'Estimate. Excludes fees and funding.' }),
        as_of: z.string().openapi({ description: 'When the figures were read (ISO). A snapshot: it does not update.' }),
      })
      .openapi('ChatFactsCard', {
        description: 'Figures for one position, a scenario (from the what_if tool) or funding cost, built by the server from real data at as_of. A snapshot, unlike the position card, which the app keeps live.',
      }),
    CalcResultSchema.extend({ type: z.literal('calc') }).openapi('ChatCalcCard', {
      description: 'A calculator table (the same object POST /agent/calc returns, with type "calc"), from a calculation the agent ran in code for this reply. A snapshot at as_of.',
    }),
  ])
  .openapi('ChatCard', {
    description: 'Built by the server from live data (feed and your positions) for markets and positions the reply names. The model never writes these numbers.',
  });

export const ChatActionSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('open_market'), label: z.string().max(28), symbol: z.string() }).openapi('ChatOpenMarketAction'),
    z
      .object({
        type: z.literal('draft_order'),
        label: z.string().max(28),
        symbol: z.string(),
        side: SideEnum,
        leverage: z.number().nullable().openapi({ description: "Within the market's max leverage; null when not given" }),
        margin_usd: z.number().nullable(),
      })
      .openapi('ChatDraftOrderAction', {
        description: 'Only when the trader asked in that message to set up a trade. Opens a pre-filled order screen; the trader reviews and confirms. Nothing is placed.',
      }),
    z
      .object({
        type: z.literal('write_plan'),
        label: z.string().max(28),
        position_id: z.string(),
        draft: z
          .object({
            text: z.string().openapi({ description: "The plan in the trader's own words" }),
            wrong_if: z.array(InvalidationInputSchema).openapi({ description: 'Conditions taken from those words only (no suggested levels)' }),
            hold_hours: z.number().nullable(),
          })
          .optional()
          .openapi('WritePlanDraft', { description: 'Challenge my plan: a plan drafted from what the trader said, to prefill the plan sheet. Saved only by PUT /positions/{id}/thesis after the trader confirms.' }),
      })
      .openapi('ChatWritePlanAction', { description: 'For one of your open positions: write a plan (no plan yet), or "Turn this into a plan" with a draft' }),
    z
      .object({ type: z.literal('confirm_watch'), label: z.string().max(28), watch: WatchDraftSchema })
      .openapi('ChatConfirmWatchAction', { description: 'You asked to be told about something: what sine understood, as a card to confirm. Saved only when the app posts it to POST /watches (text, rule, summary)' }),
  ])
  .openapi('ChatAction');

export const ChatMessageSchema = z
  .object({
    id: z.string(),
    role: z.enum(['user', 'assistant']),
    text: z.string().openapi({
      description: 'Assistant replies: plain text, at most about 700 characters, up to three short paragraphs separated by a blank line ("\\n\\n"). Information, not advice.',
    }),
    created_at: z.string(),
    generator: z
      .enum(['llm', 'template'])
      .nullable()
      .openapi({ description: 'Assistant replies: llm (written by Claude) or template (built from stored data: model off, slow, capped or rejected). null for user messages.' }),
    position_id: z.string().nullable(),
    cards: z.array(ChatCardSchema).max(4).openapi({ description: 'Zero to four cards (at most two facts cards and two calc cards, calc first). Always [] for user messages; a template reply about a position carries its facts and position cards; a calculator question carries its calc card either way.' }),
    actions: z.array(ChatActionSchema).max(2).openapi({ description: 'Zero to two buttons. Always [] for user messages. Template replies carry only confirm_watch and the write_plan of a challenge.' }),
  })
  .openapi('ChatMessage');

const ChatRequestSchema = z
  .object({
    message: z.string().min(1).max(1000).openapi({ example: 'How is my SOL long doing against my plan?' }),
    market: z.string().optional().openapi({ description: 'Market the trader is looking at (a ticker from GET /markets, for example SOL), if any', example: 'SOL' }),
    position_id: z.string().optional().openapi({ description: 'Position the question is about, if any (ignored when it is not one of yours)' }),
    chart: z
      .object({
        interval: z.enum(CANDLE_INTERVALS),
        from: z.string().datetime({ offset: true }).openapi({ description: 'Start of the selected range, ISO 8601' }),
        to: z.string().datetime({ offset: true }).openapi({ description: 'End of the selected range, ISO 8601' }),
      })
      .optional()
      .openapi('ChatChartSelection', {
        description:
          'A range the trader selected on the chart of `market` (needs `market`). The server loads those candles and gives them to the agent, so "What happened during this candle?" needs no times typed. The answer separates what the data shows, a possible reading and what is unknown.',
      }),
    challenge: z.boolean().optional().openapi({
      description:
        'Challenge my plan: list what the plan of `position_id` (or the plan in `plan_text`) does not say, each from a check in code, as questions. Also recognised from the message ("challenge my plan", "what am I missing"). No model call.',
    }),
    plan_text: z.string().max(2000).optional().openapi({ description: 'A drafted plan in your words, for challenge (otherwise the words after "challenge my plan" are used)' }),
  })
  .openapi('ChatRequest');

const CheckinSchema = z
  .object({
    position_id: z.string(),
    adapter: z.string(),
    show: z.boolean().openapi({ description: 'true when the position is in drawdown and no invalidation condition is hit' }),
    reason: z.enum(['in_drawdown_no_invalidation', 'not_in_drawdown', 'invalidation_hit', 'checkins_off', 'position_not_open']),
    dismissible: z.literal(true),
    close_proceeds_regardless: z.literal(true),
    message: AgentMessageSchema.nullable(),
    card: z
      .record(z.string(), z.any())
      .nullable()
      .openapi({
        description:
          'thesis (in_your_words, horizon), invalidation (status hit | not_hit | none_set | no_thesis, conditions with distance), move (since entry, in typical daily moves, how often), changes_since_entry (sentences), liquidation, pnl (hidden per hide_pnl)',
      }),
    generated_in_ms: z.number(),
  })
  .openapi('CloseCheckin');

const DigestSchema = z
  .object({
    id: z.string(),
    cadence: z.string(),
    period_start: z.string(),
    period_end: z.string(),
    body: z.string(),
    generator: z.enum(['llm', 'template']),
    model: z.string().nullable(),
    hidden: z.boolean().openapi({ description: 'Money figures are null because hide_pnl = all (pass ?reveal=true to show)' }),
    data: z.record(z.string(), z.any()).openapi({ description: 'period, portfolio (single result for the period), activity, positions with thesis status, attention, plan_score (kept to plan over 30 days)' }),
    reflection: z
      .object({
        trades: z.number().openapi({ description: 'Trades closed in the period, both accounts' }),
        plans: z.number().openapi({ description: 'How many of them had a plan' }),
        net_usd: z.number().nullable().openapi({ description: 'Sum of known results (net, or the estimate); null when none is known or money is hidden' }),
        costs_usd: z.number().nullable().openapi({ description: 'Fees plus funding of trades with an exact result; null when none or money is hidden' }),
        curve: z.array(z.object({ day: z.string().openapi({ example: '2026-12-01' }), cumulative_usd: z.number() })).openapi({ description: 'One point per UTC day of the period; [] while money is hidden' }),
        consistent: z.string().nullable().openapi({ example: 'All 6 closed trades with a known leverage stayed within your 10× limit.' }),
        review: z.string().nullable().openapi({ example: 'Your largest loss was the SOL long closed on Tuesday, which had no plan.' }),
        question: z.string().nullable().openapi({ example: 'What led you to close the SOL long when you did?' }),
      })
      .nullable()
      .openapi('RecapReflection', { description: 'Template sentences over counted facts; null when no trade closed in the period (or on recaps written before it existed)' }),
    created_at: z.string(),
  })
  .openapi('Digest');

const RevealQuery = z.object({ reveal: z.enum(['true', 'false', '1', '0']).optional() });
const isReveal = (q: { reveal?: string }) => q.reveal === 'true' || q.reveal === '1';

export function registerAgentRoutes(app: OpenAPIHono<any>, deps: AgentRouteDeps) {
  const isPaper = deps.execution.id === 'paper';

  // ---------------------------------------------------------------- feed

  app.openapi(
    createRoute({
      method: 'get',
      path: '/agent/feed',
      tags: ['Agent'],
      summary: 'Agent messages (alerts and check-ins), newest first, with the evidence each relied on',
      security,
      request: {
        query: z.object({
          limit: z.coerce.number().int().min(1).max(200).default(50),
          include_dismissed: z.enum(['true', 'false']).default('false'),
          position_id: z
            .string()
            .refine((v) => isUuid(v) || isVenueId(v), 'must be a position id')
            .optional()
            .openapi({ description: 'A practice position id (uuid) or a live Phoenix id like phoenix:0:SOL' }),
        }),
      },
      responses: { 200: json(z.object({ agent_enabled: z.boolean(), messages: z.array(AgentMessageSchema) }).openapi('AgentFeed'), 'Feed'), ...authErrors },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      const q = c.req.valid('query');
      const settings = await loadSettings(db, user.id);
      const messages = await deps.messenger.feed(user.id, { limit: q.limit, includeDismissed: q.include_dismissed === 'true', positionId: q.position_id });
      return c.json({ agent_enabled: settings.agent_enabled, messages }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/agent/messages/{id}/dismiss',
      tags: ['Agent'],
      summary: 'Dismiss a message (one tap). Optional body {action: dismissed | read | acted} records the response instead.',
      security,
      description: 'No body needed. To record a different response, send {"action": "read"} or {"action": "acted"}.',
      request: { params: IdParam },
      responses: { 200: json(AgentMessageSchema, 'Updated message'), 404: errorResponse('Message not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const { id } = c.req.valid('param');
      let action: 'dismissed' | 'read' | 'acted' = 'dismissed';
      try {
        const b = await c.req.json();
        if (b && ['dismissed', 'read', 'acted'].includes(b.action)) action = b.action;
      } catch {
        /* no body: dismiss */
      }
      if (!isUuid(id)) throw new OrderRejectedError('not_found', 'Message not found');
      const m = await deps.messenger.dismiss(user.id, id, action);
      if (!m) throw new OrderRejectedError('not_found', 'Message not found');
      return c.json(m, 200);
    },
  );

  // ---------------------------------------------------------------- chat

  app.openapi(
    createRoute({
      method: 'get',
      path: '/agent/chat',
      tags: ['Agent'],
      summary: 'Chat history with the agent: the latest `limit` messages, oldest first, with the cards and actions each reply had',
      security,
      request: { query: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }) },
      responses: { 200: json(z.object({ messages: z.array(ChatMessageSchema) }).openapi('ChatHistory'), 'Chat history'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json({ messages: await deps.chat.history(user.id, c.req.valid('query').limit) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/agent/chat',
      tags: ['Agent'],
      summary: 'Ask the agent a question; returns the stored question, the reply and up to three follow-ups',
      description:
        "The agent answers loosely worded questions and follow-ups about markets, your positions, your plans and your account, using read-only tools (all markets, one market in depth, recent price path, account and plan score, closed trades, scenario math) and your saved notes. The reply text is plain, up to about 700 characters in up to three paragraphs. `cards` show live numbers for the markets and positions the reply is about, plus facts cards (a position's figures, a scenario, funding cost) as a snapshot at `as_of` (built by the server, never by the model). `actions` are up to two buttons: open_market, draft_order (only when you asked in that message to set up a trade; it pre-fills an order screen you review) write_plan (for your open position without a plan) and confirm_watch (when you asked to be told about something: a drafted watch, saved only by POST /watches; always first). `suggestions` are follow-ups written for this conversation (a fixed set when the model is off). Information only, never advice or predictions. Falls back to a short template reply (no actions; a position's facts card when the question is about it) when the model is off, slow, over budget or its text fails the advice guard. 429 chat_limit once the daily cap on model replies is reached (nothing is stored then).",
      security,
      request: { body: { content: { 'application/json': { schema: ChatRequestSchema } }, required: true } },
      responses: {
        200: json(
          z
            .object({
              user: ChatMessageSchema,
              reply: ChatMessageSchema,
              suggestions: z.array(z.string()).max(3).openapi({ description: 'Zero to three short follow-up questions (under 40 characters each)' }),
            })
            .openapi('ChatReply'),
          'Question and reply',
        ),
        400: errorResponse('Invalid request'),
        429: errorResponse('Daily chat limit reached (code chat_limit)'),
        ...authErrors,
      },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const b = c.req.valid('json');
      if (!b.message.trim()) throw new OrderRejectedError('invalid_request', 'message: must not be blank');
      if (b.chart && new Date(b.chart.from).getTime() > new Date(b.chart.to).getTime()) throw new OrderRejectedError('invalid_request', 'chart: from must be before to');
      return c.json(await deps.chat.send(user.id, b), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/agent/chat',
      tags: ['Agent'],
      summary: 'Clear your chat history with the agent',
      security,
      responses: { 200: json(z.object({ ok: z.literal(true) }), 'Cleared'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      await deps.chat.clear(user.id);
      return c.json({ ok: true as const }, 200);
    },
  );

  // ---------------------------------------------------------------- calculators and memory

  app.openapi(
    createRoute({
      method: 'post',
      path: '/agent/calc',
      tags: ['Agent'],
      summary: 'Calculators: compare leverage, close part of a position, funding cost over a period, stress test',
      description:
        'Computed in code, no model call; the same table the chat shows as a calc card. compare_leverage: market, side, margin_usd, up to 4 leverages (quotes from the venue maths). partial_close: an open position and close_pct (what remains, and the realized result of the part closed). funding_cost: an open position or market, side and notional_usd, over hours (at the current rate and at the 30-day median). stress: one open position, or every open position when position_id is left out, after each price move (default −10, −5, −2, 2, 5, 10). Rows with pnl: true are left out while you hide P&L. Works for practice and live positions.',
      security,
      request: { body: { content: { 'application/json': { schema: CalcRequestSchema } }, required: true } },
      responses: {
        200: json(CalcResultSchema, 'Table'),
        400: errorResponse('Invalid request (code says why)'),
        404: errorResponse('Open position not found'),
        ...authErrors,
      },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(await deps.calc.run(user.id, c.req.valid('json')), 200);
    },
  );

  const NoteBody = z.object({ text: z.string().min(1).max(NOTE_MAX).openapi({ example: 'I only trade majors.' }) }).openapi('MemoryNoteInput');

  app.openapi(
    createRoute({
      method: 'get',
      path: '/agent/memory',
      tags: ['Agent'],
      summary: 'What sine remembers about you, in groups',
      description:
        'notes: your notes, things you asked the chat to remember and notes the chat saved from what you said (editable and removable; the chat reads them on every message). Read-only, listed with where they come from: rules (your own rules in settings), plans (plans on open positions), playbooks, watches, preferences (settings the agent follows), close_reasons (why you closed recent trades). Groups other than notes appear only when they have items.',
      security,
      responses: { 200: json(MemorySchema, 'Memory'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(await deps.memory.list(user.id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/agent/memory',
      tags: ['Agent'],
      summary: 'Add a note for the agent to keep in mind',
      description: 'One line, at most 280 characters. Keys, passwords and seed phrases are refused (code not_kept). At most 50 notes.',
      security,
      request: { body: { content: { 'application/json': { schema: NoteBody } }, required: true } },
      responses: { 200: json(MemoryItemSchema, 'Note'), 400: errorResponse('Invalid, refused or too many notes'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(await deps.memory.add(user.id, c.req.valid('json').text, 'you'), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/agent/memory/{id}',
      tags: ['Agent'],
      summary: 'Edit a note',
      description: 'Only notes are editable; anything else is 400 read_only with where to change it.',
      security,
      request: { params: IdParam, body: { content: { 'application/json': { schema: NoteBody } }, required: true } },
      responses: { 200: json(MemoryItemSchema, 'Note'), 400: errorResponse('Read only or invalid'), 404: errorResponse('Note not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(await deps.memory.update(user.id, c.req.valid('param').id, c.req.valid('json').text), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/agent/memory/{id}',
      tags: ['Agent'],
      summary: 'Remove a note; the agent stops using it from the next message',
      description: 'Only notes are removable; anything else is 400 read_only with where to change it.',
      security,
      request: { params: IdParam },
      responses: { 204: { description: 'Removed' }, 400: errorResponse('Read only'), 404: errorResponse('Note not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      await deps.memory.remove(user.id, c.req.valid('param').id);
      return c.body(null, 204);
    },
  );

  // ---------------------------------------------------------------- close check-in

  app.openapi(
    createRoute({
      method: 'get',
      path: '/positions/{id}/close/checkin',
      tags: ['Agent'],
      summary: 'Close check-in card: thesis in your words, invalidation status, how common this move is, what changed since entry',
      description:
        'Separate from close/build: call both in parallel and never wait on this one. Shown (show: true) when the position is at a loss and no invalidation condition is hit. Answers in under about 2 seconds: if the model is slower, the template card comes back and the model text replaces it for later reads. Dismissible; the close proceeds regardless. Works for paper and Phoenix positions (Phoenix positions have no thesis in this build).',
      security,
      request: { params: IdParam, query: RevealQuery },
      responses: { 200: json(CheckinSchema, 'Check-in'), 404: errorResponse('Position not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const { id } = c.req.valid('param');
      const adapter = id.startsWith('phoenix:') ? 'phoenix' : 'paper';
      if (adapter === 'paper' && !isUuid(id)) throw new OrderRejectedError('not_found', 'Position not found');
      const r = await deps.checkins.get(user.id, user.wallet, id, adapter, { reveal: isReveal(c.req.valid('query')) });
      if (!r) throw new OrderRejectedError('not_found', 'Position not found');
      return c.json(r, 200);
    },
  );

  // ---------------------------------------------------------------- digests

  app.openapi(
    createRoute({
      method: 'get',
      path: '/digests',
      tags: ['Recap'],
      summary: 'Recap digests, newest first',
      security,
      request: { query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }).merge(RevealQuery) },
      responses: { 200: json(z.object({ digests: z.array(DigestSchema) }), 'Digests'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const q = c.req.valid('query');
      return c.json({ digests: await deps.digests.list(user.id, q.limit, isReveal(q)) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/digests/latest',
      tags: ['Recap'],
      summary: 'The latest recap digest (null when none yet)',
      security,
      request: { query: RevealQuery },
      responses: { 200: json(z.object({ digest: DigestSchema.nullable() }), 'Latest digest'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const [d] = await deps.digests.list(user.id, 1, isReveal(c.req.valid('query')));
      return c.json({ digest: d ?? null }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/digests',
      tags: ['Recap'],
      summary: 'Generate a recap now (on demand), covering the time since the last one',
      security,
      responses: { 200: json(DigestSchema, 'New digest'), 501: errorResponse('Recap needs the paper adapter in this build'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      if (!isPaper) throw new AdapterNotEnabledError(deps.execution.id, 'digests', 'Recaps need the paper adapter in this build');
      return c.json(await deps.digests.generate(user.id, 'on_demand', { useLlm: true }), 200);
    },
  );

  // ---------------------------------------------------------------- demo (dev only)

  app.openapi(
    createRoute({
      method: 'get',
      path: '/demo/access',
      tags: ['Demo'],
      summary: 'Whether this wallet may run demo scenarios (POST /demo/scenario)',
      description: 'true only when the demo route is on, the adapter is paper and the wallet is allowed (DEMO_WALLETS). Always mounted.',
      security,
      responses: { 200: json(z.object({ allowed: z.boolean() }).openapi('DemoAccess'), 'Access'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json({ allowed: deps.config.demoEnabled && isPaper && demoAllowed(deps.config, user.wallet) }, 200);
    },
  );

  if (!deps.config.demoEnabled) return;

  const DemoRequest = z
    .object({
      scenario: z.enum(DEMO_SCENARIOS),
      market: z.string().default('SOL'),
      position_id: z.string().uuid().optional().openapi({ description: 'For invalidation and near_liquidation: which position (default: your open position in market)' }),
    })
    .openapi('DemoScenarioRequest');

  app.openapi(
    createRoute({
      method: 'post',
      path: '/demo/scenario',
      tags: ['Demo'],
      summary: 'Dev only, paper adapter only: replay a market scenario so a dip, an alert and a check-in can be shown on demand',
      description:
        'dip replays the largest 24-hour SOL drop in the recorded 90 days (CoinGecko fixture), scaled to the current price. invalidation moves price just through your nearest price-level invalidation; near_liquidation to about 6% from liquidation; recover and reset remove the overlay. Applies a price overlay in this process only, runs the trigger engine for you and waits for the alerts. Not available in production.',
      security,
      request: { body: { content: { 'application/json': { schema: DemoRequest } }, required: true } },
      responses: {
        200: json(
          z
            .object({
              scenario: z.string(),
              market: z.string(),
              base_price: z.number(),
              price: z.number(),
              change_24h_pct: z.number().nullable(),
              replay: z.record(z.string(), z.any()).nullable(),
              fired: z.array(z.object({ id: z.string(), kind: z.string(), severity: z.string(), notify: z.boolean(), notify_reason: z.string() })),
              messages: z.array(AgentMessageSchema),
            })
            .openapi('DemoScenarioResult'),
          'Scenario applied',
        ),
        400: errorResponse('Scenario needs an open position or condition'),
        501: errorResponse('Paper adapter only'),
        ...authErrors,
      },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      if (!demoAllowed(deps.config, user.wallet)) {
        throw new HTTPException(403, { res: c.json({ error: { code: 'demo_not_allowed', message: 'This wallet cannot run demo scenarios' } }, 403) });
      }
      if (!isPaper) throw new AdapterNotEnabledError(deps.execution.id, 'demo', 'Demo scenarios run on the paper adapter only');
      const b = c.req.valid('json');
      const asset = findAsset(b.market);
      if (!asset) throw new OrderRejectedError('unknown_market', `Unknown market ${b.market}`);
      const sym = asset.symbol;
      const base = await deps.demoFeed.basePrice(sym);
      let replay: Record<string, unknown> | null = null;
      let mult = 1;
      let change: number | null = null;

      const position = async () => {
        const open = await deps.paper.listPositions(user.id, 'open');
        const p = b.position_id ? open.find((x) => x.id === b.position_id) : open.find((x) => x.market === sym);
        if (!p) throw new OrderRejectedError('no_position', `No open ${sym} position to apply this scenario to`);
        return p;
      };

      switch (b.scenario) {
        case 'dip': {
          const d = recordedDip();
          mult = d.path[d.path.length - 1]!;
          change = d.changePct;
          replay = { source: 'coingecko fixture: SOL hourly prices, largest 24h drop in 90 days', from: d.from, to: d.to, change_pct: Number(d.changePct.toFixed(3)), path_multipliers: d.path };
          break;
        }
        case 'invalidation': {
          const p = await position();
          const { loadThesis } = await import('../agent/thesis.js');
          const t = await loadThesis(deps.db.asUser(user.id), p.id);
          const lvl = t?.invalidations.find((i) => i.type === 'price_level' && i.status === 'active');
          if (!lvl) throw new OrderRejectedError('no_condition', 'The position has no active price-level invalidation');
          const price = Number(lvl.params.price) * (lvl.params.direction === 'above' ? 1.003 : 0.997);
          mult = price / base;
          change = (mult - 1) * 100;
          break;
        }
        case 'near_liquidation': {
          const p = await position();
          if (!p.liqPrice) throw new OrderRejectedError('no_liquidation_price', 'The position has no liquidation price');
          const price = p.side === 'long' ? p.liqPrice / (1 - 0.06) : p.liqPrice / (1 + 0.06);
          mult = price / base;
          change = (mult - 1) * 100;
          break;
        }
        case 'recover':
        case 'reset':
          deps.demoFeed.clear(sym);
          break;
      }
      if (b.scenario !== 'recover' && b.scenario !== 'reset') deps.demoFeed.set(sym, b.scenario, mult, change ?? 0);

      const before = new Date(deps.now().getTime() - 1000).toISOString();
      await deps.paper.syncUser(user.id);
      const fired = await deps.engine.evaluateUser(user.id);
      await deps.engine.drain();
      await deps.messenger.drain();
      const messages = (await deps.messenger.feed(user.id, { limit: 20, includeDismissed: true })).filter((m) => m.created_at >= before && m.type === 'alert');
      return c.json(
        {
          scenario: b.scenario,
          market: sym,
          base_price: base,
          price: base * mult,
          change_24h_pct: change,
          replay,
          fired: fired.map((t) => ({ id: t.id, kind: t.kind, severity: t.severity, notify: t.notify, notify_reason: t.notifyReason })),
          messages,
        },
        200,
      );
    },
  );
}
