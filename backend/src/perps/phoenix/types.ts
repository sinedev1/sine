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
