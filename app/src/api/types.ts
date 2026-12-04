/**
 * Response types for the sine backend, written from backend/openapi.json (3 Dec 2026).
 * The API uses standard trading terms; the UI translates them into sine's words.
 */

export type DataSource = {
  provider: "CoinGecko";
  attribution: string;
  attribution_url: string;
  mode: "live" | "offline";
  generated_at: string;
};

export type ApiError = { error: { code: string; message: string } };

export type MarketSummary = {
  symbol: string;
  name: string;
  coingecko_id: string;
  price_usd: number | null;
  change_24h_pct: number | null;
  funding_rate_pct: number | null;
  open_interest_usd: number | null;
  open_interest_change_24h_pct: number | null;
  open_interest_sharp: boolean;
  volatility_30d_annualized_pct: number | null;
  typical_daily_move_pct: number | null;
  move_24h_once_every_days: number | null;
  move_24h_abnormal: boolean;
};

export type MarketList = { markets: MarketSummary[]; source: DataSource };

export type FundingPercentile = {
  value: number | null;
  lookback_days: number;
  samples: number;
  coverage_days: number;
  full_window: boolean;
  note: string;
};

export type Funding = {
  /** percent per each venue's funding interval, open-interest weighted, not normalized */
  rate_pct: number | null;
  source: "derivatives_underlyings" | "derivatives_tickers";
  interval_note: string;
  cross_venue: { venues: number; min_pct: number | null; median_pct: number | null; max_pct: number | null };
  percentile_30d: FundingPercentile;
} | null;

export type OpenInterest = {
  usd: number | null;
  change_1h_pct: number | null;
  change_24h_pct: number | null;
  flag_1h: "sharp_rise" | "sharp_drop" | "normal" | null;
  flag_24h: "sharp_rise" | "sharp_drop" | "normal" | null;
  sharp: boolean;
  thresholds: { h1_pct: number; h24_pct: number };
  source: "derivatives_underlyings" | "derivatives_tickers";
  note: string | null;
} | null;

export type Move24h = {
  change_pct: number | null;
  once_every_days: number | null;
  not_seen_in_days: number | null;
  z_score: number | null;
  abnormal: boolean;
  /** "A daily drop of 2.3% or more happens about once every 4 days for SOL." */
  sentence: string | null;
};

export type VolatilityContext = {
  realized: { window_days: number; n: number; daily_pct: number | null; annualized_pct: number | null }[];
  typical_daily_move_pct: number | null;
  move_24h: Move24h;
  stats_updated_at: string;
  // daily_moves, hourly_moves and drawdown exist too; the app does not read them yet
};

export type PerpVenue = {
  exchange_id: string;
  exchange: string;
  symbol: string;
  price_usd: number | null;
  funding_rate_pct: number | null;
  open_interest_usd: number | null;
  volume_24h_usd: number | null;
  basis: number | null;
  spread_pct: number | null;
  last_traded_at: string | null;
};

export type MarketDetail = {
  symbol: string;
  name: string;
  coingecko_id: string;
  price: { usd: number | null; change_24h_pct: number | null; volume_24h_usd: number | null; updated_at: string | null };
  funding: Funding;
  open_interest: OpenInterest;
  volatility: VolatilityContext;
  venues: PerpVenue[];
  warnings: string[];
  source: DataSource;
};

export type Health = {
  status: string;
  version: string;
  mode: "live" | "offline";
};
