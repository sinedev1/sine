/**
 * Phoenix (Ellipsis Labs) perp adapter.
 *
 * Reads markets, funding, open interest and a wallet's positions and margin from Phoenix's
 * public REST API. With a Solana RPC configured it also builds UNSIGNED mainnet transactions
 * (market orders, reduce-only closes, USDC deposits, registration) for the wallet to sign and
 * send. The backend never signs and never sends: there is no send path anywhere in this module.
 * Approved by the owner on 3 Dec for a live demo with a few dollars; sizes are capped.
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
  type Side,
  type Unsubscribe,
  type UnsignedTx,
} from '../types.js';
import { PHOENIX_API_URL, type PhoenixClient } from './client.js';
import { CROSS_SUBACCOUNT, type BuiltPhoenixTx, type PhoenixTxBuilder } from './tx.js';
import type { PhoenixMarket, PhoenixMargin, PhoenixUiNumber } from './types.js';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
export const VENUE_FUNDING_LOOKBACK_DAYS = 30;

const BUILD_OFF =
  'Phoenix transaction building needs a Solana RPC (HELIUS_RPC_URL) and network access. It is off in offline mode and when no RPC is configured.';

export interface PhoenixLimits {
  maxNotionalUsd: number;
  maxDepositUsd: number;
  defaultSlippagePct: number;
}
export const DEFAULT_PHOENIX_LIMITS: PhoenixLimits = { maxNotionalUsd: Infinity, maxDepositUsd: Infinity, defaultSlippagePct: 1 };

/** An unsigned Phoenix transaction plus what the client needs to show before signing. */
export interface PhoenixUnsignedTx extends UnsignedTx {
  signers: string[];
  lastValidBlockHeight: string;
  phoenixIxData: string[];
  /** Read-only simulation of the unsigned transaction (sigVerify off). */
  simulation: { ok: boolean; err: unknown; units_consumed: number | null; logs: string[] };
  details: Record<string, unknown>;
}

/** Phoenix's own funding and market numbers for one symbol, as shown next to CoinGecko's. */
export interface VenueMarketData {
  venue: 'phoenix';
  symbol: string;
  mark_price_usd: number;
  oracle_price_usd: number;
  /** Percent per funding interval (Phoenix funds hourly). */
  funding_rate_pct: number;
  funding_interval_hours: number;
  /** When the next funding payment settles (ISO), from the venue's funding schedule. */
  next_funding_at: string;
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

/**
 * Next funding time: the last recorded funding timestamp rolled forward by the venue's interval
 * until it is in the future. Without history, the next multiple of the interval since the epoch
 * (Phoenix funds hourly, on the hour).
 */
export function nextFundingAt(nowMs: number, intervalSeconds: number, lastFundingTs: number | null): string {
  const step = Math.max(1, intervalSeconds) * 1000;
  // Phoenix stamps a funding a second or so after the boundary; snap to the interval grid.
  const anchor = lastFundingTs !== null ? Math.round((lastFundingTs * 1000) / step) * step : 0;
  const k = Math.floor((nowMs - anchor) / step) + 1;
  return new Date(anchor + k * step).toISOString();
}

const ui = (x: PhoenixUiNumber | undefined | null): number => (x ? Number(x.ui) : 0);
/** Phoenix risk tiers from safest to worst (SDK margin/compute.ts computeRiskTier: highRisk is below even the backstop margin). */
export const RISK_ORDER = ['safe', 'atRisk', 'cancellable', 'liquidatable', 'backstopLiquidatable', 'highRisk'];

export class PhoenixAdapter implements PerpAdapter {
  readonly id = 'phoenix';

  constructor(
    private readonly client: PhoenixClient,
    private readonly now: () => Date = () => new Date(),
    /** Transaction builder; absent = building is off (offline, or no RPC). */
    private readonly tx: PhoenixTxBuilder | null = null,
    readonly limits: PhoenixLimits = DEFAULT_PHOENIX_LIMITS,
  ) {}

  get buildingEnabled(): boolean {
    return this.tx !== null;
  }

  private async marketConfig(symbol: string): Promise<PhoenixMarket> {
    return this.client.market(symbol);
  }

  /** Display stats: one cached call for every market, falling back to the per-market endpoint. */
  private async statsFor(symbol: string) {
    const all = await this.client.allMarketStats().catch(() => null);
    return all?.find((x) => x.symbol === symbol) ?? this.client.marketStats(symbol);
  }

  /** Phoenix's numbers for one of sine's markets, including a funding percentile from its own history. */
  async venueMarket(symbol: string): Promise<VenueMarketData> {
    const sinceMs = this.now().getTime() - VENUE_FUNDING_LOOKBACK_DAYS * DAY_MS;
    const [m, s, f] = await Promise.all([
      this.marketConfig(symbol),
      this.statsFor(symbol),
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
      next_funding_at: nextFundingAt(this.now().getTime(), m.fundingIntervalSeconds, f?.rates[f.rates.length - 1]?.timestamp ?? null),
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

  /** Whether Phoenix lists this symbol as an active market (one cached call for every market). */
  async listsMarket(symbol: string): Promise<boolean> {
    const markets = await this.client.markets();
    return markets.some((m) => m.symbol === symbol && m.marketStatus === 'active');
  }

  /** sine's markets as Phoenix lists them. Markets Phoenix does not list are left out (practice only). */
  async listMarkets(): Promise<Market[]> {
    const out: Market[] = [];
    const listed = new Set((await this.client.markets()).map((m) => m.symbol));
    for (const a of ASSETS) {
      if (!listed.has(a.symbol)) continue;
      const [m, s] = await Promise.all([this.marketConfig(a.symbol), this.statsFor(a.symbol)]);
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
    let free = 0;
    let upnl = 0;
    let worst = 'safe';
    // Phoenix liquidates per margin account (riskTier "liquidatable" once effective collateral < maintenance
    // margin, SDK margin/compute.ts computeRiskTier), so health is the account closest to that line, not a sum.
    let minHealth = 1;
    for (const sub of state.snapshot.subaccounts ?? []) {
      const m = sub.margin;
      if (!m) {
        equity += Number(sub.collateral) / 1e6;
        free += Number(sub.collateral) / 1e6;
        continue;
      }
      equity += ui(m.effectiveCollateral);
      initial += ui(m.initialMargin);
      free += ui(m.withdrawableQuoteCollateral);
      upnl += ui(m.unrealizedPnl);
      minHealth = Math.min(minHealth, health(m) ?? 1);
      if (RISK_ORDER.indexOf(m.riskTier) > RISK_ORDER.indexOf(worst)) worst = m.riskTier;
    }
    return {
      wallet,
      collateralUsd: equity,
      marginUsedUsd: initial,
      freeCollateralUsd: free,
      health: minHealth,
      unrealizedPnlUsd: upnl,
      riskTier: worst,
    };
  }

  /** Order size for a request, rounded down to the market's lot size, with the caps applied. */
  private async sizeOrder(req: OrderRequest) {
    const [m, s] = await Promise.all([this.marketConfig(req.market), this.client.marketStats(req.market)]);
    const maxLev = m.leverageTiers[0]?.maxLeverage ?? 1;
    if (!(req.leverage > 0 && req.leverage <= maxLev)) {
      throw new OrderRejectedError('leverage_out_of_range', `Leverage must be between 1 and ${maxLev} on Phoenix ${m.symbol}`);
    }
    if (!(req.collateralUsd > 0)) throw new OrderRejectedError('invalid_collateral', 'collateral_usd must be positive');
    const mark = s.mark_price;
    const wanted = req.collateralUsd * req.leverage;
    if (wanted > this.limits.maxNotionalUsd) {
      throw new OrderRejectedError(
        'above_size_cap',
        `Phoenix orders are capped at ${this.limits.maxNotionalUsd} notional here (asked for ${wanted.toFixed(2)}). PHOENIX_MAX_NOTIONAL_USD sets the cap.`,
      );
    }
    const lotsPerUnit = 10 ** m.baseLotsDecimals;
    const lots = Math.floor((wanted / mark) * lotsPerUnit + 1e-9);
    if (lots < 1) {
      throw new OrderRejectedError(
        'below_min_size',
        `Smallest ${m.symbol} order on Phoenix is ${1 / lotsPerUnit} ${m.symbol} (~${(mark / lotsPerUnit).toFixed(2)} notional)`,
      );
    }
    const size = lots / lotsPerUnit;
    const notional = size * mark;
    const slip = (req.slippage ?? this.limits.defaultSlippagePct / 100) || 0;
    const limit = req.side === 'long' ? mark * (1 + slip) : mark * (1 - slip);
    return { m, mark, maxLev, lots, size, baseUnits: size.toFixed(m.baseLotsDecimals), notional, collateral: notional / req.leverage, limit };
  }

  /**
   * Estimate for an order on Phoenix's cross-margin account: size rounded to lots, notional,
   * the margin it uses at the requested leverage, taker fee and an isolated-style liquidation estimate.
   */
  async quoteOrder(req: OrderRequest): Promise<Quote & { collateralUsd: number; markPrice: number; maintenanceMarginUsd: number }> {
    const o = await this.sizeOrder(req);
    const mmr = ((o.m.riskFactors?.maintenanceBps ?? 5000) / 10_000) / o.maxLev;
    return {
      market: o.m.symbol,
      side: req.side,
      estFillPrice: o.mark,
      sizeBase: o.size,
      notionalUsd: o.notional,
      feesUsd: o.notional * o.m.takerFee,
      liqPrice: liquidationPrice(req.side, o.mark, o.size, o.collateral, mmr),
      leverage: req.leverage,
      collateralUsd: o.collateral,
      markPrice: o.mark,
      maintenanceMarginUsd: o.notional * mmr,
    };
  }

  private requireBuilder(operation: string): PhoenixTxBuilder {
    if (!this.tx) throw new AdapterNotEnabledError(this.id, operation, BUILD_OFF);
    return this.tx;
  }

  /** Registration state and free collateral of the wallet's cross-margin account. */
  async accountState(wallet: string) {
    const st = await this.client.traderState(wallet);
    const caps = st.snapshot.capabilities;
    const registered = Boolean(caps?.state && caps.state !== 'uninitialized');
    const cross = st.snapshot.subaccounts?.find((s) => s.subaccountIndex === CROSS_SUBACCOUNT);
    const free = cross?.margin ? ui(cross.margin.withdrawableQuoteCollateral) : cross ? Number(cross.collateral) / 1e6 : 0;
    return {
      registered,
      state: caps?.state ?? null,
      canIncreaseRisk: caps?.capabilities?.riskIncreasingTrade?.immediate ?? registered,
      freeCollateralUsd: free,
    };
  }

  private async preflight(wallet: string, needCollateralUsd: number | null) {
    const status = await this.client.exchangeStatus();
    if (!status.active) throw new OrderRejectedError('venue_inactive', `Phoenix is not accepting orders (${status.runningState})`);
    const acct = await this.accountState(wallet);
    if (!acct.registered) {
      throw new OrderRejectedError(
        'not_registered',
        'This wallet has no Phoenix trader account. Register at phoenix.trade, or build the registration with POST /venue/register/build, then deposit USDC.',
      );
    }
    if (needCollateralUsd !== null) {
      if (!acct.canIncreaseRisk) {
        throw new OrderRejectedError('account_not_ready', `This Phoenix account cannot open risk right now (state: ${acct.state})`);
      }
      if (acct.freeCollateralUsd < needCollateralUsd) {
        throw new OrderRejectedError(
          'insufficient_collateral',
          `Needs ${needCollateralUsd.toFixed(2)} free collateral on Phoenix; the account has ${acct.freeCollateralUsd.toFixed(2)}. Deposit with POST /venue/deposit/build.`,
        );
      }
    }
    return acct;
  }

  private async finish(
    tx: PhoenixTxBuilder,
    built: BuiltPhoenixTx,
    description: string,
    details: Record<string, unknown>,
  ): Promise<PhoenixUnsignedTx> {
    const simulation = await tx.simulate(built).catch((err) => ({ ok: false, err: (err as Error).message, logs: [], units_consumed: null }));
    return {
      transaction: built.transaction,
      simulated: false,
      network: 'solana-mainnet',
      adapter: this.id,
      description,
      // A blockhash is valid for about 150 blocks (~60 s); sign and send well within that.
      expiresAt: new Date(this.now().getTime() + 60_000).toISOString(),
      signers: built.signers,
      lastValidBlockHeight: built.lastValidBlockHeight,
      phoenixIxData: built.phoenixIxData,
      simulation: { ok: simulation.ok, err: simulation.err, units_consumed: simulation.units_consumed, logs: simulation.logs.slice(-8) },
      details,
    };
  }

  /**
   * Unsigned market order on the wallet's Phoenix cross-margin account (mainnet, real funds).
   * The wallet is fee payer and sole signer. Simulated read-only before it is returned.
   */
  async buildOrderTx(req: OrderRequest): Promise<PhoenixUnsignedTx> {
    const tx = this.requireBuilder('buildOrderTx');
    const o = await this.sizeOrder(req);
    if ((await this.client.market(o.m.symbol)).marketStatus !== 'active') {
      throw new OrderRejectedError('market_inactive', `Phoenix ${o.m.symbol} is not active`);
    }
    await this.preflight(req.wallet, o.collateral);
    const built = await tx.marketOrder({
      authority: req.wallet,
      symbol: o.m.symbol,
      side: req.side,
      baseUnits: o.baseUnits,
      priceLimitUsd: o.limit.toFixed(4),
    });
    return this.finish(
      tx,
      built,
      `REAL FUNDS, Solana mainnet. Phoenix market ${req.side === 'long' ? 'buy' : 'sell'} ${o.baseUnits} ${o.m.symbol} ` +
        `(~${o.notional.toFixed(2)} notional, ~${o.collateral.toFixed(2)} margin at ${req.leverage}x, fee ~${(o.notional * o.m.takerFee).toFixed(4)}), ` +
        `worst price ${o.limit.toFixed(2)}. Cross-margin account.`,
      {
        kind: 'open',
        market: o.m.symbol,
        side: req.side,
        size: o.size,
        base_units: o.baseUnits,
        base_lots: o.lots,
        notional_usd: o.notional,
        collateral_usd: o.collateral,
        leverage: req.leverage,
        mark_price: o.mark,
        price_limit_usd: o.limit,
        subaccount: CROSS_SUBACCOUNT,
      },
    );
  }

  /** Unsigned reduce-only market order closing pct of the wallet's position in market. */
  async buildCloseTx(wallet: string, market: string, pct: number, positionId?: string): Promise<PhoenixUnsignedTx> {
    const tx = this.requireBuilder('buildCloseTx');
    if (!(pct > 0 && pct <= 100)) throw new OrderRejectedError('invalid_pct', 'pct must be greater than 0 and at most 100');
    await this.preflight(wallet, null);
    const positions = (await this.getPositions(wallet)).filter((p) => p.market === market);
    const pos = positionId ? positions.find((p) => p.id === positionId) : (positions.find((p) => p.id.startsWith(`phoenix:${CROSS_SUBACCOUNT}:`)) ?? positions[0]);
    if (!pos) throw new OrderRejectedError('position_not_open', `No open Phoenix ${market} position`);
    const m = await this.marketConfig(market);
    const lotsPerUnit = 10 ** m.baseLotsDecimals;
    const allLots = Math.round(pos.size * lotsPerUnit);
    const lots = pct >= 100 ? allLots : Math.floor((allLots * pct) / 100);
    if (lots < 1) throw new OrderRejectedError('below_min_size', `${pct}% of this position is below one lot (${1 / lotsPerUnit} ${market})`);
    const size = lots / lotsPerUnit;
    const baseUnits = size.toFixed(m.baseLotsDecimals);
    const mark = pos.markPrice ?? (await this.client.marketStats(market)).mark_price;
    const slip = this.limits.defaultSlippagePct / 100;
    const closeSide: Side = pos.side === 'long' ? 'short' : 'long';
    // Wider limit on closes: getting out matters more than the last basis point.
    const limit = closeSide === 'long' ? mark * (1 + 2 * slip) : mark * (1 - 2 * slip);
    const subaccount = Number(pos.id.split(':')[1] ?? CROSS_SUBACCOUNT);
    const built = await tx.marketOrder({ authority: wallet, symbol: market, side: closeSide, baseUnits, priceLimitUsd: limit.toFixed(4), reduceOnly: true, subaccount });
    const kind = lots >= allLots ? 'close' : 'reduce';
    return this.finish(
      tx,
      built,
      `REAL FUNDS, Solana mainnet. Phoenix reduce-only ${closeSide === 'long' ? 'buy' : 'sell'} ${baseUnits} ${market} ` +
        `(${kind === 'close' ? 'closes' : `reduces by ${pct}%`} the ${pos.side} position, ~${(size * mark).toFixed(2)} notional), worst price ${limit.toFixed(2)}.`,
      {
        kind,
        market,
        side: closeSide,
        position_id: pos.id,
        position_side: pos.side,
        size,
        base_units: baseUnits,
        base_lots: lots,
        pct,
        notional_usd: size * mark,
        mark_price: mark,
        price_limit_usd: limit,
        unrealized_pnl_before_usd: pos.unrealizedPnlUsd,
        subaccount,
      },
    );
  }

  /** Unsigned USDC deposit from the wallet into its Phoenix cross-margin account. */
  async buildDepositTx(wallet: string, amountUsd: number): Promise<PhoenixUnsignedTx> {
    const tx = this.requireBuilder('buildDepositTx');
    if (!(amountUsd >= 0.01)) throw new OrderRejectedError('invalid_amount', 'amount_usd must be at least 0.01');
    if (amountUsd > this.limits.maxDepositUsd) {
      throw new OrderRejectedError('above_size_cap', `Deposits are capped at ${this.limits.maxDepositUsd} here. PHOENIX_MAX_DEPOSIT_USD sets the cap.`);
    }
    await this.preflight(wallet, null);
    const native = BigInt(Math.round(amountUsd * 1e6));
    const built = await tx.deposit(wallet, native);
    return this.finish(tx, built, `REAL FUNDS, Solana mainnet. Deposit ${amountUsd.toFixed(2)} USDC from this wallet into its Phoenix cross-margin account.`, {
      kind: 'deposit',
      amount_usd: amountUsd,
      amount_native: native.toString(),
      subaccount: CROSS_SUBACCOUNT,
    });
  }

  /**
   * Unsigned Phoenix registration (no referral). The wallet signs as fee payer; Phoenix's onboarder
   * must also sign, which Phoenix's API does when the client submits the wallet-signed transaction
   * to submit_to. sine never submits it.
   */
  async buildRegisterTx(wallet: string): Promise<PhoenixUnsignedTx & { submitTo: string }> {
    const tx = this.requireBuilder('buildRegisterTx');
    const acct = await this.accountState(wallet);
    if (acct.registered) throw new OrderRejectedError('already_registered', 'This wallet already has a Phoenix trader account');
    const built = await tx.register(wallet);
    const out = await this.finish(
      tx,
      built,
      'Solana mainnet. Register a Phoenix trader account for this wallet (pays rent and fee, a few thousandths of a SOL). ' +
        'Sign it in the wallet, then submit the signed transaction to Phoenix (submit_to); Phoenix adds its onboarder signature and sends it. sine does not submit it.',
      { kind: 'register', max_positions: 128, other_signers: built.signers.slice(1) },
    );
    return { ...out, submitTo: `${PHOENIX_API_URL}/v1/exchange/send-register-ixs` };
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
