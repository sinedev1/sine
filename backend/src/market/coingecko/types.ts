// Response shapes for the CoinGecko endpoints sine uses.
// Confirmed against https://docs.coingecko.com/llms.txt and the linked reference pages (Dec 2026).

/** GET /simple/price */
export type SimplePriceResponse = Record<
  string,
  {
    usd?: number;
    usd_24h_change?: number | null;
    usd_24h_vol?: number | null;
    usd_market_cap?: number | null;
    last_updated_at?: number;
  }
>;

/** GET /coins/markets (one element). Only the fields sine reads. */
export interface CoinMarket {
  id: string;
  symbol: string;
  name: string;
  image?: string | null;
  current_price: number | null;
  market_cap: number | null;
  market_cap_rank: number | null;
  fully_diluted_valuation: number | null;
  total_volume: number | null;
  high_24h: number | null;
  low_24h: number | null;
  price_change_percentage_24h: number | null;
  circulating_supply: number | null;
  ath: number | null;
  ath_change_percentage: number | null;
  last_updated: string | null;
}

/** GET /derivatives (one element). funding_rate is in percent per funding interval (Binance 0.01 = 0.01%). */
export interface DerivativeTicker {
  market: string;
  symbol: string;
  index_id: string;
  coin_id: string | null;
  rwa_id: string | null;
  exchange_id: string;
  price: string;
  price_percentage_change_24h: number;
  contract_type: string;
  index: number;
  basis: number;
  spread: number;
  funding_rate: number;
  open_interest: number;
  volume_24h: number;
  last_traded_at: number;
  expired_at: number | null;
}

/** GET /derivatives/underlyings (one element). Analyst plan and above. */
export interface DerivativeUnderlying {
  id: string;
  symbol: string;
  name: string;
  underlying_type: 'coin' | 'rwa';
  current_price: number | null;
  price_change_percentage_24h: number | null;
  open_interest: number | null;
  open_interest_change_percentage_1h: number | null;
  open_interest_change_percentage_24h: number | null;
  funding_rate: number | null;
  total_volume: number | null;
}

/** GET /coins/{id}/market_chart. Each point is [unix ms, value]. */
export interface MarketChartResponse {
  prices: Array<[number, number]>;
  market_caps: Array<[number, number]>;
  total_volumes: Array<[number, number]>;
}

/** GET /coins/{id}/ohlc. Each candle is [close time ms, open, high, low, close]. */
export type OhlcResponse = Array<[number, number, number, number, number]>;

/** GET /key (paid plans only). */
export interface KeyInfoResponse {
  plan: string;
  rate_limit_request_per_minute: number;
  monthly_call_credit: number;
  current_total_monthly_calls: number;
  current_remaining_monthly_calls: number;
}

/** GET /ping */
export interface PingResponse {
  gecko_says: string;
}

/**
 * GET /onchain/networks/{network}/pools/{pool}/ohlcv/{timeframe}. Each candle is
 * [start unix s, open, high, low, close, volume], newest first. Without include_empty_intervals
 * only intervals with at least one trade are returned.
 */
export interface OnchainOhlcvResponse {
  data: { id: string; type: string; attributes: { ohlcv_list: Array<[number, number, number, number, number, number]> } };
  meta?: {
    base?: { name?: string; symbol?: string; address?: string; coingecko_coin_id?: string | null };
    quote?: { name?: string; symbol?: string; address?: string; coingecko_coin_id?: string | null };
  };
}

/** GET /onchain/networks/{network}/pools/{pool}/trades: the pool's last 300 trades (24h), newest first. */
export interface OnchainTradesResponse {
  data: Array<{
    id: string;
    type: string;
    attributes: {
      block_timestamp: string;
      /** buy or sell of the pool's base token. */
      kind: 'buy' | 'sell';
      volume_in_usd: string;
      is_anomalous?: boolean;
      [k: string]: unknown;
    };
  }>;
}
