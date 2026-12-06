/**
 * The only module in sine that talks to CoinGecko.
 *
 * - Pro vs Demo is detected from the key (or forced with COINGECKO_TIER).
 * - Every endpoint has a TTL matching CoinGecko's documented cache/update frequency.
 * - Requests go through a rate-limit queue with exponential backoff on 429 and 5xx.
 * - Paid-only endpoints sit behind capability flags; callers check them and fall back.
 * - In offline mode responses come from recorded fixtures in backend/fixtures/coingecko.
 */
import { RateLimiter, withRetry } from '../../lib/rateLimiter.js';
import { TtlCache } from '../../lib/ttlCache.js';
import {
  FixtureMissingError,
  FixtureTransport,
  LiveTransport,
  type CgRequest,
  type QueryParams,
  type Transport,
} from './transport.js';
import type {
  CoinMarket,
  DerivativeTicker,
  DerivativeUnderlying,
  KeyInfoResponse,
  MarketChartResponse,
  OhlcResponse,
  OnchainOhlcvResponse,
  OnchainTradesResponse,
  PingResponse,
  SimplePriceResponse,
} from './types.js';

export const PRO_BASE_URL = 'https://pro-api.coingecko.com/api/v3';
export const DEMO_BASE_URL = 'https://api.coingecko.com/api/v3';

export type CoinGeckoTier = 'pro' | 'demo' | 'fixture';

/** Endpoints that need a paid plan (per the CoinGecko docs). */
export type Capability =
  | 'derivativesUnderlyings' // /derivatives/underlyings: Analyst plan and above
  | 'ohlcInterval' // /coins/{id}/ohlc?interval=daily|hourly: paid plans
  | 'news' // /news: paid
  | 'insights' // /insights: paid
  | 'topGainersLosers' // /coins/top_gainers_losers: paid
  | 'walletData' // onchain wallet balances/transfers: paid
  | 'websocket'; // WebSocket streams: Analyst plan and above

const PAID_CAPABILITIES: Capability[] = [
  'derivativesUnderlyings',
  'ohlcInterval',
  'news',
  'insights',
  'topGainersLosers',
  'walletData',
  'websocket',
];

/** Cache TTLs from each endpoint's documented "Cache / Update Frequency" (docs.coingecko.com, Dec 2026). */
export const ENDPOINT_TTL_MS = {
  simplePrice: { pro: 20_000, demo: 60_000 },
  coinsMarkets: { pro: 45_000, demo: 60_000 },
  derivatives: 30_000,
  derivativesUnderlyings: 30_000,
  marketChart: 30_000,
  ohlc: 15 * 60_000,
  // Onchain pool OHLCV, per candle interval. The responses carry cache-control s-maxage=10; the
  // TTLs below keep the forming candle fresh while capping use at about 8 requests per minute per
  // pool even if every interval is polled continuously (requests are made only when asked for).
  // Onchain pool trades (Pulse spot flow): asked for only when a pulse is read, at most once a
  // minute per pool.
  onchainTrades: 60_000,
  onchainOhlcv: { '1m': 15_000, '5m': 30_000, '15m': 60_000, '1h': 120_000, '4h': 300_000, '1d': 600_000 },
  ping: 60_000,
} as const;

export class CoinGeckoError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly endpoint: string,
    public readonly errorCode?: number,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'CoinGeckoError';
  }
  get isPlanRestricted(): boolean {
    return this.status === 401 || this.status === 403 || this.errorCode === 10005;
  }
}

export class CapabilityUnavailableError extends Error {
  constructor(public readonly capability: Capability) {
    super(`CoinGecko capability "${capability}" is not available on this plan`);
    this.name = 'CapabilityUnavailableError';
  }
}

export interface CoinGeckoClientOptions {
  apiKey?: string;
  /** auto detects Pro vs Demo from the key. */
  tier?: 'auto' | 'pro' | 'demo';
  offline?: boolean;
  fixturesDir: string;
  /** Inject a transport (tests, recording). Overrides apiKey/offline. */
  transport?: Transport;
  /** Tier to assume when a transport is injected. */
  transportTier?: CoinGeckoTier;
  logger?: (msg: string) => void;
  retries?: number;
  baseDelayMs?: number;
}

export interface ClientStatus {
  mode: 'live' | 'fixture';
  tier: CoinGeckoTier | 'unknown';
  plan: string | null;
  rateLimitPerMinute: number | null;
  capabilities: Record<Capability, boolean>;
  requests: { upstream: number; cacheHits: number; errors: number };
}

export class CoinGeckoClient {
  private transport: Transport | null = null;
  private tier: CoinGeckoTier | 'unknown' = 'unknown';
  private plan: string | null = null;
  private rpm: number | null = null;
  private readonly capabilities = new Map<Capability, boolean>();
  private readonly cache = new TtlCache();
  private readonly limiter = new RateLimiter({ requestsPerMinute: 25, maxConcurrent: 4 });
  private initPromise: Promise<void> | null = null;
  private readonly stats = { upstream: 0, cacheHits: 0, errors: 0 };
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: CoinGeckoClientOptions) {
    this.log = opts.logger ?? (() => {});
  }

  /** Resolve transport and tier. Safe to call many times. */
  init(): Promise<void> {
    this.initPromise ??= this.doInit();
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    const o = this.opts;
    if (o.transport) {
      this.transport = o.transport;
      this.setTier(o.transportTier ?? (o.transport.mode === 'fixture' ? 'fixture' : 'pro'));
      return;
    }
    if (o.offline || !o.apiKey) {
      this.transport = new FixtureTransport(o.fixturesDir);
      this.setTier('fixture');
      return;
    }
    const pro = new LiveTransport({ baseUrl: PRO_BASE_URL, keyHeader: 'x-cg-pro-api-key', apiKey: o.apiKey });
    const demo = new LiveTransport({ baseUrl: DEMO_BASE_URL, keyHeader: 'x-cg-demo-api-key', apiKey: o.apiKey });
    const forced = o.tier && o.tier !== 'auto' ? o.tier : null;

    if (forced !== 'demo') {
      const res = await pro.send({ path: '/key' }).catch(() => null);
      if (res?.status === 200) {
        const info = res.body as KeyInfoResponse;
        this.transport = pro;
        this.plan = info.plan ?? null;
        this.rpm = info.rate_limit_request_per_minute ?? null;
        this.setTier('pro');
        this.log(`coingecko: pro key detected (plan "${this.plan}", ${this.rpm} req/min)`);
        return;
      }
      if (forced === 'pro') throw new Error('COINGECKO_TIER=pro but the key was rejected by pro-api.coingecko.com');
    }
    const res = await demo.send({ path: '/ping' }).catch(() => null);
    if (res?.status === 200) {
      this.transport = demo;
      this.rpm = 30;
      this.setTier('demo');
      this.log('coingecko: demo key detected (30 req/min, paid endpoints disabled)');
      return;
    }
    throw new Error('CoinGecko key was rejected by both the Pro and Demo APIs');
  }

  private setTier(tier: CoinGeckoTier): void {
    this.tier = tier;
    const paid = tier === 'pro' || tier === 'fixture';
    for (const cap of PAID_CAPABILITIES) this.capabilities.set(cap, paid);
    // WebSocket is not implemented or probed until milestone 5, so it stays off for now.
    this.capabilities.set('websocket', false);
    // Stay under the plan limit with a 10% margin. Fixtures are local files: no limit.
    if (tier === 'fixture') {
      this.limiter.setRequestsPerMinute(1_000_000);
      return;
    }
    const rpm = this.rpm ?? (tier === 'pro' ? 500 : 30);
    this.limiter.setRequestsPerMinute(Math.max(1, Math.floor(rpm * 0.9)));
  }

  has(cap: Capability): boolean {
    return this.capabilities.get(cap) ?? false;
  }

  status(): ClientStatus {
    const capabilities = Object.fromEntries(PAID_CAPABILITIES.map((c) => [c, this.has(c)])) as Record<
      Capability,
      boolean
    >;
    return {
      mode: this.transport?.mode ?? (this.opts.offline || !this.opts.apiKey ? 'fixture' : 'live'),
      tier: this.tier,
      plan: this.plan,
      rateLimitPerMinute: this.rpm,
      capabilities,
      requests: { ...this.stats },
    };
  }

  // ---------------------------------------------------------------- core request path

  private async request<T>(req: CgRequest, ttlMs: number, capability?: Capability): Promise<T> {
    await this.init();
    if (capability && !this.has(capability)) throw new CapabilityUnavailableError(capability);
    const key = cacheKey(req);
    const cached = this.cache.get<T>(key);
    if (cached !== undefined) {
      this.stats.cacheHits++;
      return cached;
    }
    try {
      return await this.cache.getOrLoad<T>(key, ttlMs, () => this.fetchWithRetry<T>(req));
    } catch (err) {
      this.stats.errors++;
      if (capability && err instanceof CoinGeckoError && err.isPlanRestricted) {
        this.capabilities.set(capability, false);
        this.log(`coingecko: ${req.path} refused by plan; capability ${capability} turned off`);
        throw new CapabilityUnavailableError(capability);
      }
      throw err;
    }
  }

  private fetchWithRetry<T>(req: CgRequest): Promise<T> {
    const transport = this.transport!;
    return withRetry(
      () =>
        this.limiter.schedule(async () => {
          this.stats.upstream++;
          const res = await transport.send(req);
          if (res.status === 200) return res.body as T;
          const body = res.body as { error_code?: number; status?: { error_code?: number; error_message?: string } };
          const code = body?.error_code ?? body?.status?.error_code;
          const msg = body?.status?.error_message ?? `HTTP ${res.status}`;
          const retryAfterS = Number(res.headers?.['retry-after']);
          throw new CoinGeckoError(
            `CoinGecko ${req.path} failed: ${msg}`,
            res.status,
            req.path,
            code,
            Number.isFinite(retryAfterS) ? retryAfterS * 1000 : undefined,
          );
        }),
      {
        retries: this.opts.retries ?? 4,
        baseDelayMs: this.opts.baseDelayMs ?? 1000,
        shouldRetry: (err) => {
          if (err instanceof FixtureMissingError) return null;
          if (err instanceof CoinGeckoError) {
            if (err.status === 429) {
              const wait = err.retryAfterMs ?? 2000;
              this.limiter.pause(wait);
              this.log(`coingecko: 429 on ${err.endpoint}, backing off ${wait}ms`);
              return wait;
            }
            if (err.status >= 500) return undefined;
            return null; // 4xx other than 429: do not retry
          }
          return undefined; // network error or timeout
        },
      },
    );
  }

  // ---------------------------------------------------------------- endpoints

  /** GET /ping: server status. */
  ping(): Promise<PingResponse> {
    return this.request({ path: '/ping' }, ENDPOINT_TTL_MS.ping);
  }

  /** GET /simple/price: spot USD price, 24h change and last update for coin IDs. */
  simplePrice(ids: string[]): Promise<SimplePriceResponse> {
    const ttl = this.tier === 'demo' ? ENDPOINT_TTL_MS.simplePrice.demo : ENDPOINT_TTL_MS.simplePrice.pro;
    return this.request(
      {
        path: '/simple/price',
        params: {
          ids: [...ids].sort().join(','),
          vs_currencies: 'usd',
          include_24hr_change: true,
          include_24hr_vol: true,
          include_last_updated_at: true,
        },
      },
      ttl,
    );
  }

  /**
   * GET /coins/markets: market cap, rank, spot volume, 24h high/low, ATH and supply for many coin
   * IDs in one call (up to 250 per page).
   */
  coinsMarkets(ids: string[]): Promise<CoinMarket[]> {
    const ttl = this.tier === 'demo' ? ENDPOINT_TTL_MS.coinsMarkets.demo : ENDPOINT_TTL_MS.coinsMarkets.pro;
    return this.request(
      { path: '/coins/markets', params: { vs_currency: 'usd', ids: [...ids].sort().join(','), per_page: 250 } },
      ttl,
    );
  }

  /**
   * GET /derivatives: perpetual tickers for one coin across venues, largest open interest first.
   * Funding rate, open interest, basis and spread per contract.
   */
  derivativesTickers(coinId: string, perPage = 50): Promise<DerivativeTicker[]> {
    return this.request(
      {
        path: '/derivatives',
        params: { coin_ids: coinId, contract_type: 'perpetual', order: 'open_interest_desc', per_page: perPage },
      },
      ENDPOINT_TTL_MS.derivatives,
    );
  }

  /**
   * GET /derivatives/underlyings (paid): per-asset aggregate open interest, 1h/24h OI change
   * and funding rate across venues.
   */
  derivativesUnderlyings(coinIds: string[]): Promise<DerivativeUnderlying[]> {
    return this.request(
      { path: '/derivatives/underlyings', params: { coin_ids: [...coinIds].sort().join(','), underlying_type: 'coin' } },
      ENDPOINT_TTL_MS.derivativesUnderlyings,
      'derivativesUnderlyings',
    );
  }

  /**
   * GET /coins/{id}/market_chart with auto granularity: days 2-90 gives hourly points,
   * days above 90 gives daily points at 00:00 UTC. Works on every plan.
   */
  marketChart(coinId: string, days: number): Promise<MarketChartResponse> {
    return this.request(
      { path: `/coins/${encodeURIComponent(coinId)}/market_chart`, params: { vs_currency: 'usd', days } },
      ENDPOINT_TTL_MS.marketChart,
    );
  }

  /**
   * GET /onchain/networks/{network}/pools/{pool}/ohlcv/{timeframe}: DEX pool candles built from
   * trades (GeckoTerminal data, on every plan). minute takes aggregate 1, 5 or 15; hour 1, 4 or 12;
   * day 1. Empty intervals are never filled (include_empty_intervals stays off), so every candle
   * holds real trades. Newest first; the newest may still be forming. token 'quote' asks for the
   * pool's quote token instead of its base token.
   */
  poolOhlcv(
    network: string,
    poolAddress: string,
    timeframe: 'minute' | 'hour' | 'day',
    aggregate: number,
    limit: number,
    ttlMs: number,
    token?: 'quote',
  ): Promise<OnchainOhlcvResponse> {
    return this.request(
      {
        path: `/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(poolAddress)}/ohlcv/${timeframe}`,
        params: { aggregate, limit, currency: 'usd', token },
      },
      ttlMs,
    );
  }

  /**
   * GET /onchain/networks/{network}/pools/{pool}/trades: the pool's last 300 trades in the past
   * 24 hours, newest first (GeckoTerminal data). kind is buy or sell of the pool's base token.
   */
  poolTrades(network: string, poolAddress: string): Promise<OnchainTradesResponse> {
    return this.request(
      { path: `/onchain/networks/${encodeURIComponent(network)}/pools/${encodeURIComponent(poolAddress)}/trades` },
      ENDPOINT_TTL_MS.onchainTrades,
    );
  }

  /** GET /coins/{id}/ohlc. interval=daily|hourly needs a paid plan; falls back to auto granularity. */
  async ohlc(coinId: string, days: 1 | 7 | 14 | 30 | 90 | 180 | 365, interval?: 'daily' | 'hourly'): Promise<OhlcResponse> {
    const params: QueryParams = { vs_currency: 'usd', days };
    if (interval && this.has('ohlcInterval')) params.interval = interval;
    return this.request({ path: `/coins/${encodeURIComponent(coinId)}/ohlc`, params }, ENDPOINT_TTL_MS.ohlc);
  }
}

function cacheKey(req: CgRequest): string {
  const q = Object.entries(req.params ?? {})
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  return `${req.path}?${q}`;
}
