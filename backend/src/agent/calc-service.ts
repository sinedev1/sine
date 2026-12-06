/**
 * Loads what the calculators need (the trader's position on either account, quotes from the
 * venue's own maths, funding now and its recorded 30-day median, settings) and hands it to the
 * pure functions in calc.ts. No model call. Used by POST /agent/calc and the chat's `calculate`
 * tool, so the app and the chat show the same table.
 */
import { z } from '@hono/zod-openapi';
import type { Db } from '../db/index.js';
import { findAsset } from '../market/assets.js';
import type { MarketService } from '../market/service.js';
import { COINGECKO_FUNDING_ASSUMED_INTERVAL_HOURS, type MarketFeed } from '../perps/feed.js';
import type { PaperAdapter, PaperPosition } from '../perps/paper/adapter.js';
import { OrderRejectedError, type OrderRequest, type Quote, type Side } from '../perps/types.js';
import {
  CALC_KINDS,
  compareLeverage,
  DEFAULT_STRESS_MOVES,
  fundingCostTable,
  MAX_LEVERAGES,
  MAX_STRESS_MOVES,
  money,
  partialClose,
  stressTest,
  type CalcOutput,
  type CalcPosition,
  type CalcResult,
  type LeverageQuote,
  type StressPosition,
} from './calc.js';
import { isUuid, livePosition, livePositions, type LivePosition, type VenueReader } from './live.js';
import { loadSettings } from './settings.js';

const Side = z.enum(['long', 'short']);
const PositionId = z.string().min(1).max(80).openapi({ description: 'A practice position id (uuid) or a live one (row uuid, or phoenix:0:SOL)' });

export const CalcRequestSchema = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('compare_leverage'),
        market: z.string().openapi({ example: 'SOL' }),
        side: Side,
        margin_usd: z.number().positive().max(1_000_000),
        leverages: z.array(z.number().min(1).max(1000)).min(1).max(MAX_LEVERAGES).openapi({ description: `Up to ${MAX_LEVERAGES}` }),
      })
      .openapi('CalcCompareLeverage'),
    z
      .object({ kind: z.literal('partial_close'), position_id: PositionId, close_pct: z.number().gt(0).max(100) })
      .openapi('CalcPartialClose'),
    z
      .object({
        kind: z.literal('funding_cost'),
        position_id: PositionId.optional(),
        market: z.string().optional(),
        side: Side.optional(),
        notional_usd: z.number().positive().max(100_000_000).optional(),
        hours: z.number().positive().max(24 * 365),
      })
      .openapi('CalcFundingCost', { description: 'An open position (position_id), or market, side and notional_usd' }),
    z
      .object({
        kind: z.literal('stress'),
        position_id: PositionId.optional(),
        moves_pct: z
          .array(z.number().min(-95).max(500))
          .min(1)
          .max(MAX_STRESS_MOVES)
          .optional()
          .openapi({ description: 'Price moves of the underlying, percent (+ up, − down); default −10, −5, −2, 2, 5, 10' }),
      })
      .openapi('CalcStress', { description: 'One position, or every open position when position_id is left out (all markets move by the same percent)' }),
  ])
  .openapi('CalcRequest');
export type CalcRequest = z.infer<typeof CalcRequestSchema>;

export const CalcResultSchema = z
  .object({
    as_of: z.string(),
    kind: z.enum(CALC_KINDS),
    title: z.string().openapi({ example: 'SOL long with $100 margin' }),
    columns: z.array(z.string()).openapi({ description: 'Headers of the cells, one per cell (the row label column has no header)' }),
    rows: z.array(
      z
        .object({
          label: z.string(),
          cells: z.array(z.string()).openapi({ description: 'Formatted, one per column' }),
          tone: z.enum(['calm', 'notice', 'warn']).optional().openapi({ description: 'warn: liquidated at this row; notice: inside your liquidation alert level' }),
          pnl: z.boolean().optional().openapi({ description: 'A profit or loss row: left out by the server while you hide P&L' }),
        })
        .openapi('CalcRow'),
    ),
    note: z.string().openapi({ description: 'The assumptions', example: 'Before fees and funding.' }),
  })
  .openapi('CalcResult');

export interface CalcDeps {
  db: Db;
  feed: MarketFeed;
  market: MarketService;
  paper: PaperAdapter;
  now: () => Date;
  venue?: VenueReader;
  venueAlways?: boolean;
  /** The quote of the venue the server trades on; the practice venue's when not given. */
  quoteOrder?: (req: OrderRequest) => Promise<Quote>;
}

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const sideWord = (s: Side) => (s === 'short' ? 'short' : 'long');

interface Found {
  pos: PaperPosition | LivePosition;
  account: 'practice' | 'live';
}

export class CalcService {
  constructor(private readonly deps: CalcDeps) {}

  /** The table for one request. Throws OrderRejectedError (not_found, invalid_request, unknown_market). */
  async run(userId: string, req: CalcRequest): Promise<CalcResult> {
    const out = await this.compute(userId, req);
    return { as_of: this.deps.now().toISOString(), ...out.table };
  }

  /** The table and its one-sentence summary (for a chat reply written without the model). */
  async compute(userId: string, req: CalcRequest): Promise<CalcOutput> {
    const db = this.deps.db.asUser(userId);
    const settings = await loadSettings(db, userId);
    const hidePnl = settings.hide_pnl !== 'show';
    const liqWarn = settings.triggers.liq_distance.enabled ? settings.triggers.liq_distance.warn_pct : null;
    switch (req.kind) {
      case 'compare_leverage':
        return this.compare(userId, req, settings.rules, hidePnl);
      case 'partial_close': {
        const f = await this.position(userId, req.position_id);
        return partialClose({
          position: calcPosition(f.pos),
          close_pct: req.close_pct,
          fee_rate: f.account === 'practice' ? this.deps.paper.config.takerFee : null,
          mmr: f.account === 'practice' ? this.deps.paper.config.maintenanceMarginRate : null,
          account: f.account,
          hidePnl,
        });
      }
      case 'funding_cost':
        return this.funding(userId, req);
      case 'stress': {
        const moves = req.moves_pct?.length ? req.moves_pct : [...DEFAULT_STRESS_MOVES];
        if (req.position_id) {
          const f = await this.position(userId, req.position_id);
          return stressTest({ positions: [stressPosition(f.pos)], moves, hidePnl, liqWarnPct: liqWarn, scope: 'position' });
        }
        const open = await this.openPositions(userId);
        return stressTest({ positions: open.map((f) => stressPosition(f.pos)), moves, hidePnl, liqWarnPct: liqWarn, scope: 'account' });
      }
    }
  }

  /** One open position of the trader's, on either account, by any id the app or the chat uses. */
  async position(userId: string, id: string): Promise<Found> {
    const paper = isUuid(id) ? await this.deps.paper.getPosition(userId, id) : null;
    if (paper && paper.status === 'open' && paper.markPrice !== null) return { pos: paper, account: 'practice' };
    const live = await livePosition(this.deps, userId, id);
    if (live && live.markPrice !== null) return { pos: live, account: 'live' };
    throw new OrderRejectedError('not_found', 'Open position not found');
  }

  /** Every open position with a price, live first. */
  async openPositions(userId: string): Promise<Found[]> {
    const live = await livePositions(this.deps, userId);
    const paper = await this.deps.paper.listPositions(userId, 'open');
    return [
      ...live.positions.filter((p) => p.markPrice !== null).map((pos) => ({ pos, account: 'live' as const })),
      ...paper.filter((p) => p.markPrice !== null).map((pos) => ({ pos, account: 'practice' as const })),
    ];
  }

  private async wallet(userId: string): Promise<string> {
    const { rows } = await this.deps.db.asUser(userId).query<{ wallet_address: string }>(`select wallet_address from users where id = $1`, [userId]);
    return rows[0]?.wallet_address ?? '';
  }

  /** Highest leverage for a market: the practice venue's, or the live venue's when the server trades there. */
  private async maxLeverage(symbol: string): Promise<number> {
    const practice = this.deps.paper.config.maxLeverage;
    if (!this.deps.quoteOrder) return practice;
    const list = await this.deps.market.listMarkets().catch(() => null);
    const live = list?.markets.find((m) => m.symbol === symbol)?.venue?.max_leverage ?? null;
    return this.deps.venueAlways && live !== null && live > 0 ? live : practice;
  }

  private async compare(userId: string, req: Extract<CalcRequest, { kind: 'compare_leverage' }>, rules: Parameters<typeof compareLeverage>[0]['rules'], hidePnl: boolean): Promise<CalcOutput> {
    const asset = findAsset(req.market);
    if (!asset) throw new OrderRejectedError('unknown_market', `Unknown market "${req.market}"`);
    const max = await this.maxLeverage(asset.symbol);
    const levs = [...new Set(req.leverages.map((x) => Math.round(x * 10) / 10))];
    const ok = levs.filter((x) => x <= max);
    const dropped = levs.filter((x) => x > max);
    if (!ok.length) throw new OrderRejectedError('invalid_request', `Every leverage given is above the ${max}× ${asset.symbol} allows`);
    const wallet = await this.wallet(userId);
    const quote = this.deps.quoteOrder ?? ((r: OrderRequest) => this.deps.paper.quoteOrder(r));
    const quotes: LeverageQuote[] = [];
    let mark: number | null = null;
    for (const leverage of ok) {
      const q = (await quote({ wallet, market: asset.symbol, side: req.side, collateralUsd: req.margin_usd, leverage })) as Quote & { markPrice?: number };
      if (fin(q.markPrice)) mark = q.markPrice;
      quotes.push({ leverage, notional_usd: q.notionalUsd, fill_price: q.estFillPrice, liq_price: fin(q.liqPrice) ? q.liqPrice : null, fee_usd: fin(q.feesUsd) ? q.feesUsd : null });
    }
    const point = await this.deps.feed.point(asset.symbol).catch(() => null);
    return compareLeverage({
      market: asset.symbol,
      side: req.side,
      margin_usd: req.margin_usd,
      mark: mark ?? point?.price ?? quotes[0]!.fill_price,
      quotes,
      funding_rate_pct_per_hour: point?.fundingRatePctPerHour ?? null,
      rules,
      hidePnl,
      dropped,
      max_leverage: max,
    });
  }

  private async funding(userId: string, req: Extract<CalcRequest, { kind: 'funding_cost' }>): Promise<CalcOutput> {
    let market: string;
    let side: Side;
    let notional: number;
    let margin: number | null = null;
    let subject: string;
    if (req.position_id) {
      const f = await this.position(userId, req.position_id);
      market = f.pos.market;
      side = f.pos.side;
      notional = Math.abs(f.pos.notionalUsd ?? f.pos.size * f.pos.markPrice!);
      margin = fin(f.pos.collateralUsd) && f.pos.collateralUsd > 0 ? f.pos.collateralUsd : null;
      subject = `your ${f.account === 'live' ? 'live ' : ''}${market} ${sideWord(side)}`;
    } else {
      const asset = req.market ? findAsset(req.market) : undefined;
      if (!asset || !req.side || !req.notional_usd) throw new OrderRejectedError('invalid_request', 'Give position_id, or market, side and notional_usd');
      market = asset.symbol;
      side = req.side;
      notional = req.notional_usd;
      subject = `a ${money(notional)} ${market} ${sideWord(side)}`;
    }
    const [point, med] = await Promise.all([this.deps.feed.point(market).catch(() => null), this.deps.market.fundingMedian(market).catch(() => null)]);
    return fundingCostTable({
      market,
      side,
      notional_usd: notional,
      margin_usd: margin,
      hours: req.hours,
      rate_now: point?.fundingRatePctPerHour ?? null,
      median: med ? { rate: med.median_pct / COINGECKO_FUNDING_ASSUMED_INTERVAL_HOURS, samples: med.samples, coverage_days: med.coverage_days } : null,
      subject,
    });
  }
}

export function calcPosition(p: PaperPosition | LivePosition): CalcPosition {
  return {
    market: p.market,
    side: p.side,
    size: Math.abs(p.size),
    entry: p.entryPrice,
    mark: p.markPrice!,
    collateral_usd: p.collateralUsd,
    liq_price: p.liqPrice,
    funding_paid_usd: fin(p.fundingPaidUsd) ? p.fundingPaidUsd : null,
  };
}

function stressPosition(p: PaperPosition | LivePosition): StressPosition {
  return { ...calcPosition(p), label: `${p.market} ${sideWord(p.side)}` };
}
