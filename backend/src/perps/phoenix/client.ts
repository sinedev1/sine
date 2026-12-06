/**
 * Read-only client for the Phoenix public REST API (https://perp-api.phoenix.trade).
 * No auth is needed for these reads. Nothing here builds, signs or sends a transaction.
 *
 * In offline mode responses come from recorded fixtures in backend/fixtures/phoenix
 * (same file format as the CoinGecko fixtures). npm run fixtures:record:phoenix re-records them.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TtlCache } from '../../lib/ttlCache.js';
import { fixtureName, type FixtureFile } from '../../market/coingecko/transport.js';
import type {
  PhoenixExchangeStatus,
  PhoenixFundingRates,
  PhoenixMarket,
  PhoenixMarketStats,
  PhoenixPage,
  PhoenixPositionEvent,
  PhoenixPositionSummary,
  PhoenixTraderState,
} from './types.js';

export const PHOENIX_API_URL = 'https://perp-api.phoenix.trade';

/** Query params that change every call and are left out of fixture names. */
const VOLATILE_PARAMS = new Set(['startTime', 'endTime']);

export class PhoenixError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly endpoint: string,
  ) {
    super(message);
    this.name = 'PhoenixError';
  }
}

export interface PhoenixClientOptions {
  mode: 'live' | 'fixture';
  fixturesDir: string;
  baseUrl?: string;
  /** Write every successful live response to fixturesDir. */
  record?: boolean;
  timeoutMs?: number;
  logger?: (msg: string) => void;
}

const TTL = {
  status: 30_000,
  market: 5 * 60_000,
  stats: 15_000,
  funding: 10 * 60_000,
  trader: 5_000,
  history: 20_000,
} as const;

export class PhoenixClient {
  private readonly cache = new TtlCache();
  private readonly baseUrl: string;
  readonly mode: 'live' | 'fixture';
  private requests = { upstream: 0, errors: 0 };

  constructor(private readonly opts: PhoenixClientOptions) {
    this.baseUrl = opts.baseUrl ?? PHOENIX_API_URL;
    this.mode = opts.mode;
  }

  status() {
    return { mode: this.mode, base_url: this.baseUrl, requests: { ...this.requests } };
  }

  private async get<T>(p: string, params: Record<string, string | number> = {}, ttlMs: number): Promise<T> {
    const stable = Object.fromEntries(Object.entries(params).filter(([k]) => !VOLATILE_PARAMS.has(k)));
    const key = fixtureName({ path: p, params: stable });
    return this.cache.getOrLoad(key, ttlMs, async () => {
      if (this.mode === 'fixture') {
        const file = path.join(this.opts.fixturesDir, key);
        if (!existsSync(file)) {
          throw new PhoenixError(`No recorded Phoenix fixture for ${p} (${key})`, 404, p);
        }
        const f = JSON.parse(readFileSync(file, 'utf8')) as FixtureFile;
        return f.body as T;
      }
      const url = new URL(this.baseUrl + p);
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
      const send = async (): Promise<Response> => {
        this.requests.upstream++;
        try {
          return await fetch(url, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000),
          });
        } catch (err) {
          this.requests.errors++;
          throw new PhoenixError(`Phoenix API unreachable: ${(err as Error).message}`, 0, p);
        }
      };
      let res = await send();
      if (res.status === 429) {
        // Phoenix allows a short burst then about two requests a second; wait as told, once.
        const waitS = Math.min(5, Math.max(0.5, Number(res.headers.get('retry-after')) || 2));
        await new Promise((r) => setTimeout(r, waitS * 1000));
        res = await send();
      }
      const text = await res.text();
      if (!res.ok) {
        this.requests.errors++;
        throw new PhoenixError(`Phoenix API ${res.status} for ${p}: ${text.slice(0, 200)}`, res.status, p);
      }
      const body = JSON.parse(text) as T;
      if (this.opts.record) {
        mkdirSync(this.opts.fixturesDir, { recursive: true });
        const fixture: FixtureFile = {
          request: { path: p, params: Object.fromEntries(Object.entries(stable).map(([k, v]) => [k, String(v)])) },
          recorded_at: new Date().toISOString(),
          status: res.status,
          body,
        };
        writeFileSync(path.join(this.opts.fixturesDir, key), JSON.stringify(fixture) + '\n');
      }
      return body;
    });
  }

  exchangeStatus() {
    return this.get<PhoenixExchangeStatus>('/v1/view/exchange/status', {}, TTL.status);
  }

  /** Every market's config: fees, leverage tiers, funding interval, lot sizes. One call, cached. */
  markets() {
    return this.get<PhoenixMarket[]>('/v1/view/exchange/markets', {}, TTL.market);
  }

  async market(symbol: string): Promise<PhoenixMarket> {
    const m = (await this.markets()).find((x) => x.symbol === symbol);
    if (!m) throw new PhoenixError(`Phoenix has no market ${symbol}`, 404, '/v1/view/exchange/markets');
    return m;
  }

  /** Mark and oracle price, open interest, current funding. */
  marketStats(symbol: string) {
    return this.get<PhoenixMarketStats>(`/v1/market/${symbol}/stats/latest`, {}, TTL.stats);
  }

  /** Stats for every Phoenix market in one call (same shape as marketStats). */
  async allMarketStats(): Promise<PhoenixMarketStats[]> {
    return (await this.get<{ markets: PhoenixMarketStats[] }>('/v1/markets/stats/latest', {}, TTL.stats)).markets;
  }

  /** Hourly funding rate history (percent per interval). */
  fundingRates(symbol: string, sinceMs: number) {
    return this.get<PhoenixFundingRates>(
      `/v1/funding/${symbol}/rates`,
      { startTime: Math.floor(sinceMs), limit: 1000 },
      TTL.funding,
    );
  }

  /**
   * The wallet's position history (trader PDA index 0, every subaccount): open ones first, newest
   * opened first, then closed ones, newest closed first. Pages of at most 50; pass nextCursor back.
   * Public read: no auth, nothing signed.
   */
  positionHistory(authority: string, opts: { status?: 'open' | 'closed'; cursor?: string; limit?: number } = {}) {
    const params: Record<string, string | number> = { traderPdaIndex: 0, limit: opts.limit ?? 50 };
    if (opts.status) params.status = opts.status;
    if (opts.cursor) params.cursor = opts.cursor;
    return this.get<PhoenixPage<PhoenixPositionSummary>>(`/v1/users/${authority}/positions`, params, TTL.history);
  }

  /** Every change to one venue position (opens, adds, reductions, closes, funding), oldest first. */
  async positionEvents(authority: string, positionId: string): Promise<PhoenixPositionEvent[]> {
    const out: PhoenixPositionEvent[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const params: Record<string, string | number> = { traderPdaIndex: 0 };
      if (cursor) params.cursor = cursor;
      const r = await this.get<PhoenixPage<PhoenixPositionEvent>>(`/v1/users/${authority}/positions/${encodeURIComponent(positionId)}/events`, params, TTL.history);
      out.push(...r.data);
      if (!r.hasMore || !r.nextCursor) break;
      cursor = r.nextCursor;
    }
    return out;
  }

  /** Positions, collateral and margin for a wallet (trader PDA index 0, every subaccount). */
  traderState(authority: string) {
    return this.get<PhoenixTraderState>(`/v1/trader/state/${authority}`, { traderPdaIndex: 0 }, TTL.trader);
  }
}
