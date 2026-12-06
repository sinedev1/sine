/**
 * Market module: combines CoinGecko data with stored derived stats into the shapes the
 * API serves. All CoinGecko access goes through CoinGeckoClient.
 */
import type { Db } from '../db/index.js';
import type { VenueMarketData } from '../perps/phoenix/adapter.js';
import { ASSETS, DAILY_HISTORY_DAYS, HOURLY_HISTORY_DAYS, findAsset, type AssetDef } from './assets.js';
import { ENDPOINT_TTL_MS, type CoinGeckoClient } from './coingecko/client.js';
import type { CoinMarket, DerivativeTicker, DerivativeUnderlying, MarketChartResponse } from './coingecko/types.js';
import { CANDLE_LIMIT_DEFAULT, CANDLE_LIMIT_MAX } from './dto.js';
import type {
  Candle,
  CandleInterval,
  Candles,
  Funding,
  FundingPercentile,
  MarketDetail,
  MarketFacts,
  MarketList,
  MarketStatsRow,
  MarketSummary,
  MoveSummary,
  HistoryWindow,
  PriceHistory,
  OpenInterest,
  Source,
  Venue,
  VenueMarket,
  VolatilityContext,
} from './dto.js';
import {
  DAY_MS,
  HOUR_MS,
  describeMoveFrequency,
  drawdowns,
  median,
  moveDistribution,
  moveFrequency,
  openInterestFlags,
  pctReturns,
  percentileRank,
  realizedVolatility,
  regularize,
  type DrawdownStats,
  type MoveDistribution,
  type Point,
  type RealizedVol,
} from './stats.js';

export const ATTRIBUTION = 'Market data provided by CoinGecko';
export const ATTRIBUTION_URL = 'https://www.coingecko.com';

export class UnknownMarketError extends Error {
  constructor(public readonly symbol: string) {
    super(`Unknown market "${symbol}". Supported: ${ASSETS.map((a) => a.symbol).join(', ')}`);
    this.name = 'UnknownMarketError';
  }
}

/** Lookback windows stored in market_stats, with the drawdown depth that counts as an episode. */
export const STAT_WINDOWS = [
  { key: '7d', days: 7, drawdownThresholdPct: 3 },
  { key: '30d', days: 30, drawdownThresholdPct: 5 },
  { key: '90d', days: 90, drawdownThresholdPct: 10 },
  { key: '365d', days: 365, drawdownThresholdPct: 10 },
] as const;
export type WindowKey = (typeof STAT_WINDOWS)[number]['key'];

/** Minimum own-history samples before a funding percentile is reported. */
export const MIN_FUNDING_SAMPLES = 24;
export const FUNDING_LOOKBACK_DAYS = 30;
const SNAPSHOT_MIN_GAP_MS = 4.5 * 60_000;

export interface WindowStats {
  window: WindowKey;
  vol: RealizedVol;
  daily: MoveDistribution;
  hourly: MoveDistribution | null;
  drawdown: DrawdownStats;
  dataFrom: string | null;
  dataTo: string | null;
  /** Daily percent returns; kept on the 365d row so any move can be placed in the distribution. */
  dailyReturnsPct?: number[];
}

export interface AssetStats {
  asset: string;
  updatedAt: string;
  windows: Record<WindowKey, WindowStats>;
}

export interface PerpAggregate {
  fundingRatePct: number | null;
  openInterestUsd: number | null;
  oiChange1hPct: number | null;
  oiChange24hPct: number | null;
  source: 'derivatives_underlyings' | 'derivatives_tickers';
}

export interface MarketServiceOptions {
  /** Stored stats older than this are recomputed. */
  statsMaxAgeMs: number;
  /** Write funding/OI snapshots (live mode only; offline data would repeat one moment). */
  recordSnapshots: boolean;
  now?: () => number;
  logger?: (msg: string) => void;
  /** The live venue's own market numbers (Phoenix), shown next to CoinGecko's and labelled by source. */
  venue?: {
    venueMarket(symbol: string): Promise<VenueMarketData>;
    /** Whether the venue lists the market and it is active (cached market list, no per-symbol call). */
    listsMarket?(symbol: string): Promise<boolean>;
  };
}

const isoOrNull = (ms: number | undefined | null) => (ms ? new Date(ms).toISOString() : null);
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
const toIso = (v: unknown): string | null =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
const pct = (fraction: number | null) => (fraction === null ? null : fraction * 100);

export class MarketService {
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  /** Background stats refreshes in flight, one per symbol. */
  private readonly refreshing = new Map<string, Promise<unknown>>();

  constructor(
    private readonly db: Db,
    private readonly cg: CoinGeckoClient,
    private readonly opts: MarketServiceOptions,
  ) {
    this.now = opts.now ?? Date.now;
    this.log = opts.logger ?? (() => {});
  }

  private source(): Source {
    return {
      provider: 'CoinGecko',
      attribution: ATTRIBUTION,
      attribution_url: ATTRIBUTION_URL,
      mode: this.cg.status().mode === 'live' ? 'live' : 'offline',
      generated_at: new Date(this.now()).toISOString(),
    };
  }

  private resolve(symbol: string): AssetDef {
    const asset = findAsset(symbol);
    if (!asset) throw new UnknownMarketError(symbol);
    return asset;
  }

  // ------------------------------------------------------------------ stats

  /** Fetch price history and compute stats for every window. Pure computation plus two cached calls. */
  async computeStats(asset: AssetDef): Promise<AssetStats> {
    const [dailyChart, hourlyChart] = await Promise.all([
      this.cg.marketChart(asset.coingeckoId, DAILY_HISTORY_DAYS),
      this.cg.marketChart(asset.coingeckoId, HOURLY_HISTORY_DAYS),
    ]);
    return computeAssetStats(asset.symbol, dailyChart, hourlyChart, new Date(this.now()).toISOString());
  }

  /** Compute and upsert market_stats rows for one asset. */
  async refreshStats(symbol: string): Promise<AssetStats> {
    const asset = this.resolve(symbol);
    const stats = await this.computeStats(asset);
    for (const w of STAT_WINDOWS) {
      const s = stats.windows[w.key];
      await this.db.query(
        `insert into market_stats (asset, "window", volatility, volatility_daily, move_distribution, max_drawdown,
           sample_count, data_from, data_to, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         on conflict (asset, "window") do update set
           volatility = excluded.volatility, volatility_daily = excluded.volatility_daily,
           move_distribution = excluded.move_distribution, max_drawdown = excluded.max_drawdown,
           sample_count = excluded.sample_count, data_from = excluded.data_from, data_to = excluded.data_to,
           updated_at = excluded.updated_at`,
        [
          asset.symbol,
          w.key,
          s.vol.annualized,
          s.vol.daily,
          JSON.stringify({ daily: s.daily, hourly: s.hourly, daily_returns_pct: s.dailyReturnsPct ?? null }),
          JSON.stringify(s.drawdown),
          s.vol.n,
          s.dataFrom,
          s.dataTo,
          stats.updatedAt,
        ],
      );
    }
    this.log(`market: stats refreshed for ${asset.symbol}`);
    return stats;
  }

  /**
   * Stored stats if fresh, otherwise recompute. With allowStale, stored stats that are only stale
   * are returned at once and refreshed in the background (the market list uses this).
   */
  async getStats(symbol: string, opts: { allowStale?: boolean } = {}): Promise<AssetStats> {
    const asset = this.resolve(symbol);
    const { rows } = await this.db.query<Record<string, unknown>>(
      `select * from market_stats where asset = $1`,
      [asset.symbol],
    );
    const complete = rows.length === STAT_WINDOWS.length;
    const fresh = complete && rows.every((r) => this.now() - new Date(toIso(r.updated_at)!).getTime() < this.opts.statsMaxAgeMs);
    if (!fresh && !(complete && opts.allowStale)) return this.refreshStats(asset.symbol);
    if (!fresh && !this.refreshing.has(asset.symbol)) {
      const p = this.refreshStats(asset.symbol)
        .catch((err: Error) => this.log(`market: background stats refresh failed for ${asset.symbol}: ${err.message}`))
        .finally(() => this.refreshing.delete(asset.symbol));
      this.refreshing.set(asset.symbol, p);
    }
    const windows = {} as Record<WindowKey, WindowStats>;
    for (const r of rows) {
      const key = r.window as WindowKey;
      const md = r.move_distribution as { daily: MoveDistribution; hourly: MoveDistribution | null; daily_returns_pct: number[] | null };
      const w = STAT_WINDOWS.find((x) => x.key === key)!;
      windows[key] = {
        window: key,
        vol: { window_days: w.days, n: Number(r.sample_count ?? 0), daily: num(r.volatility_daily), annualized: num(r.volatility) },
        daily: md.daily,
        hourly: md.hourly,
        drawdown: r.max_drawdown as DrawdownStats,
        dataFrom: toIso(r.data_from),
        dataTo: toIso(r.data_to),
        dailyReturnsPct: md.daily_returns_pct ?? undefined,
      };
    }
    const updatedAt = rows.map((r) => toIso(r.updated_at)!).sort()[0]!;
    return { asset: asset.symbol, updatedAt, windows };
  }

  async getStatsRows(symbol: string): Promise<MarketStatsRow[]> {
    const asset = this.resolve(symbol);
    await this.getStats(asset.symbol);
    const { rows } = await this.db.query<Record<string, unknown>>(
      `select * from market_stats where asset = $1 order by array_position(array['7d','30d','90d','365d'], "window")`,
      [asset.symbol],
    );
    return rows.map((r) => ({
      asset: String(r.asset),
      window: String(r.window),
      volatility: num(r.volatility),
      volatility_daily: num(r.volatility_daily),
      move_distribution: r.move_distribution,
      max_drawdown: r.max_drawdown,
      funding_pctile: r.funding_pctile ?? null,
      oi_flags: r.oi_flags ?? null,
      sample_count: num(r.sample_count),
      data_from: toIso(r.data_from),
      data_to: toIso(r.data_to),
      updated_at: toIso(r.updated_at)!,
    }));
  }

  // ------------------------------------------------------------------ spot price (used by the paper adapter)

  /** Current price and rolling 24h change for one market (one batched, cached CoinGecko call). */
  async spot(symbol: string): Promise<{ price: number | null; change24hPct: number | null; updatedAt: string | null }> {
    const asset = this.resolve(symbol);
    const prices = await this.cg.simplePrice(ASSETS.map((a) => a.coingeckoId));
    const p = prices[asset.coingeckoId];
    return {
      price: p?.usd ?? null,
      change24hPct: p?.usd_24h_change ?? null,
      updatedAt: isoOrNull(p?.last_updated_at ? p.last_updated_at * 1000 : null),
    };
  }

  /** Aggregate funding and open interest for one market. */
  async perpAggregate(symbol: string): Promise<PerpAggregate | undefined> {
    const asset = this.resolve(symbol);
    return (await this.perpAggregates()).get(asset.coingeckoId);
  }

  /** Whether the live venue (Phoenix) lists this market. false when there is no venue or it cannot be reached. */
  async liveTradable(symbol: string): Promise<boolean> {
    const v = this.opts.venue;
    if (!v?.listsMarket) return false;
    return v.listsMarket(this.resolve(symbol).symbol).catch(() => false);
  }

  /** Coin facts for every market from one batched, cached /coins/markets call, keyed by coin id. */
  async facts(): Promise<Map<string, MarketFacts>> {
    const rows = await this.cg.coinsMarkets(ASSETS.map((a) => a.coingeckoId));
    return new Map(rows.map((r) => [r.id, toFacts(r)]));
  }

  private async venueData(symbol: string, warnings?: string[], tradable = true): Promise<VenueMarket | null> {
    if (!this.opts.venue || !tradable) return null;
    try {
      return toVenueMarket(await this.opts.venue.venueMarket(symbol));
    } catch (err) {
      warnings?.push(`Venue (Phoenix) data unavailable: ${(err as Error).message}`);
      return null;
    }
  }

  // ------------------------------------------------------------------ perps: funding and open interest

  private async perpAggregates(): Promise<Map<string, PerpAggregate>> {
    const out = new Map<string, PerpAggregate>();
    if (this.cg.has('derivativesUnderlyings')) {
      try {
        const rows = await this.cg.derivativesUnderlyings(ASSETS.map((a) => a.coingeckoId));
        for (const r of rows) out.set(r.id, fromUnderlying(r));
        return out;
      } catch (err) {
        this.log(`market: /derivatives/underlyings unavailable, using per-ticker fallback (${(err as Error).message})`);
      }
    }
    // Fallback (Demo plan): aggregate the per-venue tickers ourselves.
    for (const a of ASSETS) {
      const tickers = await this.cg.derivativesTickers(a.coingeckoId);
      out.set(a.coingeckoId, aggregateTickers(tickers));
    }
    return out;
  }

  /**
   * Median funding over sine's own recorded 30-day history, in the rate CoinGecko reports (percent
   * per venue interval, not normalized). null under MIN_FUNDING_SAMPLES readings.
   */
  async fundingMedian(symbol: string): Promise<{ median_pct: number; samples: number; coverage_days: number } | null> {
    const since = new Date(this.now() - FUNDING_LOOKBACK_DAYS * DAY_MS).toISOString();
    const { rows } = await this.db.query<{ funding_rate: unknown; taken_at: unknown }>(
      `select funding_rate, taken_at from market_snapshots where asset = $1 and taken_at >= $2 and funding_rate is not null order by taken_at`,
      [symbol, since],
    );
    if (rows.length < MIN_FUNDING_SAMPLES) return null;
    const xs = rows.map((r) => Number(r.funding_rate)).filter(Number.isFinite).sort((a, b) => a - b);
    if (!xs.length) return null;
    const mid = Math.floor(xs.length / 2);
    const med = xs.length % 2 ? xs[mid]! : (xs[mid - 1]! + xs[mid]!) / 2;
    const first = new Date(toIso(rows[0]!.taken_at)!).getTime();
    const last = new Date(toIso(rows[rows.length - 1]!.taken_at)!).getTime();
    return { median_pct: med, samples: xs.length, coverage_days: (last - first) / DAY_MS };
  }

  /** Percentile of the current funding rate within sine's own recorded 30-day history. */
  async fundingPercentile(symbol: string, currentPct: number | null): Promise<FundingPercentile> {
    const since = new Date(this.now() - FUNDING_LOOKBACK_DAYS * DAY_MS).toISOString();
    const { rows } = await this.db.query<{ funding_rate: unknown; taken_at: unknown }>(
      `select funding_rate, taken_at from market_snapshots
       where asset = $1 and taken_at >= $2 and funding_rate is not null order by taken_at`,
      [symbol, since],
    );
    const samples = rows.map((r) => Number(r.funding_rate));
    const first = rows[0] ? new Date(toIso(rows[0].taken_at)!).getTime() : null;
    const last = rows.length ? new Date(toIso(rows[rows.length - 1]!.taken_at)!).getTime() : null;
    const coverage = first !== null && last !== null ? (last - first) / DAY_MS : 0;
    const coverageText = `${rows.length} samples over ${coverage.toFixed(1)} days`;
    const why =
      'CoinGecko has no funding-rate history endpoint, so sine records funding every 5 minutes while it runs live and ranks against that.';
    if (currentPct === null || rows.length < MIN_FUNDING_SAMPLES) {
      return {
        value: null,
        lookback_days: FUNDING_LOOKBACK_DAYS,
        samples: rows.length,
        coverage_days: coverage,
        full_window: false,
        note: `Not enough history for a funding percentile yet (${coverageText}; need at least ${MIN_FUNDING_SAMPLES}). ${why}`,
      };
    }
    const full = coverage >= FUNDING_LOOKBACK_DAYS - 1;
    return {
      value: percentileRank(currentPct, samples),
      lookback_days: FUNDING_LOOKBACK_DAYS,
      samples: rows.length,
      coverage_days: coverage,
      full_window: full,
      note: full
        ? `Percentile versus this asset's own funding over the last 30 days (${coverageText}).`
        : `Percentile versus only ${coverage.toFixed(1)} days of recorded funding, not the full 30 (${coverageText}). ${why}`,
    };
  }

  /** Store a funding/OI snapshot unless one was taken in the last few minutes. Live mode only. */
  async recordSnapshot(symbol: string, price: number | null, agg: PerpAggregate | undefined, force = false): Promise<boolean> {
    if (!this.opts.recordSnapshots || !agg) return false;
    if (!force) {
      const { rows } = await this.db.query<{ taken_at: unknown }>(
        `select taken_at from market_snapshots where asset = $1 order by taken_at desc limit 1`,
        [symbol],
      );
      const lastAt = rows[0] ? new Date(toIso(rows[0].taken_at)!).getTime() : 0;
      if (this.now() - lastAt < SNAPSHOT_MIN_GAP_MS) return false;
    }
    await this.db.query(
      `insert into market_snapshots (asset, taken_at, price, funding_rate, open_interest, source, raw)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        symbol,
        new Date(this.now()).toISOString(),
        price,
        agg.fundingRatePct,
        agg.openInterestUsd,
        `coingecko:${agg.source}`,
        JSON.stringify(agg),
      ],
    );
    return true;
  }

  /** Snapshot funding and OI for every asset (called by the jobs module). */
  async snapshotAll(): Promise<number> {
    const [prices, aggs] = await Promise.all([this.cg.simplePrice(ASSETS.map((a) => a.coingeckoId)), this.perpAggregates()]);
    let n = 0;
    for (const a of ASSETS) {
      if (await this.recordSnapshot(a.symbol, prices[a.coingeckoId]?.usd ?? null, aggs.get(a.coingeckoId))) n++;
    }
    return n;
  }

  // ------------------------------------------------------------------ price history (chart)

  /**
   * Price line for the chart. CoinGecko market_chart with days=1 returns 5-minute points for the
   * last 24 hours (auto granularity on every plan), so 1d gets about 288 points, while 1h and 15m
   * get only the 5-minute points inside the window. The response says so plainly when that is
   * coarser than requested; points are never interpolated.
   */
  async history(symbol: string, window: HistoryWindow): Promise<PriceHistory> {
    const asset = this.resolve(symbol);
    const spec = HISTORY_SPEC[window];
    const chart = await this.cg.marketChart(asset.coingeckoId, 1);
    const all = (chart.prices ?? []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0]);
    const end = all.length ? all[all.length - 1]![0] : this.now();
    const inWindow = all.filter((p) => p[0] >= end - spec.ms);
    const gaps = inWindow.slice(1).map((p, i) => (p[0] - inWindow[i]![0]) / 1000);
    const interval = gaps.length ? Math.round(median(gaps)) : null;
    const requestedInterval = Math.round(spec.ms / 1000 / spec.points);
    const coarser = inWindow.length < spec.points * 0.9;
    return {
      symbol: asset.symbol,
      window,
      points: inWindow.map(([t, price]) => ({ t: new Date(t).toISOString(), price, index: null })),
      requested_points: spec.points,
      requested_interval_s: requestedInterval,
      interval_s: interval,
      coarser_than_requested: coarser,
      note: coarser
        ? `CoinGecko's finest price history is about one point every ${Math.round((interval ?? 300) / 60)} minutes, so this ${window} window has ${inWindow.length} points instead of ${spec.points}. The points are real prices, not interpolated.`
        : null,
      price_source: `coingecko:/coins/${asset.coingeckoId}/market_chart?days=1`,
      index_source: null,
      source: this.source(),
    };
  }

  // ------------------------------------------------------------------ candles (chart)

  /**
   * OHLC candles for the chart from CoinGecko's onchain pool OHLCV (GeckoTerminal data) for the
   * market's configured DEX pool. Every interval maps straight onto an upstream timeframe, so no
   * candle is built here; intervals with no trade are absent (never filled) and counted in
   * missing_intervals. One upstream call per (pool, interval), always for the maximum count, so
   * every limit shares the cache.
   */
  async candles(symbol: string, interval: CandleInterval, limit = CANDLE_LIMIT_DEFAULT): Promise<Candles> {
    const asset = this.resolve(symbol);
    const spec = CANDLE_SPEC[interval];
    const n = Math.max(1, Math.min(CANDLE_LIMIT_MAX, Math.floor(limit)));
    const pool = asset.chartPool;
    const res = await this.cg.poolOhlcv(
      pool.network,
      pool.address,
      spec.timeframe,
      spec.aggregate,
      CANDLE_LIMIT_MAX,
      ENDPOINT_TTL_MS.onchainOhlcv[interval],
      pool.token,
    );
    const nowS = Math.floor(this.now() / 1000);
    const candles = toCandles(res?.data?.attributes?.ohlcv_list ?? [], spec.seconds).slice(-n);
    const last = candles[candles.length - 1];
    const live = this.cg.status().mode === 'live';
    // Offline fixtures are a frozen moment: nothing is forming and "now" is the end of the recording.
    const refS = live ? nowS : (last?.t_unix ?? nowS) + spec.seconds - 1;
    const forming = !!last && live && last.t_unix + spec.seconds > nowS;
    const currentSlot = Math.floor(refS / spec.seconds) * spec.seconds;
    const missing = candles.length ? countMissing(candles, spec.seconds, currentSlot) : 0;
    const notes: string[] = [];
    if (candles.length < n) {
      notes.push(
        `The ${pool.pair} pool has ${candles.length} ${interval} candles of history${candles.length ? ` (since ${candles[0]!.t.slice(0, 10)})` : ''}, fewer than the ${n} asked for.`,
      );
    }
    if (missing > 0) {
      notes.push(`${missing} ${interval} interval${missing === 1 ? '' : 's'} in this span had no trade in the pool, so ${missing === 1 ? 'it has' : 'they have'} no candle. Nothing is filled in.`);
    }
    return {
      symbol: asset.symbol,
      interval,
      interval_s: spec.seconds,
      candles,
      requested: n,
      returned: candles.length,
      last_candle_forming: forming,
      missing_intervals: missing,
      note: notes.length ? notes.join(' ') : null,
      price_basis: 'dex_pool_trades',
      pool: { network: pool.network, dex: pool.dex, pair: pool.pair, address: pool.address },
      price_source: `coingecko:/onchain/networks/${pool.network}/pools/${pool.address}/ohlcv/${spec.timeframe}?aggregate=${spec.aggregate}${pool.token ? `&token=${pool.token}` : ''}`,
      source: this.source(),
    };
  }

  // ------------------------------------------------------------------ API shapes

  async getMarket(symbol: string): Promise<MarketDetail> {
    const asset = this.resolve(symbol);
    const warnings: string[] = [];
    const tradable = await this.liveTradable(asset.symbol);
    const [prices, aggs, tickers, stats, venue, facts] = await Promise.all([
      this.cg.simplePrice(ASSETS.map((a) => a.coingeckoId)),
      this.perpAggregates().catch((err: Error) => {
        warnings.push(`Funding and open interest unavailable: ${err.message}`);
        return new Map<string, PerpAggregate>();
      }),
      this.cg.derivativesTickers(asset.coingeckoId).catch((err: Error) => {
        warnings.push(`Per-venue perp tickers unavailable: ${err.message}`);
        return [] as DerivativeTicker[];
      }),
      this.getStats(asset.symbol),
      this.venueData(asset.symbol, warnings, tradable),
      this.facts().catch((err: Error) => {
        warnings.push(`Coin facts (market cap, ATH, supply) unavailable: ${err.message}`);
        return new Map<string, MarketFacts>();
      }),
    ]);
    const p = prices[asset.coingeckoId];
    const price = p?.usd ?? null;
    const change24h = p?.usd_24h_change ?? null;
    const agg = aggs.get(asset.coingeckoId);

    await this.recordSnapshot(asset.symbol, price, agg).catch((err: Error) =>
      this.log(`market: snapshot failed for ${asset.symbol}: ${err.message}`),
    );

    let funding: Funding | null = null;
    let openInterest: OpenInterest | null = null;
    if (agg) {
      const rates = tickers.map((t) => t.funding_rate).filter((r): r is number => Number.isFinite(r));
      const pctile = await this.fundingPercentile(asset.symbol, agg.fundingRatePct);
      funding = {
        rate_pct: agg.fundingRatePct,
        source: agg.source,
        interval_note:
          'Rates are percent per each venue\'s funding interval as reported by CoinGecko. Most venues fund every 8 hours; some (for example Hyperliquid) fund hourly. CoinGecko does not normalize them.',
        cross_venue: {
          venues: rates.length,
          min_pct: rates.length ? Math.min(...rates) : null,
          median_pct: rates.length ? median(rates) : null,
          max_pct: rates.length ? Math.max(...rates) : null,
        },
        percentile_30d: pctile,
      };
      const flags = openInterestFlags(agg.oiChange1hPct, agg.oiChange24hPct);
      openInterest = {
        usd: agg.openInterestUsd,
        change_1h_pct: flags.change_1h_pct,
        change_24h_pct: flags.change_24h_pct,
        flag_1h: flags.flag_1h,
        flag_24h: flags.flag_24h,
        sharp: flags.sharp,
        thresholds: flags.thresholds,
        source: agg.source,
        note:
          agg.source === 'derivatives_tickers'
            ? 'Summed from the top perp venues by open interest; change figures need the paid /derivatives/underlyings endpoint.'
            : null,
      };
      await this.db
        .query(`update market_stats set funding_pctile = $3, oi_flags = $4 where asset = $1 and "window" = $2`, [
          asset.symbol,
          '30d',
          JSON.stringify(pctile),
          JSON.stringify(flags),
        ])
        .catch(() => {});
    }

    if (this.cg.status().mode !== 'live') {
      warnings.push('Offline mode: data comes from recorded CoinGecko responses, not live prices.');
    }

    return {
      symbol: asset.symbol,
      name: asset.name,
      coingecko_id: asset.coingeckoId,
      live_tradable: tradable,
      price: {
        usd: price,
        change_24h_pct: change24h,
        volume_24h_usd: p?.usd_24h_vol ?? null,
        updated_at: isoOrNull(p?.last_updated_at ? p.last_updated_at * 1000 : null),
      },
      funding,
      open_interest: openInterest,
      volatility: volatilityContext(asset.symbol, stats, change24h),
      facts: facts.get(asset.coingeckoId) ?? null,
      venues: tickers.slice(0, 5).map(toVenue),
      venue,
      warnings,
      source: this.source(),
    };
  }

  /**
   * Every market for the list. Price, change, funding, open interest and facts come from three
   * batched, cached calls for all markets. Volatility comes from stored market_stats: stale rows
   * are served and refreshed in the background, so only a market with no stored stats costs its
   * two history calls here.
   */
  async listMarkets(): Promise<MarketList> {
    const [prices, aggs, facts] = await Promise.all([
      this.cg.simplePrice(ASSETS.map((a) => a.coingeckoId)),
      this.perpAggregates().catch(() => new Map<string, PerpAggregate>()),
      this.facts().catch((err: Error) => {
        this.log(`market: coin facts unavailable (${err.message})`);
        return new Map<string, MarketFacts>();
      }),
    ]);
    const markets = await Promise.all(
      ASSETS.map(async (a): Promise<MarketSummary> => {
        const tradable = await this.liveTradable(a.symbol);
        const [stats, venue] = await Promise.all([this.getStats(a.symbol, { allowStale: true }), this.venueData(a.symbol, undefined, tradable)]);
        const p = prices[a.coingeckoId];
        const agg = aggs.get(a.coingeckoId);
        await this.recordSnapshot(a.symbol, p?.usd ?? null, agg).catch(() => false);
        const vol = volatilityContext(a.symbol, stats, p?.usd_24h_change ?? null);
        const flags = openInterestFlags(agg?.oiChange1hPct ?? null, agg?.oiChange24hPct ?? null);
        return {
          symbol: a.symbol,
          name: a.name,
          coingecko_id: a.coingeckoId,
          live_tradable: tradable,
          price_usd: p?.usd ?? null,
          change_24h_pct: p?.usd_24h_change ?? null,
          funding_rate_pct: agg?.fundingRatePct ?? null,
          open_interest_usd: agg?.openInterestUsd ?? null,
          open_interest_change_24h_pct: agg?.oiChange24hPct ?? null,
          open_interest_sharp: flags.sharp,
          volatility_30d_annualized_pct: vol.realized.find((r) => r.window_days === 30)?.annualized_pct ?? null,
          typical_daily_move_pct: vol.typical_daily_move_pct,
          move_24h_once_every_days: vol.move_24h.once_every_days,
          move_24h_abnormal: vol.move_24h.abnormal,
          facts: facts.get(a.coingeckoId) ?? null,
          venue,
        };
      }),
    );
    return { markets, source: this.source() };
  }
}

// -------------------------------------------------------------------- pure helpers

const HISTORY_SPEC: Record<HistoryWindow, { ms: number; points: number }> = {
  '15m': { ms: 15 * 60_000, points: 180 },
  '1h': { ms: HOUR_MS, points: 240 },
  '1d': { ms: DAY_MS, points: 288 },
};

export const CANDLE_SPEC: Record<CandleInterval, { timeframe: 'minute' | 'hour' | 'day'; aggregate: number; seconds: number }> = {
  '1m': { timeframe: 'minute', aggregate: 1, seconds: 60 },
  '5m': { timeframe: 'minute', aggregate: 5, seconds: 300 },
  '15m': { timeframe: 'minute', aggregate: 15, seconds: 900 },
  '1h': { timeframe: 'hour', aggregate: 1, seconds: 3600 },
  '4h': { timeframe: 'hour', aggregate: 4, seconds: 14_400 },
  '1d': { timeframe: 'day', aggregate: 1, seconds: 86_400 },
};

/** Upstream rows ([open unix s, o, h, l, c, v], newest first) to candles, oldest first, one per interval. */
export function toCandles(rows: ReadonlyArray<ReadonlyArray<number>>, intervalS: number): Candle[] {
  const bySlot = new Map<number, Candle>();
  for (const r of rows) {
    const [t, o, h, l, c, v] = r;
    if (![t, o, h, l, c].every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0)) continue;
    if (t! % intervalS !== 0) continue; // not on this interval's grid: not a candle of this interval
    bySlot.set(t!, {
      t: new Date(t! * 1000).toISOString(),
      t_unix: t!,
      o: o!,
      h: h!,
      l: l!,
      c: c!,
      v: typeof v === 'number' && Number.isFinite(v) ? v : null,
    });
  }
  return [...bySlot.values()].sort((a, b) => a.t_unix - b.t_unix);
}

/**
 * Interval slots with no candle from the first candle up to the one before the current slot. The
 * current slot is left out: its first trades may simply not be indexed yet.
 */
export function countMissing(candles: Candle[], intervalS: number, currentSlotS: number): number {
  if (!candles.length) return 0;
  const first = candles[0]!.t_unix;
  const end = Math.max(currentSlotS - intervalS, candles[candles.length - 1]!.t_unix);
  const slots = Math.floor((end - first) / intervalS) + 1;
  return Math.max(0, slots - candles.length);
}

export function computeAssetStats(
  symbol: string,
  dailyChart: MarketChartResponse,
  hourlyChart: MarketChartResponse,
  updatedAt: string,
): AssetStats {
  const daily = regularize(dailyChart.prices, DAY_MS);
  const hourly = regularize(hourlyChart.prices, HOUR_MS);
  const dailyCloses = daily.map((p) => p[1]);
  const windows = {} as Record<WindowKey, WindowStats>;
  for (const w of STAT_WINDOWS) {
    const dailyWin = daily.slice(-(w.days + 1));
    const cutoff = (hourly[hourly.length - 1]?.[0] ?? 0) - w.days * DAY_MS;
    const hourlyWin: Point[] | null = w.days <= HOURLY_HISTORY_DAYS ? hourly.filter((p) => p[0] >= cutoff) : null;
    const dailyRet = pctReturns(dailyWin.map((p) => p[1]));
    const ddPoints = hourlyWin ?? dailyWin;
    windows[w.key] = {
      window: w.key,
      vol: realizedVolatility(dailyCloses, w.days),
      daily: moveDistribution(dailyRet, 'daily'),
      hourly: hourlyWin ? moveDistribution(pctReturns(hourlyWin.map((p) => p[1])), 'hourly') : null,
      drawdown: drawdowns(ddPoints, w.drawdownThresholdPct),
      dataFrom: isoOrNull(ddPoints[0]?.[0]),
      dataTo: isoOrNull(ddPoints[ddPoints.length - 1]?.[0]),
      dailyReturnsPct: w.key === '365d' ? dailyRet : undefined,
    };
  }
  return { asset: symbol, updatedAt, windows };
}

function summarize(d: MoveDistribution, windowDays: number): MoveSummary {
  const sizes = [...new Set(d.frequency.map((f) => f.move_pct))];
  return {
    period: d.period,
    window_days: windowDays,
    n: d.n,
    stdev_pct: d.stdev_pct,
    abs_percentiles: d.abs_percentiles,
    largest_up_pct: d.largest_up_pct,
    largest_down_pct: d.largest_down_pct,
    frequency: sizes.map((m) => ({
      move_pct: m,
      abs_once_every_days: d.frequency.find((f) => f.move_pct === m && f.direction === 'abs')?.once_every_days ?? null,
      down_once_every_days: d.frequency.find((f) => f.move_pct === m && f.direction === 'down')?.once_every_days ?? null,
      up_once_every_days: d.frequency.find((f) => f.move_pct === m && f.direction === 'up')?.once_every_days ?? null,
    })),
  };
}

export function volatilityContext(symbol: string, stats: AssetStats, change24hPct: number | null): VolatilityContext {
  const y = stats.windows['365d'];
  const q = stats.windows['90d'];
  const returns = y.dailyReturnsPct ?? [];
  const sd = y.daily.stdev_pct;
  let move24h: VolatilityContext['move_24h'] = {
    change_pct: change24hPct,
    once_every_days: null,
    not_seen_in_days: null,
    z_score: null,
    abnormal: false,
    sentence: null,
  };
  if (change24hPct !== null && returns.length > 0) {
    const dir = change24hPct < 0 ? 'down' : 'up';
    const f = moveFrequency(returns, change24hPct, 1, dir);
    const z = sd ? change24hPct / sd : null;
    move24h = {
      change_pct: change24hPct,
      once_every_days: f.once_every_days,
      not_seen_in_days: f.not_seen_in_days,
      z_score: z,
      abnormal: z !== null && Math.abs(z) >= 2,
      sentence: describeMoveFrequency(f, symbol, 'daily'),
    };
  }
  const dd = y.drawdown;
  return {
    realized: STAT_WINDOWS.map((w) => {
      const v = stats.windows[w.key].vol;
      return { window_days: w.days, n: v.n, daily_pct: pct(v.daily), annualized_pct: pct(v.annualized) };
    }),
    typical_daily_move_pct: y.daily.abs_percentiles?.p50 ?? null,
    move_24h: move24h,
    daily_moves: summarize(y.daily, 365),
    hourly_moves: summarize(q.hourly!, 90),
    drawdown: {
      window_days: 365,
      max_drawdown_pct: dd.max_drawdown_pct,
      peak_at: dd.max_drawdown?.peak_at ?? null,
      trough_at: dd.max_drawdown?.trough_at ?? null,
      recovered_at: dd.max_drawdown?.recovered_at ?? null,
      max_drawdown_recovery_days: dd.max_drawdown?.peak_to_recovery_days ?? null,
      current_drawdown_pct: dd.current_drawdown_pct,
      episode_threshold_pct: dd.episode_threshold_pct,
      recovered_episode_count: dd.recovered_episode_count,
      typical_recovery_days: dd.typical_recovery_days,
    },
    stats_updated_at: stats.updatedAt,
  };
}

function toVenueMarket(v: VenueMarketData): VenueMarket {
  return {
    venue: v.venue,
    source: 'phoenix:/v1/market/{symbol}/stats/latest',
    mark_price_usd: v.mark_price_usd,
    funding_rate_pct: v.funding_rate_pct,
    funding_interval_hours: v.funding_interval_hours,
    next_funding_at: v.next_funding_at,
    funding_rate_8h_pct: v.funding_rate_8h_pct,
    funding_rate_annualized_pct: v.funding_rate_annualized_pct,
    funding_percentile_30d: v.funding_percentile_30d,
    funding_history_samples: v.funding_history_samples,
    funding_history_days: v.funding_history_days,
    open_interest_usd: v.open_interest_usd,
    volume_24h_usd: v.volume_24h_usd,
    max_leverage: v.max_leverage,
    taker_fee_pct: v.taker_fee_pct,
    market_status: v.market_status,
    updated_at: v.updated_at,
  };
}

const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function toFacts(r: CoinMarket): MarketFacts {
  return {
    market_cap_usd: finite(r.market_cap),
    market_cap_rank: finite(r.market_cap_rank),
    volume_24h_usd: finite(r.total_volume),
    high_24h_usd: finite(r.high_24h),
    low_24h_usd: finite(r.low_24h),
    ath_usd: finite(r.ath),
    ath_change_pct: finite(r.ath_change_percentage),
    circulating_supply: finite(r.circulating_supply),
    fully_diluted_valuation_usd: finite(r.fully_diluted_valuation),
    image_url: typeof r.image === 'string' && r.image.startsWith('https://') ? r.image : null,
  };
}

function fromUnderlying(r: DerivativeUnderlying): PerpAggregate {
  return {
    fundingRatePct: r.funding_rate,
    openInterestUsd: r.open_interest,
    oiChange1hPct: r.open_interest_change_percentage_1h,
    oiChange24hPct: r.open_interest_change_percentage_24h,
    source: 'derivatives_underlyings',
  };
}

/** Fallback aggregate from per-venue tickers: OI-weighted funding and summed OI. No change data. */
export function aggregateTickers(tickers: DerivativeTicker[]): PerpAggregate {
  const valid = tickers.filter((t) => Number.isFinite(t.open_interest) && t.open_interest > 0 && Number.isFinite(t.funding_rate));
  const totalOi = valid.reduce((a, t) => a + t.open_interest, 0);
  return {
    fundingRatePct: totalOi ? valid.reduce((a, t) => a + t.funding_rate * t.open_interest, 0) / totalOi : null,
    openInterestUsd: totalOi || null,
    oiChange1hPct: null,
    oiChange24hPct: null,
    source: 'derivatives_tickers',
  };
}

function toVenue(t: DerivativeTicker): Venue {
  const price = Number(t.price);
  return {
    exchange_id: t.exchange_id,
    exchange: t.market,
    symbol: t.symbol,
    price_usd: Number.isFinite(price) ? price : null,
    funding_rate_pct: Number.isFinite(t.funding_rate) ? t.funding_rate : null,
    open_interest_usd: Number.isFinite(t.open_interest) ? t.open_interest : null,
    volume_24h_usd: Number.isFinite(t.volume_24h) ? t.volume_24h : null,
    basis: Number.isFinite(t.basis) ? t.basis : null,
    spread_pct: Number.isFinite(t.spread) ? t.spread : null,
    last_traded_at: isoOrNull(t.last_traded_at ? t.last_traded_at * 1000 : null),
  };
}
