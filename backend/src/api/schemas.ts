/**
 * API shapes for auth, trading, positions, portfolio, thesis and triggers. The zod schemas are
 * the OpenAPI contract. Field names use standard trading terms; units are in the names
 * (_usd dollars, _pct percent where 5 = 5%), times are ISO 8601 UTC.
 */
import { z } from '@hono/zod-openapi';
import type { PaperPosition } from '../perps/paper/adapter.js';
import type { Position, Quote, UnsignedTx } from '../perps/types.js';
import type { TradeRecord } from '../record/service.js';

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
    realized_pnl_usd: nnum.openapi({
      description: 'Closed: the result after fees and funding (net); when result_quality is estimate, the price result before fees and funding. Open: realized so far.',
    }),
    risk_tier: z.string().nullable(),
    has_thesis: z.boolean(),
    horizon_class: z.enum(['short', 'medium', 'long']).nullable(),
    opened_at: z.string().nullable(),
    closed_at: z.string().nullable(),
    close_price: nnum,
    close_reason: z.enum(['user', 'liquidation']).nullable(),
    result_quality: z
      .enum(['exact', 'estimate', 'unknown'])
      .nullable()
      .openapi({
        description:
          'Closed positions: exact (from fills: practice, or the venue\'s own position history), estimate (worked out by sine from entry, size and the last price it saw; fees and funding unknown) or unknown. null while open.',
      }),
    fees_usd: nnum.openapi({ description: 'Closed: fees paid over the whole position. null while open or unless exact' }),
    funding_usd: nnum.openapi({ description: 'Closed: funding paid over the whole position (negative = received). null while open or unless exact' }),
    exit_price: nnum.openapi({ description: 'Closed: average exit price (estimate: the price sine used)' }),
    max_leverage: nnum.openapi({ description: 'Highest leverage seen while open; null when not known (imported live trades)' }),
    had_plan: z.boolean().openapi({ description: 'A plan was recorded for this position' }),
    playbook_id: z.string().nullable(),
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
    reason: z
      .string()
      .max(140)
      .optional()
      .openapi({ description: "Close or reduce: the trader's own one-tap reason for closing, kept for the debrief" }),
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
      margin_health: num.openapi({
        description:
          '1 minus maintenance margin over the collateral backing it, for the part of the account closest to liquidation: the Phoenix margin account, or the practice position (isolated). 0 = liquidation starts; lower is riskier. Never hidden.',
      }),
      risk_tier: z.string().nullable().openapi({ description: 'Phoenix riskTier of the worst margin account (safe, atRisk, cancellable, liquidatable, backstopLiquidatable, highRisk); null for practice' }),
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
  extra: {
    hasThesis?: boolean;
    horizonClass?: 'short' | 'medium' | 'long' | null;
    /** The trade record of a closed position (agent/record): result, fees, funding, quality. */
    record?: TradeRecord | null;
    playbookId?: string | null;
    maxLeverage?: number | null;
  } = {},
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
    // Closed: the record's result (net of fees and funding when known); open: what was realized so far.
    realized_pnl_usd: round(extra.record ? extra.record.realized_pnl_usd : pp.realizedPnlUsd, 6),
    risk_tier: p.riskTier ?? null,
    has_thesis: extra.hasThesis ?? false,
    horizon_class: extra.horizonClass ?? null,
    opened_at: p.openedAt,
    closed_at: pp.closedAt ?? null,
    close_price: pp.closePrice ?? null,
    close_reason: pp.closeReason ?? null,
    result_quality: extra.record?.result_quality ?? null,
    fees_usd: round(extra.record?.fees_usd, 6),
    funding_usd: round(extra.record?.funding_usd, 6),
    exit_price: extra.record ? extra.record.exit_price : null,
    max_leverage: round(extra.maxLeverage ?? extra.record?.max_leverage ?? null, 4),
    had_plan: extra.hasThesis ?? false,
    playbook_id: extra.playbookId ?? null,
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

// ---------------------------------------------------------------- pulse

const PULSE_HL = z.literal('Hyperliquid');

export const PulseTraderSchema = z
  .object({
    rank: num.openapi({ description: 'Rank in the cohort by profit over the last 30 days; 1 is the highest' }),
    address: z.string().openapi({ description: 'Full Hyperliquid account address (0x)' }),
    label: z.string().openapi({ example: '0x12ab…9f3c' }),
    side: z.enum(['long', 'short']),
    size_usd: num,
    entry_price: num,
    leverage: nnum,
    open_pnl_usd: nnum,
    liquidation_price: nnum,
    month_pnl_usd: num,
    month_roi_pct: num,
    account_value_usd: num,
  })
  .openapi('PulseTrader');

export const MarketPulseSchema = z
  .object({
    symbol: z.string(),
    as_of: z.string(),
    top_traders: z
      .object({
        source: PULSE_HL,
        as_of: z.string().openapi({ description: 'When the cohort positions were read (cached up to 5 minutes)' }),
        cohort_size: num.openapi({ description: 'Cohort accounts whose positions were read' }),
        cohort_rule: z.string().openapi({ description: 'Plain sentence describing who is in the cohort' }),
        long_count: num,
        short_count: num,
        flat_count: num.openapi({ description: 'Cohort accounts with no position in this market' }),
        long_usd: num,
        short_usd: num,
        long_share_pct: nnum.openapi({ description: 'long_usd / (long_usd + short_usd) * 100; null when both are 0' }),
        avg_long_entry: nnum.openapi({ description: 'Size-weighted average entry price of the longs' }),
        avg_short_entry: nnum,
        traders: z.array(PulseTraderSchema).openapi({ description: 'Up to 10, largest position first' }),
      })
      .nullable()
      .openapi({ description: 'Where the most profitable Hyperliquid traders of the last 30 days stand in this market. Facts only: top traders can be wrong and can be hedged elsewhere.' }),
    flow: z
      .object({
        source: PULSE_HL,
        window_minutes: num.openapi({ description: 'Minutes the trades cover, rounded up, at least 1' }),
        trades: num,
        buy_usd: num.openapi({ description: 'Taker buys' }),
        sell_usd: num.openapi({ description: 'Taker sells' }),
        buy_share_pct: nnum,
        largest: z.object({ side: z.enum(['buy', 'sell']), usd: num, price: num, at: z.string() }).nullable(),
      })
      .nullable()
      .openapi({ description: 'Recent perp trades on Hyperliquid: a rolling buffer of up to 15 minutes, restarted after any gap between reads, so window_minutes is the unbroken span covered. Too few trades for a reading gives a note.' }),
    book: z
      .object({
        source: PULSE_HL,
        within_pct: num.openapi({ description: 'Depth is counted within this percent of the mid price' }),
        bid_usd: num,
        ask_usd: num,
        bid_share_pct: nnum,
        spread_bps: nnum,
      })
      .nullable()
      .openapi({ description: 'Hyperliquid order book, 20 levels a side (cached about 20 s)' }),
    spot_flow: z
      .object({
        source: z.literal('CoinGecko'),
        pool: z.string().openapi({ example: 'SOL/USDC on Orca' }),
        window_minutes: num,
        trades: num,
        buy_usd: num,
        sell_usd: num,
        buy_share_pct: nnum,
      })
      .nullable()
      .openapi({ description: "Recent DEX trades in the market's chart pool (CoinGecko onchain trades, cached 60 s)" }),
    crowd: z
      .object({
        source: PULSE_HL,
        funding_rate_hourly_pct: num.openapi({ description: 'Hyperliquid funding, percent per hour; positive means longs pay shorts' }),
        funding_apr_pct: num,
        open_interest_usd: num,
        day_volume_usd: num,
      })
      .nullable(),
    reading: z.array(z.string()).openapi({ description: '0 to 3 short plain sentences built from the blocks (templates, no model)' }),
    notes: z.array(z.string()).openapi({ description: 'What is missing and why, in plain words' }),
    attribution: z.string(),
  })
  .openapi('MarketPulse');
