/**
 * Phoenix (Ellipsis Labs) perp adapter. READ-ONLY in this build.
 *
 * Reads markets, funding, open interest and a wallet's positions and margin from Phoenix's
 * public REST API. buildOrderTx and buildCloseTx throw AdapterNotEnabledError: there is no
 * code path here that builds, signs or sends a transaction. Phoenix has no devnet, so live
 * execution would mean real funds on mainnet, which needs the owner's explicit approval.
 */
import { ASSETS } from '../../market/assets.js';
import { percentileRank } from '../../market/stats.js';
import { liquidationPrice } from '../paper/math.js';
import {
  AdapterNotEnabledError,
  OrderRejectedError,
  type Account,
  type Market,
  type OrderRequest,
  type PerpAdapter,
  type Position,
  type PositionEvent,
  type Quote,
  type Unsubscribe,
  type UnsignedTx,
} from '../types.js';
import type { PhoenixClient } from './client.js';
import type { PhoenixMarket, PhoenixMargin, PhoenixUiNumber } from './types.js';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
export const VENUE_FUNDING_LOOKBACK_DAYS = 30;

const NOT_ENABLED =
  'Phoenix order building is not enabled in this build. sine reads Phoenix markets and positions only; trades run on the paper adapter until live execution is approved.';

/** Phoenix's own funding and market numbers for one symbol, as shown next to CoinGecko's. */
export interface VenueMarketData {
  venue: 'phoenix';
  symbol: string;
  mark_price_usd: number;
  oracle_price_usd: number;
  /** Percent per funding interval (Phoenix funds hourly). */
  funding_rate_pct: number;
  funding_interval_hours: number;
  funding_rate_8h_pct: number;
  funding_rate_annualized_pct: number;
  /** Percentile (0-100) of current funding within Phoenix's own hourly history for the lookback. */
  funding_percentile_30d: number | null;
  funding_history_samples: number;
  funding_history_days: number;
  open_interest_base: number;
  open_interest_usd: number;
  volume_24h_usd: number;
  max_leverage: number;
  taker_fee_pct: number;
  maker_fee_pct: number;
  market_status: string;
  updated_at: string;
}

const ui = (x: PhoenixUiNumber | undefined | null): number => (x ? Number(x.ui) : 0);
const RISK_ORDER = ['safe', 'atRisk', 'highRisk', 'cancellable', 'liquidatable', 'backstopLiquidatable'];

export class PhoenixAdapter implements PerpAdapter {
  readonly id = 'phoenix';

  constructor(
    private readonly client: PhoenixClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async marketConfig(symbol: string): Promise<PhoenixMarket> {
    return this.client.market(symbol);
  }

  /** Phoenix's numbers for one of sine's markets, including a funding percentile from its own history. */
  async venueMarket(symbol: string): Promise<VenueMarketData> {
    const sinceMs = this.now().getTime() - VENUE_FUNDING_LOOKBACK_DAYS * DAY_MS;
    const [m, s, f] = await Promise.all([
      this.marketConfig(symbol),
      this.client.marketStats(symbol),
      this.client.fundingRates(symbol, sinceMs).catch(() => null),
    ]);
    const history = (f?.rates ?? [])
      .filter((r) => r.timestamp * 1000 >= sinceMs - HOUR_MS)
      .map((r) => Number(r.fundingRatePercentage))
      .filter(Number.isFinite);
    const span = f?.rates.length ? (f.rates[f.rates.length - 1]!.timestamp - f.rates[0]!.timestamp) / 86400 : 0;
    return {
      venue: 'phoenix',
      symbol,
      mark_price_usd: s.mark_price,
      oracle_price_usd: s.oracle_price,
      funding_rate_pct: s.current_funding_rate,
      funding_interval_hours: m.fundingIntervalSeconds / 3600,
      funding_rate_8h_pct: s.eight_hour_funding_rate,
      funding_rate_annualized_pct: s.annualized_funding_rate,
      funding_percentile_30d: history.length >= 24 ? percentileRank(s.current_funding_rate, history) : null,
      funding_history_samples: history.length,
      funding_history_days: Math.round(span * 10) / 10,
      open_interest_base: s.open_interest,
      open_interest_usd: s.open_interest * s.mark_price,
      volume_24h_usd: s.day_volume_usd,
      max_leverage: m.leverageTiers[0]?.maxLeverage ?? 1,
      taker_fee_pct: m.takerFee * 100,
      maker_fee_pct: m.makerFee * 100,
      market_status: m.marketStatus,
      updated_at: new Date(Number(s.timestamp_ms)).toISOString(),
    };
  }

  /** sine's markets (SOL, BTC, ETH) as Phoenix lists them. */
  async listMarkets(): Promise<Market[]> {
    const out: Market[] = [];
    for (const a of ASSETS) {
      const [m, s] = await Promise.all([this.marketConfig(a.symbol), this.client.marketStats(a.symbol)]);
      out.push({
        symbol: m.symbol,
        maxLeverage: m.leverageTiers[0]?.maxLeverage ?? 1,
        takerFee: m.takerFee,
        makerFee: m.makerFee,
        fundingRatePct: s.current_funding_rate,
        fundingIntervalHours: m.fundingIntervalSeconds / 3600,
        markPrice: s.mark_price,
        openInterestUsd: s.open_interest * s.mark_price,
        source: 'phoenix',
      });
    }
    return out;
  }

  /** Every open position across the wallet's subaccounts (0 = cross margin, 1+ = isolated). */
  async getPositions(wallet: string): Promise<Position[]> {
    const state = await this.client.traderState(wallet);
    const out: Position[] = [];
    for (const sub of state.snapshot.subaccounts ?? []) {
      const margin = sub.margin ?? null;
      for (const row of sub.positions ?? []) {
        const lots = Number(row.basePositionLots);
        if (!lots) continue;
        const pm = margin?.positions?.[row.symbol];
        const value = Math.abs(ui(pm?.positionValue));
        const entry = Number(row.entryPriceUsd);
        // Lot size differs per market; position value / entry gives size without a config call per symbol.
        let size: number;
        try {
          const cfg = await this.marketConfig(row.symbol);
          size = Math.abs(lots) / 10 ** cfg.baseLotsDecimals;
        } catch {
          size = entry ? value / entry : 0;
        }
        const mark = size ? value / size : null;
        const side = lots > 0 ? 'long' : 'short';
        const dir = side === 'long' ? 1 : -1;
        const liqRaw = pm ? Number(pm.liquidationPrice.ui) : -1;
        const liq = liqRaw > 0 ? liqRaw : null;
        const collateral = sub.subaccountIndex === 0 ? ui(pm?.initialMargin) : ui(margin?.effectiveCollateral);
        out.push({
          id: `phoenix:${sub.subaccountIndex}:${row.symbol}`,
          wallet,
          market: row.symbol,
          side,
          size,
          entryPrice: entry,
          markPrice: mark,
          leverage: collateral > 0 ? (size * (mark ?? entry)) / collateral : 0,
          collateralUsd: collateral,
          unrealizedPnlUsd: mark !== null ? size * (mark - entry) * dir : null,
          liqPrice: liq,
          marginHealth: health(margin),
          openedAt: null,
          liqDistancePct: liq !== null && mark ? ((mark - liq) / mark) * 100 * dir : null,
          notionalUsd: value,
          maintenanceMarginUsd: ui(pm?.maintenanceMargin),
          fundingPaidUsd: null,
          feesPaidUsd: null,
          riskTier: margin?.riskTier ?? null,
        });
      }
    }
    return out;
  }

  async getAccount(wallet: string): Promise<Account> {
    const state = await this.client.traderState(wallet);
    let equity = 0;
    let initial = 0;
    let maintenance = 0;
    let free = 0;
    let upnl = 0;
    let worst = 'safe';
    for (const sub of state.snapshot.subaccounts ?? []) {
      const m = sub.margin;
      if (!m) {
        equity += Number(sub.collateral) / 1e6;
        free += Number(sub.collateral) / 1e6;
        continue;
      }
      equity += ui(m.effectiveCollateral);
      initial += ui(m.initialMargin);
      maintenance += ui(m.maintenanceMargin);
      free += ui(m.withdrawableQuoteCollateral);
      upnl += ui(m.unrealizedPnl);
      if (RISK_ORDER.indexOf(m.riskTier) > RISK_ORDER.indexOf(worst)) worst = m.riskTier;
    }
    return {
      wallet,
      collateralUsd: equity,
      marginUsedUsd: initial,
      freeCollateralUsd: free,
      health: equity > 0 ? Math.max(0, Math.min(1, 1 - maintenance / equity)) : maintenance > 0 ? 0 : 1,
      unrealizedPnlUsd: upnl,
      riskTier: worst,
    };
  }

  /** Estimate only (isolated margin math with Phoenix's fees and maintenance factor). No transaction. */
  async quoteOrder(req: OrderRequest): Promise<Quote> {
    const [m, s] = await Promise.all([this.marketConfig(req.market), this.client.marketStats(req.market)]);
    const maxLev = m.leverageTiers[0]?.maxLeverage ?? 1;
    if (req.leverage <= 0 || req.leverage > maxLev) {
      throw new OrderRejectedError('leverage_out_of_range', `Leverage must be between 1 and ${maxLev} on Phoenix ${m.symbol}`);
    }
    const notional = req.collateralUsd * req.leverage;
    const fill = s.mark_price;
    const size = notional / fill;
    const mmr = ((m.riskFactors?.maintenanceBps ?? 5000) / 10_000) / maxLev;
    return {
      market: m.symbol,
      side: req.side,
      estFillPrice: fill,
      sizeBase: size,
      notionalUsd: notional,
      feesUsd: notional * m.takerFee,
      liqPrice: liquidationPrice(req.side, fill, size, req.collateralUsd, mmr),
      leverage: req.leverage,
    };
  }

  async buildOrderTx(_req: OrderRequest): Promise<UnsignedTx> {
    throw new AdapterNotEnabledError(this.id, 'buildOrderTx', NOT_ENABLED);
  }

  async buildCloseTx(_wallet: string, _market: string, _pct: number): Promise<UnsignedTx> {
    throw new AdapterNotEnabledError(this.id, 'buildCloseTx', NOT_ENABLED);
  }

  subscribe(_wallet: string, _cb: (e: PositionEvent) => void): Unsubscribe {
    throw new AdapterNotEnabledError(this.id, 'subscribe', 'Phoenix streaming is not enabled yet (milestone 5).');
  }
}

function health(m: PhoenixMargin | null | undefined): number | null {
  if (!m) return null;
  const eq = ui(m.effectiveCollateral);
  const mm = ui(m.maintenanceMargin);
  if (eq <= 0) return mm > 0 ? 0 : 1;
  return Math.max(0, Math.min(1, 1 - mm / eq));
}
