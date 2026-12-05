/**
 * API shapes for auth, trading, positions, portfolio, thesis and triggers. The zod schemas are
 * the OpenAPI contract. Field names use standard trading terms; units are in the names
 * (_usd dollars, _pct percent where 5 = 5%), times are ISO 8601 UTC.
 */
import { z } from '@hono/zod-openapi';
import type { PaperPosition } from '../perps/paper/adapter.js';
import type { Position, Quote, UnsignedTx } from '../perps/types.js';

const num = z.number();
const nnum = z.number().nullable();

export const ErrorSchema = z
  .object({ error: z.object({ code: z.string(), message: z.string() }) })
  .openapi('Error');

export const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: ErrorSchema } },
});

export const authErrors = {
  401: errorResponse('Missing, invalid or expired session token'),
} as const;

export const security = [{ bearerAuth: [] }];

// ---------------------------------------------------------------- auth

export const NonceRequestSchema = z
  .object({ wallet: z.string().min(32).max(44).openapi({ description: 'Solana wallet address (base58)', example: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin' }) })
  .openapi('NonceRequest');

export const NonceResponseSchema = z
  .object({
    nonce: z.string(),
    message: z.string().openapi({ description: 'Sign these exact UTF-8 bytes with the wallet (signMessage)' }),
    expires_at: z.string(),
  })
  .openapi('NonceResponse');

export const VerifyRequestSchema = z
  .object({
    wallet: z.string().min(32).max(44),
    nonce: z.string(),
    signature: z.string().openapi({ description: 'ed25519 signature of the message, base58 (default) or base64' }),
    signature_encoding: z.enum(['base58', 'base64']).optional(),
  })
  .openapi('VerifyRequest');

export const SessionSchema = z
  .object({
    token: z.string().openapi({ description: 'Send as Authorization: Bearer <token>' }),
    token_type: z.literal('Bearer'),
    expires_at: z.string(),
    user: z.object({ id: z.string(), wallet: z.string() }),
    new_user: z.boolean(),
  })
  .openapi('Session');

export const MeSchema = z.object({ id: z.string(), wallet: z.string() }).openapi('Me');

// ---------------------------------------------------------------- trading

export const OrderRequestSchema = z
  .object({
    market: z.string().openapi({ example: 'SOL' }),
    side: z.enum(['long', 'short']),
    collateral_usd: z.number().positive().openapi({ example: 100, description: 'Margin the user puts in, USD' }),
    leverage: z.number().positive().openapi({ example: 3 }),
    slippage_pct: z.number().min(0).max(10).optional().openapi({ description: 'Reject at confirm if the fill moved more than this from the quote' }),
  })
  .openapi('OrderRequest');

export const QuoteSchema = z
  .object({
    adapter: z.string(),
    simulated: z.boolean(),
    market: z.string(),
    side: z.enum(['long', 'short']),
    leverage: num,
    collateral_usd: num,
    mark_price: nnum,
    est_fill_price: num,
    size: num.openapi({ description: 'Base units' }),
    notional_usd: num,
    fee_usd: num,
    liquidation_price: num,
    liquidation_distance_pct: nnum,
    maintenance_margin_usd: nnum,
    margin_health: nnum.openapi({ description: '1 = no maintenance margin used, 0 = at liquidation' }),
  })
  .openapi('Quote');

export const UnsignedTxSchema = z
  .object({
    transaction: z.string().openapi({
      description: 'Base64 unsigned transaction for the wallet. Paper: a simulated payload prefixed "sine-paper-sim:" that must not be signed or sent.',
    }),
    simulated: z.boolean(),
    network: z.enum(['paper', 'solana-devnet', 'solana-mainnet']),
    adapter: z.string(),
    description: z.string().openapi({ description: 'What the transaction does, with amounts. Show it before the wallet signs.' }),
    expires_at: z.string().nullable().openapi({ description: 'Phoenix: the blockhash expires about a minute after building; build again if signing takes longer' }),
    signers: z.array(z.string()).openapi({ description: 'Accounts that must sign, fee payer (the wallet) first. Empty for paper.' }),
    last_valid_block_height: z.string().nullable(),
    simulation: z
      .object({ ok: z.boolean(), err: z.any(), units_consumed: nnum, logs: z.array(z.string()) })
      .nullable()
      .openapi({ description: 'Read-only simulation of the unsigned transaction at build time (Phoenix). null for paper.' }),
  })
  .openapi('UnsignedTx');

export const BuildResponseSchema = z
  .object({
    reference: z.string().openapi({ description: 'Pass to POST /tx/confirm' }),
    kind: z.enum(['open', 'add', 'close', 'reduce']),
    transaction: UnsignedTxSchema,
    quote: QuoteSchema.nullable(),
  })
  .openapi('BuildResponse');

export const CloseRequestSchema = z
  .object({ pct: z.number().gt(0).max(100).default(100).openapi({ description: 'Percent of the position to close (100 = all)' }) })
  .openapi('CloseRequest');

export const PositionSchema = z
  .object({
    id: z.string(),
    adapter: z.string(),
    simulated: z.boolean(),
    market: z.string(),
    side: z.enum(['long', 'short']),
    status: z.enum(['open', 'closed', 'liquidated']),
    size: num,
    entry_price: num,
    mark_price: nnum,
    leverage: num,
    collateral_usd: nnum.openapi({ description: 'null when numbers are hidden (hide_pnl = all)' }),
    notional_usd: nnum,
    unrealized_pnl_usd: nnum,
    unrealized_pnl_pct: nnum.openapi({ description: 'Unrealized P&L as percent of collateral' }),
    liquidation_price: nnum,
    liquidation_distance_pct: nnum.openapi({ description: 'How far price can move against the position before liquidation' }),
    margin_health: nnum.openapi({ description: '1 = no maintenance margin used, 0 = at liquidation' }),
    maintenance_margin_usd: nnum,
    funding_paid_usd: nnum.openapi({ description: 'Funding paid so far; negative means received' }),
    fees_paid_usd: nnum,
    realized_pnl_usd: nnum,
    risk_tier: z.string().nullable(),
    has_thesis: z.boolean(),
    horizon_class: z.enum(['short', 'medium', 'long']).nullable(),
    opened_at: z.string().nullable(),
    closed_at: z.string().nullable(),
    close_price: nnum,
    close_reason: z.enum(['user', 'liquidation']).nullable(),
    hidden: z.boolean().openapi({
      description:
        'true when money fields are nulled by the hide_pnl setting (or because the position has a long horizon). Liquidation price, distance and margin health are never hidden. Pass ?reveal=true to show them for one call.',
    }),
  })
  .openapi('Position');
export type PositionDto = z.infer<typeof PositionSchema>;

export const CloseBuildResponseSchema = BuildResponseSchema.extend({
  position: PositionSchema,
  estimate: z.object({
    est_fill_price: nnum,
    size: num,
    est_realized_pnl_usd: nnum,
    est_fee_usd: nnum,
  }),
}).openapi('CloseBuildResponse');

export const ConfirmRequestSchema = z
  .object({
    reference: z.string().uuid(),
    signature: z
      .string()
      .optional()
      .openapi({ description: 'Phoenix: the signature the wallet returned after sending. sine reads the transaction from chain. Not used for paper.' }),
  })
  .openapi('ConfirmRequest');

export const ConfirmResponseSchema = z
  .object({
    status: z.enum(['confirmed', 'pending', 'failed']).openapi({
      description: 'Paper is always confirmed. Phoenix: pending until the transaction is confirmed on chain (call again), failed if it landed with an error.',
    }),
    simulated: z.boolean(),
    adapter: z.string(),
    reference: z.string(),
    kind: z.enum(['open', 'add', 'close', 'reduce']),
    fill_price: nnum.openapi({ description: 'Paper fill. null on Phoenix (see the position entry price).' }),
    size: nnum,
    fee_usd: nnum,
    realized_pnl_usd: nnum,
    funding_settled_usd: nnum,
    returned_usd: nnum,
    decision_id: z.string().nullable(),
    confirmed_at: z.string().nullable(),
    position: PositionSchema.nullable(),
    chain: z
      .object({ signature: z.string(), slot: z.number().nullable(), block_time: z.string().nullable(), error: z.any(), explorer_url: z.string() })
      .nullable()
      .openapi({ description: 'Phoenix: the transaction as read from chain. null for paper.' }),
  })
  .openapi('ConfirmResponse');

const ReframedPositionSchema = z
  .object({
    position_id: z.string(),
    market: z.string(),
    side: z.enum(['long', 'short']),
    group: z.enum(['active', 'long_term']),
    hidden: z.boolean(),
    horizon: z
      .object({
        class: z.enum(['short', 'medium', 'long']).nullable(),
        ends_at: z.string().nullable(),
        elapsed_days: nnum,
        total_days: nnum,
        elapsed_pct: nnum,
        reached: z.boolean(),
      })
      .nullable()
      .openapi({ description: 'From the thesis; null when no horizon was recorded' }),
    pnl_over_horizon: z.object({ usd: nnum, pct_of_collateral: nnum, sentence: z.string().nullable() }),
    move: z.object({
      since_entry_pct: nnum,
      daily_stdev_pct: nnum,
      in_daily_stdevs: nnum.openapi({ description: 'Move since entry in typical moves for the holding period (stdev x sqrt(days))' }),
      within_typical_range: z.boolean().nullable(),
      sentence: z.string().nullable(),
    }),
    liquidation: z.object({
      price: nnum,
      distance_pct: nnum,
      distance_in_daily_stdevs: nnum,
      level: z.enum(['ok', 'warn', 'critical', 'unknown']),
      sentence: z.string(),
    }),
  })
  .openapi('ReframedPosition');

export const ReframedSchema = z
  .object({
    portfolio: z.object({
      equity_usd: nnum,
      total_pnl_usd: nnum,
      total_pnl_pct: nnum,
      open_pnl_usd: nnum,
      open_pnl_pct_of_margin: nnum,
      hidden: z.boolean(),
      sentence: z.string(),
    }),
    positions: z.array(ReframedPositionSchema),
    long_term: z.object({ count: z.number(), open_pnl_usd: nnum, open_pnl_pct_of_margin: nnum, hidden: z.boolean(), note: z.string() }),
    plan_score: z
      .object({
        window_days: z.number(),
        closes_with_plan: z.number().openapi({ description: 'Closes (full or partial) in the window made while the position had a plan' }),
        followed: z.number().openapi({ description: 'Of those, how many followed the plan: a line you set was hit, the horizon had passed or the target was reached' }),
        sentence: z.string().nullable().openapi({ description: 'For example "You followed your plan on 4 of 5 closes." null when there are none' }),
      })
      .openapi('PlanScore'),
    risk: z
      .object({
        never_hidden: z.literal(true),
        positions_near_liquidation: z.array(z.object({ position_id: z.string(), market: z.string(), distance_pct: nnum, level: z.enum(['warn', 'critical']) })),
        high_severity_alerts: z.array(z.object({ message_id: z.string(), kind: z.string(), position_id: z.string().nullable(), created_at: z.string(), body: z.string() })),
      })
      .openapi({ description: 'Shown whatever hide_pnl says' }),
  })
  .openapi('ReframedPortfolio');

export const PortfolioSchema = z
  .object({
    adapter: z.string(),
    simulated: z.boolean(),
    as_of: z.string(),
    account: z.object({
      starting_balance_usd: nnum,
      cash_balance_usd: nnum.openapi({ description: 'Free collateral not locked in positions. null when hidden (hide_pnl = all)' }),
      equity_usd: nnum.openapi({ description: 'Cash plus position collateral, unrealized P&L and funding. null when hidden' }),
      margin_used_usd: nnum.openapi({ description: 'Margin (collateral) locked in open positions' }),
      available_to_trade_usd: nnum.openapi({
        description: 'Funds free to put up as margin on a new position (opening fees come out of this too). Paper: the cash balance. Phoenix: withdrawable collateral',
      }),
      unrealized_pnl_usd: nnum,
      realized_pnl_usd: nnum,
      fees_paid_usd: nnum,
      funding_paid_usd: nnum,
      total_pnl_usd: nnum.openapi({ description: 'Equity minus starting balance' }),
      total_pnl_pct: nnum,
      margin_health: num,
      risk_tier: z.string().nullable(),
    }),
    open_positions: z.number(),
    positions: z.array(PositionSchema),
    hide_pnl: z.enum(['show', 'positions', 'all']).openapi({ description: 'The setting in force' }),
    hidden: z.boolean().openapi({ description: 'true when any money field in this response is hidden' }),
    revealed: z.boolean().openapi({ description: 'true when ?reveal=true was passed' }),
    reframed: ReframedSchema,
  })
  .openapi('Portfolio');

export const TriggerSchema = z
  .object({
    id: z.string(),
    kind: z.string(),
    severity: z.string(),
    position_id: z.string().nullable(),
    fired_at: z.string(),
    notify: z.boolean(),
    notify_reason: z.string().nullable(),
    data_snapshot: z.record(z.string(), z.any()),
  })
  .openapi('Trigger');

// ---------------------------------------------------------------- mapping

const round = (x: number | null | undefined, dp: number) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toFixed(dp)));

export function positionDto(
  p: Position | PaperPosition,
  adapter: string,
  extra: { hasThesis?: boolean; horizonClass?: 'short' | 'medium' | 'long' | null } = {},
): PositionDto {
  const pp = p as Partial<PaperPosition>;
  return {
    id: p.id,
    adapter,
    simulated: adapter === 'paper',
    market: p.market,
    side: p.side,
    status: pp.status ?? 'open',
    size: p.size,
    entry_price: p.entryPrice,
    mark_price: p.markPrice,
    leverage: round(p.leverage, 4) ?? 0,
    collateral_usd: round(p.collateralUsd, 6) ?? 0,
    notional_usd: round(p.notionalUsd, 6),
    unrealized_pnl_usd: round(p.unrealizedPnlUsd, 6),
    unrealized_pnl_pct: p.unrealizedPnlUsd !== null && p.collateralUsd ? round((p.unrealizedPnlUsd / p.collateralUsd) * 100, 4) : null,
    liquidation_price: round(p.liqPrice, 6),
    liquidation_distance_pct: round(p.liqDistancePct, 4),
    margin_health: round(p.marginHealth, 6),
    maintenance_margin_usd: round(p.maintenanceMarginUsd, 6),
    funding_paid_usd: round(p.fundingPaidUsd, 6),
    fees_paid_usd: round(p.feesPaidUsd, 6),
    realized_pnl_usd: round(pp.realizedPnlUsd, 6),
    risk_tier: p.riskTier ?? null,
    has_thesis: extra.hasThesis ?? false,
    horizon_class: extra.horizonClass ?? null,
    opened_at: p.openedAt,
    closed_at: pp.closedAt ?? null,
    close_price: pp.closePrice ?? null,
    close_reason: pp.closeReason ?? null,
    hidden: false,
  };
}

export function quoteDto(
  q: Quote & Partial<{ maintenanceMarginUsd: number; liqDistancePct: number; marginHealth: number; markPrice: number; collateralUsd: number }>,
  adapter: string,
  collateralUsd: number,
) {
  return {
    adapter,
    simulated: adapter === 'paper',
    market: q.market,
    side: q.side,
    leverage: q.leverage,
    collateral_usd: q.collateralUsd ?? collateralUsd,
    mark_price: q.markPrice ?? null,
    est_fill_price: q.estFillPrice,
    size: q.sizeBase,
    notional_usd: q.notionalUsd,
    fee_usd: q.feesUsd,
    liquidation_price: q.liqPrice,
    liquidation_distance_pct: q.liqDistancePct ?? (q.estFillPrice ? Math.abs((q.estFillPrice - q.liqPrice) / q.estFillPrice) * 100 : null),
    maintenance_margin_usd: q.maintenanceMarginUsd ?? null,
    margin_health: q.marginHealth ?? null,
  };
}

export function txDto(t: UnsignedTx & Partial<{ signers: string[]; lastValidBlockHeight: string; simulation: { ok: boolean; err: unknown; units_consumed: number | null; logs: string[] } }>) {
  return {
    transaction: t.transaction,
    simulated: t.simulated,
    network: t.network,
    adapter: t.adapter,
    description: t.description,
    expires_at: t.expiresAt,
    signers: t.signers ?? [],
    last_valid_block_height: t.lastValidBlockHeight ?? null,
    simulation: t.simulation ?? null,
  };
}
