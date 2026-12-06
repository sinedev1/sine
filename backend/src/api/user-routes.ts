/**
 * Authenticated and auth routes: sign-in, trading on the selected adapter, positions, portfolio,
 * thesis capture, settings, fired triggers, and the venue (Phoenix) account view plus unsigned deposit and registration building.
 *
 * Trading endpoints never wait on the agent: the close_in_drawdown check and the overtrading
 * check are queued in the background by the trigger engine.
 */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { loadSettings, SettingsSchema, SettingsUpdateSchema, updateSettings } from '../agent/settings.js';
import { loadThesis, saveThesis, ThesisInputSchema, ThesisSchema, horizonEndsAt, type ThesisDrafter } from '../agent/thesis.js';
import type { TriggerEngine } from '../agent/engine.js';
import { effectiveLevel, maskAccount, maskPosition, reframe } from '../agent/portfolio.js';
import { ensureVenueRow, isVenueId, syncVenueRows, venueRows } from '../agent/venue.js';
import { saveCloseReason } from '../agent/checkin.js';
import type { TradeRecord, TradeRecordService } from '../record/service.js';
import { AuthError, type AuthService, type AuthUser } from '../auth/service.js';
import type { Db } from '../db/index.js';
import type { MarketFeed } from '../perps/feed.js';
import type { PaperAdapter, PaperPosition } from '../perps/paper/adapter.js';
import type { PhoenixAdapter } from '../perps/phoenix/adapter.js';
import type { SolanaReader } from '../perps/phoenix/chain.js';
import { explorerUrl, isSignature, type PhoenixConfirmResult, type PhoenixTrading } from '../perps/phoenix/trading.js';
import { AdapterNotEnabledError, OrderRejectedError, type PerpAdapter, type Position } from '../perps/types.js';
import {
  BuildResponseSchema,
  UnsignedTxSchema,
  CloseBuildResponseSchema,
  CloseRequestSchema,
  ConfirmRequestSchema,
  ConfirmResponseSchema,
  MeSchema,
  NonceRequestSchema,
  NonceResponseSchema,
  OrderRequestSchema,
  PortfolioSchema,
  PositionSchema,
  QuoteSchema,
  SessionSchema,
  TriggerSchema,
  VerifyRequestSchema,
  authErrors,
  errorResponse,
  positionDto,
  quoteDto,
  security,
  txDto,
} from './schemas.js';

export interface UserRouteDeps {
  db: Db;
  auth: AuthService;
  paper: PaperAdapter;
  /** The adapter trades run on (config PERP_ADAPTER; paper by default). */
  execution: PerpAdapter;
  phoenix: PhoenixAdapter;
  phoenixTrading: PhoenixTrading;
  solana: SolanaReader | null;
  engine: TriggerEngine;
  drafter: ThesisDrafter;
  feed: MarketFeed;
  now: () => Date;
  /** The trade record (closed results, live and practice). */
  record: TradeRecordService;
}

/** A closed trade from the record as a position the DTO can show (live closed positions live only in the record). */
export function recordPosition(r: TradeRecord, wallet: string): PaperPosition {
  return {
    id: r.id,
    wallet,
    market: r.market,
    side: r.side,
    size: r.size,
    entryPrice: r.entry_price,
    markPrice: null,
    leverage: r.leverage ?? r.max_leverage ?? 0,
    collateralUsd: r.margin_usd ?? NaN,
    unrealizedPnlUsd: null,
    liqPrice: null,
    marginHealth: null,
    openedAt: r.opened_at,
    status: r.status,
    closedAt: r.closed_at,
    closePrice: r.exit_price,
    closeReason: r.liquidated ? 'liquidation' : 'user',
    realizedPnlUsd: r.realized_pnl_usd,
    userId: '',
  };
}

const RevealQuery = z.object({
  reveal: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .openapi({ param: { name: 'reveal', in: 'query' }, description: 'Show hidden numbers for this one call (hide_pnl stays as set)' }),
});
const isReveal = (q: { reveal?: string }) => q.reveal === 'true' || q.reveal === '1';

/** Practice account resets allowed per user per rolling 24 hours. */
export const PAPER_RESETS_PER_DAY = 5;

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const body = <T extends z.ZodTypeAny>(schema: T) => ({ body: { content: { 'application/json': { schema } }, required: true } });
const IdParam = z.object({ id: z.string().openapi({ param: { name: 'id', in: 'path' } }) });

export async function requireUser(c: Context, deps: UserRouteDeps): Promise<{ user: AuthUser; db: Db }> {
  const m = (c.req.header('authorization') ?? '').match(/^Bearer\s+(\S+)$/i);
  if (!m) throw new AuthError('unauthorized', 'Missing Authorization: Bearer <token> header');
  const user = await deps.auth.authenticate(m[1]!);
  if (!user) throw new AuthError('unauthorized', 'Session token is invalid or expired');
  // Every query on this handle runs as the restricted role with app.user_id set (row-level security).
  return { user, db: deps.db.asUser(user.id) };
}

/** positions uuid for each position id: paper ids are uuids already; venue ids map to their row. */
async function rowIdsFor(db: Db, userId: string, positions: Array<Position | PaperPosition>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const venue = positions.filter((p) => isVenueId(p.id)).map((p) => p.id);
  for (const p of positions) if (!isVenueId(p.id)) out.set(p.id, p.id);
  for (const [ext, row] of await venueRows(db, userId, venue)) out.set(ext, row.id);
  return out;
}

async function thesisFlags(db: Db, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const { rows } = await db.query<{ position_id: string }>(`select position_id from theses where position_id = any($1::uuid[])`, [ids]);
  return new Set(rows.map((r) => r.position_id));
}

async function horizonClasses(db: Db, ids: string[]) {
  if (!ids.length) return new Map<string, 'short' | 'medium' | 'long' | null>();
  const { rows } = await db.query<{ id: string; horizon_class: 'short' | 'medium' | 'long' | null }>(
    `select id, horizon_class from positions where id = any($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((r) => [r.id, r.horizon_class]));
}

export function registerUserRoutes(app: OpenAPIHono<any>, deps: UserRouteDeps) {
  const isPaper = deps.execution.id === 'paper';

  async function dtos(db: Db, userId: string, positions: Array<Position | PaperPosition>, adapter: string = deps.execution.id) {
    const rowIds = await rowIdsFor(db, userId, positions);
    const ids = [...new Set(rowIds.values())];
    const [flags, classes, rec] = await Promise.all([thesisFlags(db, ids), horizonClasses(db, ids), deps.record.fields(userId, ids)]);
    return positions.map((p) => {
      const row = rowIds.get(p.id);
      const f = row ? rec.get(row) : undefined;
      return positionDto(p, adapter, {
        hasThesis: row ? flags.has(row) : false,
        horizonClass: row ? (classes.get(row) ?? null) : null,
        record: f?.record ?? null,
        playbookId: f?.playbook_id ?? null,
        maxLeverage: f?.max_leverage ?? null,
      });
    });
  }

  /** Position DTOs with the user's hide_pnl applied (risk fields are never hidden). */
  async function maskedDtos(db: Db, userId: string, positions: Array<Position | PaperPosition>, reveal: boolean, adapter?: string) {
    const settings = await loadSettings(db, userId);
    return (await dtos(db, userId, positions, adapter)).map((d) => maskPosition(d, effectiveLevel(settings.hide_pnl, { longTerm: d.horizon_class === 'long', reveal })));
  }

  /** The practice account in GET /portfolio's account shape (unmasked). */
  async function paperAccount(userId: string) {
    const a = await deps.paper.accountFor(userId);
    const total = a.collateralUsd - a.startingBalanceUsd;
    return {
      starting_balance_usd: a.startingBalanceUsd,
      cash_balance_usd: a.balanceUsd,
      equity_usd: a.collateralUsd,
      margin_used_usd: a.marginUsedUsd,
      available_to_trade_usd: a.balanceUsd,
      unrealized_pnl_usd: a.unrealizedPnlUsd ?? null,
      realized_pnl_usd: a.realizedPnlUsd,
      fees_paid_usd: a.feesPaidUsd,
      funding_paid_usd: a.fundingPaidUsd,
      total_pnl_usd: total,
      total_pnl_pct: a.startingBalanceUsd ? (total / a.startingBalanceUsd) * 100 : null,
      margin_health: a.health,
      risk_tier: null,
    };
  }

  /** Live venue positions, with the agent's rows kept in step so it can watch them (read-only). */
  async function venuePositions(user: AuthUser): Promise<Position[]> {
    const positions = await deps.execution.getPositions(user.wallet);
    await syncVenueRows(deps.db.asUser(user.id), user.id, positions, deps.now());
    return positions;
  }

  async function ownPaperPosition(userId: string, id: string): Promise<PaperPosition> {
    if (!isPaper) throw new AdapterNotEnabledError(deps.execution.id, 'positions', 'Closes of practice positions need the paper adapter');
    if (!z.string().uuid().safeParse(id).success) throw new OrderRejectedError('not_found', 'Position not found');
    const p = await deps.paper.getPosition(userId, id);
    if (!p) throw new OrderRejectedError('not_found', 'Position not found');
    return p;
  }

  /**
   * A position the user owns, for plans: a paper position (uuid) or a live Phoenix position
   * (phoenix:<subaccount>:<symbol>). rowId is the positions row the plan is stored on; null when
   * create is false and the venue position has no row yet.
   */
  async function ownPlanPosition(user: AuthUser, id: string, create: boolean): Promise<{ pos: Position | PaperPosition; rowId: string | null }> {
    if (isVenueId(id)) {
      const pos = (await deps.phoenix.getPositions(user.wallet)).find((p) => p.id === id);
      if (!pos) throw new OrderRejectedError('not_found', 'Position not found');
      const db = deps.db.asUser(user.id);
      const row = create ? await ensureVenueRow(db, user.id, pos, deps.now()) : ((await venueRows(db, user.id, [id])).get(id) ?? null);
      return { pos, rowId: row?.id ?? null };
    }
    const pos = await ownPaperPosition(user.id, id);
    return { pos, rowId: pos.id };
  }

  // ---------------------------------------------------------------- auth

  app.openapi(
    createRoute({
      method: 'post',
      path: '/auth/nonce',
      tags: ['Auth'],
      summary: 'Get a one-time sign-in message for a wallet',
      request: body(NonceRequestSchema),
      responses: { 200: json(NonceResponseSchema, 'Message to sign'), 400: errorResponse('Invalid wallet') },
    }),
    async (c) => c.json(await deps.auth.createNonce(c.req.valid('json').wallet), 200),
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/auth/verify',
      tags: ['Auth'],
      summary: 'Verify the signed message and get a session token',
      description: 'The wallet signs the exact message from /auth/nonce (ed25519 signMessage). This is not a transaction.',
      request: body(VerifyRequestSchema),
      responses: { 200: json(SessionSchema, 'Session'), 400: errorResponse('Invalid wallet or signature encoding'), 401: errorResponse('Bad signature or nonce') },
    }),
    async (c) => {
      const b = c.req.valid('json');
      const s = await deps.auth.verify(b.wallet, b.nonce, b.signature, b.signature_encoding);
      // Live trade record: import the wallet's closed venue positions in the background (read-only).
      void deps.record.refresh(s.user.id, { force: true, backfill: true }).catch(() => {});
      return c.json({ ...s, token_type: 'Bearer' as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/auth/me',
      tags: ['Auth'],
      summary: 'The signed-in wallet',
      security,
      responses: { 200: json(MeSchema, 'User'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json(user, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/auth/logout',
      tags: ['Auth'],
      summary: 'Revoke the current session token',
      security,
      responses: { 200: json(z.object({ ok: z.boolean() }), 'Revoked'), ...authErrors },
    }),
    async (c) => {
      await requireUser(c, deps);
      await deps.auth.revoke(c.req.header('authorization')!.replace(/^Bearer\s+/i, ''));
      return c.json({ ok: true }, 200);
    },
  );

  // ---------------------------------------------------------------- trading

  const tradingErrors = {
    400: errorResponse('Order rejected (code says why)'),
    ...authErrors,
    501: errorResponse('Not enabled on the selected adapter (for example Phoenix building when offline)'),
  };

  app.openapi(
    createRoute({
      method: 'post',
      path: '/orders/quote',
      tags: ['Trading'],
      summary: 'Quote an order: estimated fill, size, fees, liquidation price and margin health',
      security,
      request: body(OrderRequestSchema),
      responses: { 200: json(QuoteSchema, 'Quote'), ...tradingErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const b = c.req.valid('json');
      const q = await deps.execution.quoteOrder({ wallet: user.wallet, market: b.market, side: b.side, collateralUsd: b.collateral_usd, leverage: b.leverage });
      return c.json(quoteDto(q, deps.execution.id, b.collateral_usd), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/orders/build',
      tags: ['Trading'],
      summary: 'Build the transaction for an order (paper: simulated; Phoenix: unsigned mainnet transaction)',
      description:
        'Opens a position, or adds to an open one on the same side. On the paper adapter the transaction is simulated: do not sign or send it, confirm it with POST /tx/confirm. With PERP_ADAPTER=phoenix it is an unsigned Solana mainnet transaction (real funds, size-capped) on the wallet\'s Phoenix cross-margin account: show transaction.description, have the wallet sign and send it, then POST /tx/confirm with the signature. sine never signs or sends.',
      security,
      request: body(OrderRequestSchema),
      responses: { 200: json(BuildResponseSchema, 'Built transaction'), ...tradingErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const b = c.req.valid('json');
      const req = {
        wallet: user.wallet,
        market: b.market,
        side: b.side,
        collateralUsd: b.collateral_usd,
        leverage: b.leverage,
        slippage: b.slippage_pct !== undefined ? b.slippage_pct / 100 : undefined,
      };
      const quote = await deps.execution.quoteOrder(req);
      if (!isPaper) {
        // Phoenix: an unsigned mainnet transaction for the wallet to sign and send. sine sends nothing.
        const tx = await deps.phoenix.buildOrderTx(req);
        const { reference, kind } = await deps.phoenixTrading.record(user.id, user.wallet, tx);
        return c.json({ reference, kind, transaction: txDto(tx), quote: quoteDto(quote, deps.execution.id, b.collateral_usd) }, 200);
      }
      const tx = (await deps.execution.buildOrderTx(req)) as Parameters<typeof txDto>[0] & { reference: string; kind?: 'open' | 'add' };
      return c.json({ reference: tx.reference, kind: tx.kind ?? 'open', transaction: txDto(tx), quote: quoteDto(quote, deps.execution.id, b.collateral_usd) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/positions/{id}/close/build',
      tags: ['Trading'],
      summary: 'Build the transaction to close (or reduce) a position',
      description:
        'Never waits on the agent. If the position is in drawdown and no invalidation is hit, a close_in_drawdown trigger is recorded in the background for the check-in (GET /positions/{id}/close/checkin, milestone 3). The close goes ahead regardless.',
      security,
      request: { params: IdParam, body: { content: { 'application/json': { schema: CloseRequestSchema } }, required: false } },
      responses: { 200: json(CloseBuildResponseSchema, 'Built close transaction'), 404: errorResponse('Position not found'), ...tradingErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const { id } = c.req.valid('param');
      let pct = 100;
      try {
        const raw = await c.req.json();
        pct = CloseRequestSchema.parse(raw ?? {}).pct;
      } catch (err) {
        if (err instanceof z.ZodError) throw new OrderRejectedError('invalid_pct', 'pct must be greater than 0 and at most 100');
      }
      if (!isPaper) {
        // Phoenix positions have ids like phoenix:0:SOL. The close_in_drawdown check-in runs on paper positions only for now.
        const vpos = (await deps.phoenix.getPositions(user.wallet)).find((p) => p.id === id);
        if (!vpos) throw new OrderRejectedError('not_found', 'Position not found');
        const tx = await deps.phoenix.buildCloseTx(user.wallet, vpos.market, pct, vpos.id);
        const { reference, kind } = await deps.phoenixTrading.record(user.id, user.wallet, tx);
        const d = tx.details as { size: number; mark_price: number };
        const taker = (await deps.phoenix.listMarkets()).find((m) => m.symbol === vpos.market)?.takerFee ?? 0;
        return c.json(
          {
            reference,
            kind,
            transaction: txDto(tx),
            quote: null,
            position: positionDto(vpos, 'phoenix'),
            estimate: {
              est_fill_price: d.mark_price,
              size: d.size,
              est_realized_pnl_usd: vpos.unrealizedPnlUsd !== null && vpos.size ? (vpos.unrealizedPnlUsd * d.size) / vpos.size : null,
              est_fee_usd: d.size * d.mark_price * taker,
            },
          },
          200,
        );
      }
      const pos = await ownPaperPosition(user.id, id);
      if (pos.status !== 'open') throw new OrderRejectedError('position_not_open', 'This position is not open');
      const tx = (await deps.execution.buildCloseTx(user.wallet, pos.market, pct)) as Parameters<typeof txDto>[0] & { reference: string };
      // Fire and forget: the check-in never delays the close.
      deps.engine.closeRequested(user.id, pos, pct);
      const frac = pct / 100;
      const estFill = pos.markPrice;
      return c.json(
        {
          reference: tx.reference,
          kind: (pct >= 100 ? 'close' : 'reduce') as 'close' | 'reduce',
          transaction: txDto(tx),
          quote: null,
          position: (await dtos(deps.db.asUser(user.id), user.id, [pos]))[0]!,
          estimate: {
            est_fill_price: estFill,
            size: pos.size * frac,
            est_realized_pnl_usd: pos.unrealizedPnlUsd !== null ? pos.unrealizedPnlUsd * frac : null,
            est_fee_usd: estFill !== null ? pos.size * frac * estFill * deps.paper.config.takerFee : null,
          },
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/tx/confirm',
      tags: ['Trading'],
      summary: 'Confirm a built transaction (paper: executes the simulated trade; Phoenix: reads the reported signature from chain)',
      security,
      request: body(ConfirmRequestSchema),
      responses: { 200: json(ConfirmResponseSchema, 'Confirmed'), 404: errorResponse('Unknown reference'), ...tradingErrors },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      const { reference, signature } = c.req.valid('json');
      const pending = await deps.paper.pending(user.id, reference);
      if (!pending) throw new OrderRejectedError('not_found', 'No built transaction with this reference');
      if ((pending as { adapter?: string }).adapter === 'phoenix') {
        const r = await deps.phoenixTrading.confirm(
          user.id,
          user.wallet,
          { ...pending, result: pending.result as unknown as PhoenixConfirmResult | null },
          signature,
        );
        const req = pending.request as { position_id?: string; market: string };
        const reason = c.req.valid('json').reason;
        if (reason && r.status === 'confirmed' && (r.kind === 'close' || r.kind === 'reduce') && req.position_id) {
          const row = (await venueRows(db, user.id, [req.position_id])).get(req.position_id);
          if (row) await saveCloseReason(db, row.id, reason);
        }
        const pos =
          r.status === 'confirmed'
            ? ((await deps.phoenix.getPositions(user.wallet).catch(() => [])).find((p) => p.id === req.position_id || p.market === req.market) ?? null)
            : null;
        return c.json(
          {
            status: r.status,
            simulated: false,
            adapter: 'phoenix',
            reference: r.reference,
            kind: r.kind,
            fill_price: null,
            size: r.size,
            fee_usd: null,
            realized_pnl_usd: null,
            funding_settled_usd: null,
            returned_usd: null,
            decision_id: r.decision_id,
            confirmed_at: r.confirmed_at,
            position: pos ? positionDto(pos, 'phoenix') : null,
            chain: { signature: r.signature, slot: r.slot, block_time: r.block_time, error: r.chain_error ?? null, explorer_url: r.explorer_url },
          },
          200,
        );
      }
      // Plan context for the decision log (process review later). Plain reads, no agent call.
      let followedPlan: boolean | null = null;
      const context: Record<string, unknown> = {};
      if ((pending.kind === 'close' || pending.kind === 'reduce') && pending.position_id) {
        const [thesis, pos] = await Promise.all([loadThesis(db, pending.position_id), deps.paper.getPosition(user.id, pending.position_id)]);
        context.thesis_present = Boolean(thesis);
        context.unrealized_pnl_before_usd = pos?.unrealizedPnlUsd ?? null;
        if (thesis && pos) {
          const now = deps.now();
          const hit = thesis.invalidations.some((i) => i.status === 'hit');
          const ends = horizonEndsAt(thesis.horizon, pos.openedAt);
          const horizon = ends !== null && now.getTime() >= new Date(ends).getTime();
          const target =
            thesis.target !== null && pos.markPrice !== null && (pos.side === 'long' ? pos.markPrice >= thesis.target : pos.markPrice <= thesis.target);
          Object.assign(context, { invalidation_hit: hit, horizon_reached: horizon, target_reached: target });
          followedPlan = hit || horizon || target;
        }
      }
      const r = await deps.paper.confirm(user.id, reference, { followedPlan, context });
      const reason = c.req.valid('json').reason;
      if (reason && (r.kind === 'close' || r.kind === 'reduce')) await saveCloseReason(db, r.position_id, reason);
      const pos = await deps.paper.getPosition(user.id, r.position_id);
      const { decision_id, ...rest } = r;
      return c.json(
        {
          status: 'confirmed' as const,
          adapter: 'paper',
          ...rest,
          decision_id,
          position: pos ? (await dtos(db, user.id, [pos]))[0]! : null,
          chain: null,
        },
        200,
      );
    },
  );

  // ---------------------------------------------------------------- positions and portfolio

  app.openapi(
    createRoute({
      method: 'get',
      path: '/positions',
      tags: ['Portfolio'],
      summary: 'Positions with liquidation price and margin health',
      security,
      description: 'Money fields follow the hide_pnl setting (null with hidden: true); ?reveal=true shows them for this call. Liquidation price, distance and margin health are always shown.',
      request: { query: z.object({ status: z.enum(['open', 'closed', 'all']).default('open') }).merge(RevealQuery) },
      responses: { 200: json(z.object({ adapter: z.string(), positions: z.array(PositionSchema) }), 'Positions'), ...authErrors },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      const q = c.req.valid('query');
      if (isPaper) {
        const positions = await deps.paper.listPositions(user.id, q.status);
        return c.json({ adapter: deps.execution.id, positions: await maskedDtos(db, user.id, positions, isReveal(q)) }, 200);
      }
      const open = q.status === 'closed' ? [] : await venuePositions(user);
      let closed: PaperPosition[] = [];
      if (q.status !== 'open') {
        // Closed live positions come from the trade record; bring it up to date first (briefly).
        await deps.record.refresh(user.id, { waitMs: 3000 });
        closed = (await deps.record.closed(user.id, { account: 'live', limit: 200 })).map((r) => recordPosition(r, user.wallet));
      }
      const out = [...(await maskedDtos(db, user.id, open, isReveal(q))), ...(await maskedDtos(db, user.id, closed, isReveal(q), 'phoenix'))];
      return c.json({ adapter: deps.execution.id, positions: out }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/positions/{id}',
      tags: ['Portfolio'],
      summary: 'One position',
      security,
      request: { params: IdParam, query: RevealQuery },
      responses: { 200: json(PositionSchema, 'Position'), 404: errorResponse('Not found'), ...authErrors },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      const { id } = c.req.valid('param');
      const reveal = isReveal(c.req.valid('query'));
      if (!isPaper) {
        const rec = await deps.record.record(user.id, id);
        if (rec && rec.account === 'live') return c.json((await maskedDtos(db, user.id, [recordPosition(rec, user.wallet)], reveal, 'phoenix'))[0]!, 200);
        const p = (await deps.execution.getPositions(user.wallet)).find((x) => x.id === id);
        if (!p) throw new OrderRejectedError('not_found', 'Position not found');
        return c.json((await maskedDtos(db, user.id, [p], reveal))[0]!, 200);
      }
      const p = await ownPaperPosition(user.id, id);
      return c.json((await maskedDtos(db, user.id, [p], reveal))[0]!, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/portfolio',
      tags: ['Portfolio'],
      summary: 'Reframed portfolio: P&L over each thesis horizon, portfolio-level result, moves against typical volatility, liquidation distance',
      description:
        'Account and positions as before, plus `reframed`. Money fields follow hide_pnl (show | positions | all): hidden ones are null and `hidden` is true; ?reveal=true shows them for this one call. Long-horizon positions are grouped in reframed.long_term and their per-position P&L stays hidden. Risk is never hidden: liquidation price and distance, margin health and high-severity alerts always come back.',
      security,
      request: { query: RevealQuery },
      responses: { 200: json(PortfolioSchema, 'Portfolio'), ...authErrors },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      const reveal = isReveal(c.req.valid('query'));
      const settings = await loadSettings(db, user.id);
      const now = deps.now();
      let account: Record<string, unknown> & { equity_usd: number | null; total_pnl_usd: number | null; total_pnl_pct: number | null; unrealized_pnl_usd: number | null; margin_used_usd: number | null };
      let positions: Array<Position | PaperPosition>;
      if (isPaper) {
        account = await paperAccount(user.id);
        positions = await deps.paper.listPositions(user.id, 'open');
      } else {
        const [a, ps] = await Promise.all([deps.execution.getAccount(user.wallet), venuePositions(user)]);
        positions = ps;
        account = {
          starting_balance_usd: null,
          cash_balance_usd: a.freeCollateralUsd,
          equity_usd: a.collateralUsd,
          margin_used_usd: a.marginUsedUsd,
          available_to_trade_usd: a.freeCollateralUsd,
          unrealized_pnl_usd: a.unrealizedPnlUsd ?? null,
          realized_pnl_usd: null,
          fees_paid_usd: null,
          funding_paid_usd: null,
          total_pnl_usd: null,
          total_pnl_pct: null,
          margin_health: a.health,
          risk_tier: a.riskTier ?? null,
        };
      }
      const plain = await dtos(db, user.id, positions);
      const reframed = await reframe({ db, feed: deps.feed, userId: user.id, settings, reveal, now, positions: plain, account, rowIds: await rowIdsFor(db, user.id, positions) });
      const acctLevel = reveal ? 'show' : settings.hide_pnl;
      const masked = plain.map((d) => maskPosition(d, effectiveLevel(settings.hide_pnl, { longTerm: d.horizon_class === 'long', reveal })));
      return c.json(
        {
          adapter: deps.execution.id,
          simulated: isPaper,
          as_of: now.toISOString(),
          hide_pnl: settings.hide_pnl,
          hidden: acctLevel !== 'show' || masked.some((p) => p.hidden),
          revealed: reveal,
          account: maskAccount(account, acctLevel) as z.infer<typeof PortfolioSchema>['account'],
          open_positions: positions.length,
          positions: masked,
          reframed,
        },
        200,
      );
    },
  );

  // ---------------------------------------------------------------- practice account reset

  app.openapi(
    createRoute({
      method: 'post',
      path: '/paper/reset',
      tags: ['Portfolio'],
      summary: 'Start the practice account over: removes open practice positions and their plans, restores the starting balance',
      description: `Practice (paper adapter) only; 501 not_enabled on Phoenix. No body. Realized P&L, fees and funding go back to zero. Closed positions, decisions, alerts and recaps stay as history. At most ${PAPER_RESETS_PER_DAY} resets per rolling 24 hours (429 reset_limit). account has the same shape as GET /portfolio's account (hide_pnl applies).`,
      security,
      responses: {
        200: json(
          z
            .object({
              account: PortfolioSchema.shape.account,
              removed_positions: z.number().openapi({ description: 'Open practice positions removed' }),
              resets_left_today: z.number(),
            })
            .openapi('PaperReset'),
          'Fresh practice account',
        ),
        429: errorResponse('Too many resets today (code reset_limit)'),
        501: errorResponse('Not a practice account (Phoenix adapter)'),
        ...authErrors,
      },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      if (!isPaper) throw new AdapterNotEnabledError(deps.execution.id, 'reset', 'Only practice accounts can be reset');
      const now = deps.now();
      const since = now.getTime() - 86400_000;
      const st = await db.query<{ value: { at?: string[] } }>(`select value from trigger_state where user_id = $1 and key = 'paper_resets'`, [user.id]);
      const recent = (st.rows[0]?.value.at ?? []).filter((t) => new Date(t).getTime() > since);
      if (recent.length >= PAPER_RESETS_PER_DAY) {
        throw new HTTPException(429, { res: c.json({ error: { code: 'reset_limit', message: `At most ${PAPER_RESETS_PER_DAY} resets a day. Try again later.` } }, 429) });
      }
      const r = await deps.paper.reset(user.id);
      recent.push(now.toISOString());
      await db.query(
        `insert into trigger_state (user_id, key, value, updated_at) values ($1, 'paper_resets', $2, $3)
         on conflict (user_id, key) do update set value = excluded.value, updated_at = excluded.updated_at`,
        [user.id, JSON.stringify({ at: recent }), now.toISOString()],
      );
      const settings = await loadSettings(db, user.id);
      return c.json(
        {
          account: maskAccount(await paperAccount(user.id), settings.hide_pnl) as z.infer<typeof PortfolioSchema>['account'],
          removed_positions: r.removedPositions,
          resets_left_today: PAPER_RESETS_PER_DAY - recent.length,
        },
        200,
      );
    },
  );

  // ---------------------------------------------------------------- thesis

  app.openapi(
    createRoute({
      method: 'get',
      path: '/positions/{id}/thesis',
      tags: ['Thesis'],
      summary: 'The thesis and invalidation conditions for a position (null when none was recorded)',
      security,
      request: { params: IdParam },
      responses: {
        200: json(z.object({ position_id: z.string(), thesis: ThesisSchema.nullable() }), 'Thesis or null'),
        404: errorResponse('Position not found'),
        ...authErrors,
      },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      const { id } = c.req.valid('param');
      const { rowId } = await ownPlanPosition(user, id, false);
      const thesis = rowId ? await loadThesis(db, rowId) : null;
      return c.json({ position_id: id, thesis: thesis ? { ...thesis, position_id: id } : null }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/positions/{id}/thesis',
      tags: ['Thesis'],
      summary: 'Save (confirm) the thesis: reasoning, horizon, target and typed invalidation conditions',
      description:
        'Replaces any existing thesis and its conditions. This is the only call that saves a thesis. Works for practice positions (uuid) and live Phoenix positions (ids like phoenix:0:SOL); the agent watches both the same way. A Phoenix position\'s horizon and time conditions count from when sine first saw it (Phoenix does not report an open time).',
      security,
      request: { params: IdParam, ...body(ThesisInputSchema) },
      responses: { 200: json(ThesisSchema, 'Saved thesis'), 400: errorResponse('Invalid thesis'), 404: errorResponse('Position not found'), ...authErrors },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      const { id } = c.req.valid('param');
      const { rowId } = await ownPlanPosition(user, id, true);
      return c.json({ ...(await saveThesis(db, rowId!, c.req.valid('json'), deps.now())), position_id: id }, 200);
    },
  );

  const DraftSchema = z
    .object({
      saved: z.literal(false),
      drafter: z.string(),
      draft: z.object({
        reasoning: z.string(),
        horizon: z.object({ days: z.number().optional(), until: z.string().optional() }).nullable(),
        target: z.number().nullable(),
        invalidations: z.array(
          z.object({
            type: z.enum(['price_level', 'time_elapsed', 'funding_above', 'oi_drop', 'custom_text']),
            params: z.record(z.string(), z.any()),
            origin: z.enum(['from_text', 'suggested']),
            why: z.string(),
          }),
        ),
      }),
      notes: z.array(z.string()),
    })
    .openapi('ThesisDraft');

  app.openapi(
    createRoute({
      method: 'post',
      path: '/positions/{id}/thesis/draft',
      tags: ['Thesis'],
      summary: "Structure the user's free text into a draft thesis with suggested invalidations. Saves nothing.",
      security,
      request: { params: IdParam, ...body(z.object({ text: z.string().min(1).max(4000) }).openapi('ThesisDraftRequest')) },
      responses: { 200: json(DraftSchema, 'Draft (not saved)'), 404: errorResponse('Position not found'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const { id } = c.req.valid('param');
      const { pos } = await ownPlanPosition(user, id, false);
      const point = await deps.feed.point(pos.market).catch(() => null);
      const d = await deps.drafter.draft({
        userId: user.id,
        text: c.req.valid('json').text,
        market: pos.market,
        side: pos.side,
        entryPrice: pos.entryPrice,
        markPrice: pos.markPrice,
        liqPrice: pos.liqPrice,
        dailyStdevPct: point?.dailyStdevPct ?? null,
      });
      return c.json(
        { saved: false as const, drafter: d.drafter, draft: { reasoning: d.reasoning, horizon: d.horizon, target: d.target, invalidations: d.invalidations }, notes: d.notes },
        200,
      );
    },
  );

  // ---------------------------------------------------------------- settings and triggers

  app.openapi(
    createRoute({
      method: 'get',
      path: '/settings',
      tags: ['Settings'],
      summary: 'Agent settings: every switch and trigger threshold',
      security,
      responses: { 200: json(SettingsSchema, 'Settings'), ...authErrors },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      return c.json(await loadSettings(db, user.id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: '/settings',
      tags: ['Settings'],
      summary: 'Update any subset of settings; trigger thresholds merge per trigger',
      security,
      request: body(SettingsUpdateSchema),
      responses: { 200: json(SettingsSchema, 'Updated settings'), 400: errorResponse('Invalid settings'), ...authErrors },
    }),
    async (c) => {
      const { user, db } = await requireUser(c, deps);
      return c.json(await updateSettings(db, user.id, c.req.valid('json'), deps.now()), 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/triggers',
      tags: ['Agent'],
      summary: 'Triggers that fired for you, newest first, with the data snapshot each one used',
      description: 'Raw engine output. The agent feed with written messages is GET /agent/feed (milestone 3).',
      security,
      request: { query: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }) },
      responses: { 200: json(z.object({ triggers: z.array(TriggerSchema) }), 'Triggers'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      return c.json({ triggers: await deps.engine.recent(user.id, c.req.valid('query').limit) }, 200);
    },
  );

  // ---------------------------------------------------------------- venue (Phoenix)

  const VenuePositionsSchema = z
    .object({
      venue: z.literal('phoenix'),
      read_only: z.literal(true),
      wallet: z.string(),
      registered: z.boolean().openapi({ description: 'Whether the wallet has a Phoenix trader account' }),
      building_enabled: z.boolean().openapi({ description: 'Whether this server builds Phoenix transactions (needs a Solana RPC; off offline)' }),
      account: z.object({
        equity_usd: z.number(),
        margin_used_usd: z.number(),
        free_collateral_usd: z.number(),
        unrealized_pnl_usd: z.number().nullable(),
        margin_health: z.number(),
        risk_tier: z.string().nullable(),
      }),
      positions: z.array(PositionSchema),
    })
    .openapi('VenueAccount');

  app.openapi(
    createRoute({
      method: 'get',
      path: '/venue/account',
      tags: ['Venue'],
      summary: "Your wallet's real Phoenix account and positions (read-only)",
      security,
      responses: { 200: json(VenuePositionsSchema, 'Phoenix account'), 502: errorResponse('Phoenix unavailable'), ...authErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const [a, positions, st] = await Promise.all([
        deps.phoenix.getAccount(user.wallet),
        deps.phoenix.getPositions(user.wallet),
        deps.phoenix.accountState(user.wallet),
      ]);
      return c.json(
        {
          venue: 'phoenix' as const,
          read_only: true as const,
          wallet: user.wallet,
          registered: st.registered,
          building_enabled: deps.phoenix.buildingEnabled,
          account: {
            equity_usd: a.collateralUsd,
            margin_used_usd: a.marginUsedUsd,
            free_collateral_usd: a.freeCollateralUsd,
            unrealized_pnl_usd: a.unrealizedPnlUsd ?? null,
            margin_health: a.health,
            risk_tier: a.riskTier ?? null,
          },
          positions: positions.map((p) => positionDto(p, 'phoenix')),
        },
        200,
      );
    },
  );

  const VenueTxSchema = z
    .object({
      transaction: UnsignedTxSchema,
      details: z.record(z.string(), z.any()),
      submit_to: z
        .string()
        .nullable()
        .openapi({ description: 'null: the wallet sends it to Solana itself. Registration: POST the wallet-signed transaction here (Phoenix adds its signature and sends it). sine never sends.' }),
    })
    .openapi('VenueTx');
  const venueErrors = { 400: errorResponse('Rejected (code says why)'), ...authErrors, 501: errorResponse('Phoenix building is off (offline or no Solana RPC)'), 502: errorResponse('Phoenix unavailable') };

  app.openapi(
    createRoute({
      method: 'post',
      path: '/venue/register/build',
      tags: ['Venue'],
      summary: 'Build the unsigned Phoenix registration transaction for a new wallet',
      description:
        "Phoenix's no-referral onboarding. The wallet signs as fee payer; Phoenix's onboarder signs too, which Phoenix's API does when the client submits the wallet-signed transaction to submit_to. Most users can simply register at phoenix.trade instead.",
      security,
      responses: { 200: json(VenueTxSchema, 'Unsigned registration transaction'), ...venueErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const tx = await deps.phoenix.buildRegisterTx(user.wallet);
      return c.json({ transaction: txDto(tx), details: tx.details, submit_to: tx.submitTo }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/venue/deposit/build',
      tags: ['Venue'],
      summary: 'Build an unsigned USDC deposit into your Phoenix cross-margin account',
      description: 'Real funds on Solana mainnet. Capped by PHOENIX_MAX_DEPOSIT_USD when that is set. The wallet signs and sends it; check it with GET /venue/tx/{signature}.',
      security,
      request: body(z.object({ amount_usd: z.number().positive().openapi({ example: 5 }) }).openapi('DepositRequest')),
      responses: { 200: json(VenueTxSchema, 'Unsigned deposit transaction'), ...venueErrors },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const tx = await deps.phoenix.buildDepositTx(user.wallet, c.req.valid('json').amount_usd);
      return c.json({ transaction: txDto(tx), details: tx.details, submit_to: null }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/venue/tx/{signature}',
      tags: ['Venue'],
      summary: 'Read a transaction your wallet sent (deposit, registration) from chain',
      security,
      request: { params: z.object({ signature: z.string().openapi({ param: { name: 'signature', in: 'path' } }) }) },
      responses: {
        200: json(
          z
            .object({
              signature: z.string(),
              status: z.enum(['not_found', 'processed', 'confirmed', 'finalized', 'failed']),
              slot: z.number().nullable(),
              block_time: z.string().nullable(),
              error: z.any(),
              fee_payer_is_wallet: z.boolean().nullable(),
              explorer_url: z.string(),
            })
            .openapi('ChainTxStatus'),
          'Status',
        ),
        ...venueErrors,
      },
    }),
    async (c) => {
      const { user } = await requireUser(c, deps);
      const { signature } = c.req.valid('param');
      if (!isSignature(signature)) throw new OrderRejectedError('invalid_signature', 'signature must be a base58 transaction signature');
      if (!deps.solana) throw new AdapterNotEnabledError('phoenix', 'readTransaction', 'No Solana RPC configured (or offline)');
      const tx = await deps.solana.getTransaction(signature);
      if (tx) {
        return c.json(
          {
            signature,
            status: tx.err === null ? ('confirmed' as const) : ('failed' as const),
            slot: tx.slot,
            block_time: tx.block_time,
            error: tx.err,
            fee_payer_is_wallet: tx.fee_payer === user.wallet,
            explorer_url: explorerUrl(signature),
          },
          200,
        );
      }
      const st = await deps.solana.signatureState(signature);
      return c.json(
        { signature, status: st.err ? ('failed' as const) : st.state, slot: null, block_time: null, error: st.err, fee_payer_is_wallet: null, explorer_url: explorerUrl(signature) },
        200,
      );
    },
  );
}
