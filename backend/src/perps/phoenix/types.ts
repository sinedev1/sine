/** Shapes of the Phoenix public REST API responses sine reads (https://perp-api.phoenix.trade). */

export interface PhoenixExchangeStatus {
  active: boolean;
  runningState: string;
  gated: boolean;
  withdrawalsAvailable?: boolean;
}

export interface PhoenixLeverageTier {
  maxLeverage: number;
  maxSizeBaseLots: number;
}

export interface PhoenixMarket {
  symbol: string;
  marketStatus: string;
  tickSize: number;
  baseLotsDecimals: number;
  takerFee: number;
  makerFee: number;
  leverageTiers: PhoenixLeverageTier[];
  riskFactors?: { maintenance?: number; maintenanceBps?: number };
  fundingIntervalSeconds: number;
  fundingPeriodSeconds?: number;
  maxFundingRatePerIntervalPercentage?: number;
  openInterestCapBaseLots?: string;
  isolatedOnly?: boolean;
  metadata?: { name?: string; coinGeckoId?: string };
}

export interface PhoenixMarketStats {
  symbol: string;
  timestamp_ms: string;
  mark_price: number;
  oracle_price: number;
  prev_day_mark_price: number;
  /** Base units */
  open_interest: number;
  day_volume_usd: number;
  /** Percent per funding interval (hourly on Phoenix). */
  current_funding_rate: number;
  eight_hour_funding_rate: number;
  /** Percent per year. */
  annualized_funding_rate: number;
}

export interface PhoenixFundingRates {
  symbol: string;
  rates: Array<{ timestamp: number; fundingRatePercentage: string }>;
}

/** A {value, decimals, ui} number as returned in trader-state margin blocks. */
export interface PhoenixUiNumber {
  value: number;
  decimals: number;
  ui: string;
}

export interface PhoenixPositionRow {
  symbol: string;
  basePositionLots: string;
  entryPriceUsd: string;
  entryPriceTicks: string;
  virtualQuotePositionLots: string;
  unsettledFundingQuoteLots: string;
  accumulatedFundingQuoteLots: string;
}

export interface PhoenixPositionMargin {
  positionValue: PhoenixUiNumber;
  initialMargin: PhoenixUiNumber;
  maintenanceMargin: PhoenixUiNumber;
  /** -1 when no boundary can be computed. */
  liquidationPrice: PhoenixUiNumber;
}

export interface PhoenixMargin {
  effectiveCollateral: PhoenixUiNumber;
  withdrawableQuoteCollateral: PhoenixUiNumber;
  unrealizedPnl: PhoenixUiNumber;
  unsettledFundingOwed: PhoenixUiNumber;
  accumulatedFunding: PhoenixUiNumber;
  portfolioValue: PhoenixUiNumber;
  maintenanceMargin: PhoenixUiNumber;
  initialMargin: PhoenixUiNumber;
  riskState: string;
  riskTier: string;
  positions: Record<string, PhoenixPositionMargin>;
}

export interface PhoenixSubaccount {
  subaccountIndex: number;
  /** Quote collateral in native units (6 decimals). */
  collateral: string;
  positions?: PhoenixPositionRow[];
  margin?: PhoenixMargin | null;
  marginError?: string | null;
}

export interface PhoenixTraderState {
  authority: string;
  traderPdaIndex: number;
  slot: number;
  snapshot: {
    /** state "uninitialized" = no Phoenix trader account yet (needs registration). */
    capabilities?: { state?: string; capabilities?: Record<string, { immediate?: boolean; viaColdActivation?: boolean }> };
    subaccounts: PhoenixSubaccount[];
  };
}

/**
 * One position from the venue's position history (/v1/users/{wallet}/positions): from the trade that
 * left the market flat (or reversed) to the trade that next made it flat or reversed it. Amounts are
 * decimal strings, USD. `fees` is what the trader paid (negative = net rebate); `fundingPayment` is
 * signed with received positive; `netPnl = realizedPnl + fundingPayment - fees` (the venue's SDK).
 */
export interface PhoenixPositionSummary {
  positionId: string;
  userPubkey: string;
  traderPdaIndex: number;
  subaccountIndex: number;
  marketSymbol: string;
  side: 'long' | 'short' | string;
  status: 'open' | 'closed' | string;
  openedAt: string;
  closedAt: string | null;
  closeReason: 'closed' | 'reversed' | 'liquidated' | 'adl' | 'marketSettled' | 'takeProfit' | 'stopLoss' | string | null;
  reversedFrom: string | null;
  reversedInto: string | null;
  entrySize: string;
  avgEntryPrice: string;
  exitSize: string;
  avgExitPrice: string | null;
  peakSize: string;
  realizedPnl: string;
  fundingPayment: string;
  fees: string;
  netPnl: string;
  /** false when the venue's recorded history does not cover the whole position. */
  complete: boolean;
}

export interface PhoenixPage<T> {
  data: T[];
  nextCursor?: string | null;
  hasMore: boolean;
}

/** One change to a venue position (oldest first). Sizes are signed (negative = short), base units. */
export interface PhoenixPositionEvent {
  eventId: string;
  kind: 'open' | 'increase' | 'reduce' | 'close' | 'funding' | string;
  timestamp: string;
  slot: number;
  instructionType: string;
  sizeBefore: string;
  sizeAfter: string;
  tradeSize: string;
  price: string | null;
  realizedPnl: string;
  fundingPayment: string;
  liquidated: boolean;
  tpsl: string | null;
}
