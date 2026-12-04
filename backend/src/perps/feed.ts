/**
 * MarketFeed: the market numbers the paper adapter and the trigger engine need, behind one
 * interface so the scripted price-path harness can replace live data with a recorded or
 * synthetic series.
 */
import type { MarketService } from '../market/service.js';
import type { VenueMarketData } from './phoenix/adapter.js';

export interface MarketPoint {
  symbol: string;
  price: number;
  at: string;
  /** Rolling 24h change, percent. */
  change24hPct: number | null;
  /** Standard deviation of daily moves over the last year, percent. */
  dailyStdevPct: number | null;
  /** Funding normalized to percent per hour. Positive: longs pay shorts. */
  fundingRatePctPerHour: number | null;
  fundingSource: string | null;
  /** Percentile (0-100) of current funding within its own ~30-day history; null when history is short. */
  fundingPercentile: number | null;
  fundingPercentileSource: string | null;
  oiChange1hPct: number | null;
  oiChange24hPct: number | null;
}

export interface MarketFeed {
  /** Current mark price used for fills and valuation. */
  price(symbol: string): Promise<number>;
  point(symbol: string): Promise<MarketPoint>;
}

export interface VenueSource {
  venueMarket(symbol: string): Promise<VenueMarketData>;
}

/** CoinGecko funding is percent per venue interval, not normalized; most venues fund every 8 hours. */
export const COINGECKO_FUNDING_ASSUMED_INTERVAL_HOURS = 8;

/**
 * Live feed: prices from CoinGecko (through the market module). Funding prefers the venue's own
 * hourly rate and history (Phoenix), because CoinGecko's per-venue figure for Phoenix is a
 * placeholder (see docs/VENUE.md); it falls back to CoinGecko's open-interest-weighted rate.
 */
export class LiveMarketFeed implements MarketFeed {
  constructor(
    private readonly market: MarketService,
    private readonly venue?: VenueSource,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async price(symbol: string): Promise<number> {
    const s = await this.market.spot(symbol);
    if (s.price === null) throw new Error(`No price for ${symbol}`);
    return s.price;
  }

  async point(symbol: string): Promise<MarketPoint> {
    const [spot, agg, stats, venue] = await Promise.all([
      this.market.spot(symbol),
      this.market.perpAggregate(symbol).catch(() => undefined),
      this.market.getStats(symbol).catch(() => null),
      this.venue ? this.venue.venueMarket(symbol).catch(() => null) : Promise.resolve(null),
    ]);
    if (spot.price === null) throw new Error(`No price for ${symbol}`);

    let fundingRatePctPerHour: number | null = null;
    let fundingSource: string | null = null;
    let fundingPercentile: number | null = null;
    let fundingPercentileSource: string | null = null;
    if (venue) {
      fundingRatePctPerHour = venue.funding_rate_pct / venue.funding_interval_hours;
      fundingSource = 'phoenix';
      if (venue.funding_percentile_30d !== null) {
        fundingPercentile = venue.funding_percentile_30d;
        fundingPercentileSource = 'phoenix_funding_history';
      }
    }
    if (fundingRatePctPerHour === null && agg?.fundingRatePct != null) {
      fundingRatePctPerHour = agg.fundingRatePct / COINGECKO_FUNDING_ASSUMED_INTERVAL_HOURS;
      fundingSource = `coingecko:${agg.source}`;
    }
    if (fundingPercentile === null && agg?.fundingRatePct != null) {
      const p = await this.market.fundingPercentile(symbol, agg.fundingRatePct).catch(() => null);
      if (p?.value != null) {
        fundingPercentile = p.value;
        fundingPercentileSource = 'sine_recorded_coingecko';
      }
    }
    return {
      symbol,
      price: spot.price,
      at: this.now().toISOString(),
      change24hPct: spot.change24hPct,
      dailyStdevPct: stats?.windows['365d'].daily.stdev_pct ?? null,
      fundingRatePctPerHour,
      fundingSource,
      fundingPercentile,
      fundingPercentileSource,
      oiChange1hPct: agg?.oiChange1hPct ?? null,
      oiChange24hPct: agg?.oiChange24hPct ?? null,
    };
  }
}
