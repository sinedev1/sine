/**
 * Public shapes returned by the market module. The zod schemas double as the OpenAPI
 * contract (see src/api), so field names here are the API's field names.
 * Units: *_pct fields are percent (5 = 5%). *_usd fields are US dollars. Times are ISO 8601 UTC.
 */
import { z } from '@hono/zod-openapi';

const nullableNumber = z.number().nullable();

export const SourceSchema = z
  .object({
    provider: z.literal('CoinGecko'),
    attribution: z.string().openapi({ example: 'Market data provided by CoinGecko' }),
    attribution_url: z.string(),
    mode: z.enum(['live', 'offline']).openapi({ description: 'offline = served from recorded fixtures' }),
    generated_at: z.string(),
  })
  .openapi('DataSource');

export const VenueSchema = z
  .object({
    exchange_id: z.string(),
    exchange: z.string(),
    symbol: z.string(),
    price_usd: nullableNumber,
    funding_rate_pct: nullableNumber,
    open_interest_usd: nullableNumber,
    volume_24h_usd: nullableNumber,
    basis: nullableNumber,
    spread_pct: nullableNumber,
    last_traded_at: z.string().nullable(),
  })
  .openapi('PerpVenue');

export const FundingPercentileSchema = z
  .object({
    value: nullableNumber.openapi({ description: 'Percentile (0-100) of current funding within its own recorded history; null when history is too short' }),
    lookback_days: z.number(),
    samples: z.number(),
    coverage_days: z.number().openapi({ description: 'Days of history actually recorded (target 30)' }),
    full_window: z.boolean(),
    note: z.string(),
  })
  .openapi('FundingPercentile');

export const FundingSchema = z
  .object({
    rate_pct: nullableNumber.openapi({
      description:
        'Open-interest-weighted funding rate across venues, percent per funding interval as reported by CoinGecko (not normalized across venues)',
    }),
    source: z.enum(['derivatives_underlyings', 'derivatives_tickers']),
    interval_note: z.string(),
    cross_venue: z.object({
      venues: z.number(),
      min_pct: nullableNumber,
      median_pct: nullableNumber,
      max_pct: nullableNumber,
    }),
    percentile_30d: FundingPercentileSchema,
  })
  .openapi('Funding');

export const OpenInterestSchema = z
  .object({
    usd: nullableNumber,
    change_1h_pct: nullableNumber,
    change_24h_pct: nullableNumber,
    flag_1h: z.enum(['sharp_rise', 'sharp_drop', 'normal']).nullable(),
    flag_24h: z.enum(['sharp_rise', 'sharp_drop', 'normal']).nullable(),
    sharp: z.boolean(),
    thresholds: z.object({ h1_pct: z.number(), h24_pct: z.number() }),
    source: z.enum(['derivatives_underlyings', 'derivatives_tickers']),
    note: z.string().nullable(),
  })
  .openapi('OpenInterest');

export const RealizedVolSchema = z
  .object({
    window_days: z.number(),
    n: z.number(),
    daily_pct: nullableNumber,
    annualized_pct: nullableNumber,
  })
  .openapi('RealizedVolatility');

export const FrequencyRowSchema = z
  .object({
    move_pct: z.number(),
    abs_once_every_days: nullableNumber,
    down_once_every_days: nullableNumber,
    up_once_every_days: nullableNumber,
  })
  .openapi('MoveFrequencyRow');

export const MoveSummarySchema = z
  .object({
    period: z.enum(['daily', 'hourly']),
    window_days: z.number(),
    n: z.number(),
    stdev_pct: nullableNumber,
    abs_percentiles: z
      .object({ p50: z.number(), p75: z.number(), p90: z.number(), p95: z.number(), p99: z.number() })
      .nullable(),
    largest_up_pct: nullableNumber,
    largest_down_pct: nullableNumber,
    frequency: z.array(FrequencyRowSchema).openapi({
      description: 'For each move size: average days between moves at least that large. null = not seen in the window',
    }),
  })
  .openapi('MoveSummary');

export const Move24hSchema = z
  .object({
    change_pct: nullableNumber,
    once_every_days: nullableNumber,
    not_seen_in_days: nullableNumber,
    z_score: nullableNumber.openapi({ description: 'change_pct divided by the stdev of daily moves over 365 days' }),
    abnormal: z.boolean().openapi({ description: 'true when |z_score| >= 2' }),
    sentence: z.string().nullable(),
  })
  .openapi('Move24h');

export const DrawdownSummarySchema = z
  .object({
    window_days: z.number(),
    max_drawdown_pct: z.number(),
    peak_at: z.string().nullable(),
    trough_at: z.string().nullable(),
    recovered_at: z.string().nullable(),
    max_drawdown_recovery_days: nullableNumber,
    current_drawdown_pct: z.number(),
    episode_threshold_pct: z.number(),
    recovered_episode_count: z.number(),
    typical_recovery_days: nullableNumber.openapi({
      description: 'Median days from peak back to peak for recovered drawdowns deeper than episode_threshold_pct',
    }),
  })
  .openapi('DrawdownSummary');

export const VolatilityContextSchema = z
  .object({
    realized: z.array(RealizedVolSchema),
    typical_daily_move_pct: nullableNumber.openapi({ description: 'Median absolute daily move over 365 days' }),
    move_24h: Move24hSchema,
    daily_moves: MoveSummarySchema,
    hourly_moves: MoveSummarySchema,
    drawdown: DrawdownSummarySchema,
    stats_updated_at: z.string(),
  })
  .openapi('VolatilityContext');

export const VenueMarketSchema = z
  .object({
    venue: z.literal('phoenix'),
    source: z.string().openapi({ description: 'Upstream endpoint these numbers come from' }),
    mark_price_usd: z.number(),
    funding_rate_pct: z.number().openapi({ description: "Venue's current funding, percent per funding interval (Phoenix funds hourly)" }),
    funding_interval_hours: z.number().openapi({ description: 'How often the venue settles funding (Phoenix: every hour)' }),
    next_funding_at: z.string().openapi({ description: 'When the next funding payment settles (ISO 8601 UTC), from the venue schedule' }),
    funding_rate_8h_pct: z.number(),
    funding_rate_annualized_pct: z.number(),
    funding_percentile_30d: nullableNumber.openapi({
      description: "Percentile (0-100) of current funding within the venue's own hourly funding history (up to 30 days)",
    }),
    funding_history_samples: z.number(),
    funding_history_days: z.number(),
    open_interest_usd: z.number(),
    volume_24h_usd: z.number(),
    max_leverage: z.number(),
    taker_fee_pct: z.number(),
    market_status: z.string(),
    updated_at: z.string(),
  })
  .openapi('VenueMarket', {
    description:
      "The live venue's (Phoenix) own numbers for this market. Use these for venue funding: CoinGecko's per-ticker funding for Phoenix is a placeholder value. The CoinGecko figures in `funding` are a cross-venue aggregate.",
  });

export const MarketFactsSchema = z
  .object({
    market_cap_usd: nullableNumber,
    market_cap_rank: nullableNumber.openapi({ description: 'Rank by market cap across all coins on CoinGecko (1 = largest)' }),
    volume_24h_usd: nullableNumber.openapi({ description: 'Spot trading volume over 24 hours across exchanges (not perp volume)' }),
    high_24h_usd: nullableNumber,
    low_24h_usd: nullableNumber,
    ath_usd: nullableNumber.openapi({ description: 'All-time high price' }),
    ath_change_pct: nullableNumber.openapi({ description: 'Current price versus the all-time high, percent (-40 = 40% below it)' }),
    circulating_supply: nullableNumber.openapi({ description: 'Coins in circulation, in coin units' }),
    fully_diluted_valuation_usd: nullableNumber.openapi({ description: 'Price times maximum (or total) supply' }),
    image_url: z.string().nullable().openapi({ description: 'Coin logo served by CoinGecko' }),
  })
  .openapi('MarketFacts', {
    description: 'Coin facts from CoinGecko /coins/markets (one batched, cached call for every market). Fields are null when CoinGecko has no value.',
  });

const liveTradable = z.boolean().openapi({
  description:
    'true when the live venue (Phoenix) lists this market and it is active, so it can be traded with real funds. false = practice (paper) trading only.',
});

export const MarketDetailSchema = z
  .object({
    symbol: z.string().openapi({ example: 'SOL' }),
    name: z.string(),
    coingecko_id: z.string(),
    live_tradable: liveTradable,
    price: z.object({
      usd: nullableNumber,
      change_24h_pct: nullableNumber,
      volume_24h_usd: nullableNumber,
      updated_at: z.string().nullable(),
    }),
    funding: FundingSchema.nullable(),
    open_interest: OpenInterestSchema.nullable(),
    volatility: VolatilityContextSchema,
    facts: MarketFactsSchema.nullable(),
    venues: z.array(VenueSchema).openapi({ description: 'Largest perp venues by open interest (CoinGecko)' }),
    venue: VenueMarketSchema.nullable(),
    warnings: z.array(z.string()),
    source: SourceSchema,
  })
  .openapi('MarketDetail');

export const MarketSummarySchema = z
  .object({
    symbol: z.string(),
    name: z.string(),
    coingecko_id: z.string(),
    live_tradable: liveTradable,
    price_usd: nullableNumber,
    change_24h_pct: nullableNumber,
    funding_rate_pct: nullableNumber.openapi({
      description:
        'CoinGecko cross-venue open-interest-weighted funding, percent per venue interval. null when CoinGecko has no perp data for this coin. Venue (Phoenix) funding is in `venue`.',
    }),
    open_interest_usd: nullableNumber.openapi({ description: 'CoinGecko cross-venue perp open interest. null when CoinGecko has no perp data for this coin' }),
    open_interest_change_24h_pct: nullableNumber,
    open_interest_sharp: z.boolean(),
    volatility_30d_annualized_pct: nullableNumber,
    typical_daily_move_pct: nullableNumber,
    move_24h_once_every_days: nullableNumber,
    move_24h_abnormal: z.boolean(),
    facts: MarketFactsSchema.nullable(),
    venue: VenueMarketSchema.nullable().openapi({ description: 'Phoenix numbers for this market; null when live_tradable is false or Phoenix is unreachable' }),
  })
  .openapi('MarketSummary');

export const MarketListSchema = z
  .object({ markets: z.array(MarketSummarySchema), source: SourceSchema })
  .openapi('MarketList');

export const MarketStatsRowSchema = z
  .object({
    asset: z.string(),
    window: z.string(),
    volatility: nullableNumber,
    volatility_daily: nullableNumber,
    move_distribution: z.any(),
    max_drawdown: z.any(),
    funding_pctile: z.any(),
    oi_flags: z.any(),
    sample_count: nullableNumber,
    data_from: z.string().nullable(),
    data_to: z.string().nullable(),
    updated_at: z.string(),
  })
  .openapi('MarketStatsRow');

export const HISTORY_WINDOWS = ['15m', '1h', '1d'] as const;
export type HistoryWindow = (typeof HISTORY_WINDOWS)[number];

export const PricePointSchema = z
  .object({
    t: z.string().openapi({ example: '2026-12-04T00:00:00.000Z' }),
    price: z.number().openapi({ description: 'The line: CoinGecko aggregated spot price, USD' }),
    index: nullableNumber.openapi({ description: 'The centre (venue oracle or index). null: not available historically; draw it flat at the spot price' }),
  })
  .openapi('PricePoint');

export const PriceHistorySchema = z
  .object({
    symbol: z.string(),
    window: z.enum(HISTORY_WINDOWS),
    points: z.array(PricePointSchema).openapi({ description: 'Oldest first, ending at the latest available point (about now)' }),
    requested_points: z.number().openapi({ description: 'Points the client asked for: 180 (15m), 240 (1h), 288 (1d)' }),
    requested_interval_s: z.number().openapi({ description: 'Spacing that would give requested_points over the window' }),
    interval_s: nullableNumber.openapi({ description: 'Actual median spacing between returned points' }),
    coarser_than_requested: z.boolean().openapi({ description: 'true when the data available is coarser than asked for (fewer points)' }),
    note: z.string().nullable().openapi({ description: 'Plain explanation when coarser_than_requested is true' }),
    price_source: z.string(),
    index_source: z.string().nullable(),
    source: SourceSchema,
  })
  .openapi('PriceHistory');

export type PriceHistory = z.infer<typeof PriceHistorySchema>;

export const CANDLE_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const;
export type CandleInterval = (typeof CANDLE_INTERVALS)[number];
export const CANDLE_LIMIT_DEFAULT = 60;
export const CANDLE_LIMIT_MAX = 200;

export const CandleSchema = z
  .object({
    t: z.string().openapi({ description: 'Candle open time (UTC, ISO 8601)', example: '2026-12-04T12:00:00.000Z' }),
    t_unix: z.number().openapi({ description: 'Candle open time, unix seconds' }),
    o: z.number().openapi({ description: 'First trade price in the interval, USD' }),
    h: z.number(),
    l: z.number(),
    c: z.number().openapi({ description: 'Last trade price in the interval, USD (latest trade when the candle is forming)' }),
    v: nullableNumber.openapi({ description: 'Traded volume in the pool during the interval, USD' }),
  })
  .openapi('Candle');

export const CandlePoolSchema = z
  .object({
    network: z.string().openapi({ example: 'solana' }),
    dex: z.string().openapi({ example: 'Orca' }),
    pair: z.string().openapi({ example: 'SOL/USDC' }),
    address: z.string(),
  })
  .openapi('CandlePool');

export const CandlesSchema = z
  .object({
    symbol: z.string(),
    interval: z.enum(CANDLE_INTERVALS),
    interval_s: z.number(),
    candles: z.array(CandleSchema).openapi({ description: 'Oldest first. Only intervals with at least one trade; never filled or interpolated' }),
    requested: z.number().openapi({ description: 'Candles asked for (limit)' }),
    returned: z.number(),
    last_candle_forming: z.boolean().openapi({ description: 'true when the newest candle\'s interval has not ended yet, so it will still change' }),
    missing_intervals: z.number().openapi({
      description: 'Intervals inside the returned span (and up to the current interval) with no trade, so no candle. Usually 0',
    }),
    note: z.string().nullable().openapi({ description: 'Plain explanation when fewer candles came back than asked for, or intervals are missing' }),
    price_basis: z.literal('dex_pool_trades').openapi({
      description:
        "Prices are trades in one deep DEX pool (see pool.pair; mostly against USDC or USDT, a few against SOL, WETH or BTCB), converted to USD by CoinGecko. Not CoinGecko's cross-exchange aggregate",
    }),
    pool: CandlePoolSchema,
    price_source: z.string().openapi({ description: 'CoinGecko endpoint the candles came from' }),
    source: SourceSchema,
  })
  .openapi('Candles');

export type Candle = z.infer<typeof CandleSchema>;
export type Candles = z.infer<typeof CandlesSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type Venue = z.infer<typeof VenueSchema>;
export type VenueMarket = z.infer<typeof VenueMarketSchema>;
export type Funding = z.infer<typeof FundingSchema>;
export type FundingPercentile = z.infer<typeof FundingPercentileSchema>;
export type OpenInterest = z.infer<typeof OpenInterestSchema>;
export type MoveSummary = z.infer<typeof MoveSummarySchema>;
export type VolatilityContext = z.infer<typeof VolatilityContextSchema>;
export type MarketFacts = z.infer<typeof MarketFactsSchema>;
export type MarketDetail = z.infer<typeof MarketDetailSchema>;
export type MarketSummary = z.infer<typeof MarketSummarySchema>;
export type MarketList = z.infer<typeof MarketListSchema>;
export type MarketStatsRow = z.infer<typeof MarketStatsRowSchema>;
