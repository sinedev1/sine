import { timingSafeEqual } from 'node:crypto';
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { KeyedLimit } from '../lib/rateLimiter.js';
import { swaggerUI } from '@hono/swagger-ui';
import { HTTPException } from 'hono/http-exception';
import { cors } from 'hono/cors';
import { AuthError } from '../auth/service.js';
import { InvalidSettingsError } from '../agent/settings.js';
import { ChatLimitError } from '../agent/chat.js';
import type { Db } from '../db/index.js';
import { PhoenixError } from '../perps/phoenix/client.js';
import { AdapterNotEnabledError, OrderRejectedError } from '../perps/types.js';
import { registerUserRoutes } from './user-routes.js';
import { registerAgentRoutes, type AgentRouteDeps } from './agent-routes.js';
import { registerInsightRoutes } from './insight-routes.js';
import { registerRecordRoutes } from './record-routes.js';
import { registerHistoryRoutes } from './history-routes.js';
import type { HistoryService } from '../agent/history-service.js';
import type { WatchService } from '../agent/watch-service.js';
import type { InsightService } from '../agent/insight-service.js';
import { ASSETS } from '../market/assets.js';
import { CoinGeckoError, CapabilityUnavailableError, type CoinGeckoClient } from '../market/coingecko/client.js';
import { FixtureMissingError } from '../market/coingecko/transport.js';
import { CANDLE_INTERVALS, CANDLE_LIMIT_DEFAULT, CANDLE_LIMIT_MAX, CandlesSchema, HISTORY_WINDOWS, MarketDetailSchema, MarketListSchema, MarketStatsRowSchema, PriceHistorySchema } from '../market/dto.js';
import { ATTRIBUTION, ATTRIBUTION_URL, UnknownMarketError, type MarketService } from '../market/service.js';
import type { PulseService } from '../market/pulse-service.js';
import { MarketPulseSchema } from './schemas.js';

export const API_VERSION = '0.1.0';

export interface AppDeps extends AgentRouteDeps {
  db: Db;
  coingecko: CoinGeckoClient;
  market: MarketService;
  pulse: PulseService;
  insights: InsightService;
  history: HistoryService;
  watches: WatchService;
  startedAt?: number;
}

const ErrorSchema = z
  .object({ error: z.object({ code: z.string(), message: z.string() }) })
  .openapi('Error');

const SymbolParam = z.object({
  symbol: z
    .string()
    .min(1)
    .openapi({ param: { name: 'symbol', in: 'path' }, example: 'SOL', description: `One of ${ASSETS.map((a) => a.symbol).join(', ')}` }),
});

const HealthDetailsSchema = z
  .object({
    uptime_s: z.number(),
    database: z.object({ kind: z.enum(['pglite', 'postgres']), ok: z.boolean() }),
    coingecko: z.object({
      tier: z.string(),
      plan: z.string().nullable(),
      rate_limit_per_minute: z.number().nullable(),
      capabilities: z.record(z.string(), z.boolean()),
      requests: z.object({ upstream: z.number(), cache_hits: z.number(), errors: z.number() }),
    }),
    llm: z
      .object({
        mode: z.enum(['off', 'live', 'fixture']),
        models: z.object({ fast: z.string(), strong: z.string() }),
        requests: z.number(),
        input_tokens: z.number(),
        output_tokens: z.number(),
        cost_usd: z.number(),
      })
      .openapi({ description: 'Claude API use by this process. off: every agent message comes from templates.' }),
  })
  .openapi('HealthDetails');

const HealthSchema = z
  .object({
    status: z.enum(['ok', 'degraded']),
    version: z.string(),
    mode: z.enum(['live', 'offline']).openapi({ description: 'Market data: live from CoinGecko, or offline from recorded responses' }),
    adapter: z.enum(['paper', 'phoenix']).openapi({ description: 'Where trades run: paper (practice, play money) or phoenix (real funds on Solana mainnet)' }),
    agent_model: z.boolean().openapi({ description: 'Whether the agent writes with the model (false: templates only)' }),
    attribution: z.object({ text: z.string(), url: z.string() }),
    details: HealthDetailsSchema.optional().openapi({ description: 'Only with header x-admin-token matching ADMIN_TOKEN on the server' }),
  })
  .openapi('Health');

const errorResponses = {
  404: { description: 'Unknown market', content: { 'application/json': { schema: ErrorSchema } } },
  502: { description: 'Market data provider unavailable', content: { 'application/json': { schema: ErrorSchema } } },
} as const;

const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['System'],
  summary: 'Service health, data mode, trading adapter and whether the agent model is on',
  description: 'Public. Running figures (uptime, database, CoinGecko plan and usage, model usage and cost) come back in details only with header x-admin-token matching the server\'s ADMIN_TOKEN.',
  request: { headers: z.object({ 'x-admin-token': z.string().optional() }) },
  responses: { 200: { description: 'Health', content: { 'application/json': { schema: HealthSchema } } } },
});

const listMarketsRoute = createRoute({
  method: 'get',
  path: '/markets',
  tags: ['Markets'],
  summary: 'Supported perp markets with price, funding, open interest and volatility summary',
  responses: {
    200: { description: 'Markets', content: { 'application/json': { schema: MarketListSchema } } },
    502: errorResponses[502],
  },
});

const getMarketRoute = createRoute({
  method: 'get',
  path: '/markets/{symbol}',
  tags: ['Markets'],
  summary: 'One perp market: price, funding, open interest, venues and volatility context',
  request: { params: SymbolParam },
  responses: {
    200: { description: 'Market detail', content: { 'application/json': { schema: MarketDetailSchema } } },
    ...errorResponses,
  },
});

const getMarketStatsRoute = createRoute({
  method: 'get',
  path: '/markets/{symbol}/stats',
  tags: ['Markets'],
  summary: 'Raw derived stats rows (market_stats) for every lookback window',
  request: { params: SymbolParam },
  responses: {
    200: {
      description: 'Stats rows',
      content: { 'application/json': { schema: z.object({ stats: z.array(MarketStatsRowSchema) }) } },
    },
    ...errorResponses,
  },
});

const getMarketHistoryRoute = createRoute({
  method: 'get',
  path: '/markets/{symbol}/history',
  tags: ['Markets'],
  summary: 'Price line for the chart, oldest first, ending now (CoinGecko)',
  description:
    'About 180 points for 15m, 240 for 1h and 288 for 1d were asked for. CoinGecko\'s finest history is 5-minute points, so 1d is full but 15m and 1h come back coarser; coarser_than_requested and note say so. index is null (no historical oracle series): draw the centre flat at the spot price.',
  request: {
    params: SymbolParam,
    query: z.object({ window: z.enum(HISTORY_WINDOWS).default('1d').openapi({ param: { name: 'window', in: 'query' }, example: '1h' }) }),
  },
  responses: {
    200: { description: 'Price history', content: { 'application/json': { schema: PriceHistorySchema } } },
    ...errorResponses,
  },
});

const getMarketCandlesRoute = createRoute({
  method: 'get',
  path: '/markets/{symbol}/candles',
  tags: ['Markets'],
  summary: 'OHLC candles for the chart, oldest first (CoinGecko onchain pool OHLCV)',
  description:
    "Real candles from trades in one deep DEX pool per market (pool.pair names it: mostly against USDC or USDT, for example SOL/USDC on Orca; a few long-tail tokens against SOL), served by CoinGecko's onchain OHLCV endpoint. Every interval is an upstream timeframe; nothing is interpolated or filled. Intervals with no trade have no candle (missing_intervals, note). The newest candle may still be forming (last_candle_forming). The pool index usually trails trades by 10-30 s on Solana and up to a few minutes on other chains.",
  request: {
    params: SymbolParam,
    query: z.object({
      interval: z.enum(CANDLE_INTERVALS).default('15m').openapi({ param: { name: 'interval', in: 'query' }, example: '5m' }),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(CANDLE_LIMIT_MAX)
        .default(CANDLE_LIMIT_DEFAULT)
        .openapi({ param: { name: 'limit', in: 'query' }, example: 60, description: `Candles to return (default ${CANDLE_LIMIT_DEFAULT}, max ${CANDLE_LIMIT_MAX})` }),
    }),
  },
  responses: {
    200: { description: 'Candles', content: { 'application/json': { schema: CandlesSchema } } },
    ...errorResponses,
  },
});

const getMarketPulseRoute = createRoute({
  method: 'get',
  path: '/markets/{symbol}/pulse',
  tags: ['Markets'],
  summary: 'Market read: what top Hyperliquid traders hold, trade flow, order book lean, funding (facts, not advice)',
  description:
    "Facts with sources. top_traders: where the 50 most profitable Hyperliquid accounts of the last 30 days stand in this market (cohort_rule says who; positions cached 5 minutes; null with a note while warming up). flow and book: recent Hyperliquid perp trades and the order book (cached about 20 s). spot_flow: recent DEX trades in the market's chart pool (CoinGecko, cached 60 s). crowd: Hyperliquid funding and open interest. A block that cannot be read is null and notes says why; the response is still 200. Markets with no Hyperliquid perp have null Hyperliquid blocks and a note.",
  request: { params: SymbolParam },
  responses: {
    200: { description: 'Market pulse', content: { 'application/json': { schema: MarketPulseSchema } } },
    404: errorResponses[404],
  },
});

/**
 * Client IP behind Railway's proxy: x-real-ip, else the last x-forwarded-for entry (the one the
 * proxy added; earlier entries come from the client and can be made up).
 */
export function clientIp(realIp: string | undefined, forwardedFor: string | undefined): string {
  if (realIp?.trim()) return realIp.trim();
  const last = forwardedFor?.split(',').map((s) => s.trim()).filter(Boolean).pop();
  return last ?? 'unknown';
}

/** Constant-time check of the admin header. No token configured: never admin. */
export function isAdmin(expected: string | undefined, given: string | undefined): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp(deps: AppDeps) {
  const startedAt = deps.startedAt ?? Date.now();
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) {
        const message = result.error.issues.map((i) => (i.path.length ? i.path.join('.') + ': ' : '') + i.message).join('; ');
        return c.json({ error: { code: 'invalid_request', message } }, 400);
      }
    },
  });

  // CORS for the app's web build. Bearer tokens, no cookies, so any origin is safe by default;
  // CORS_ORIGINS (comma-separated) narrows it.
  const origins = (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  app.use(
    '*',
    cors({
      origin: origins.length ? origins : '*',
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Authorization', 'Content-Type', 'X-Admin-Token'],
      maxAge: 600,
    }),
  );

  // Sign-in calls write rows before anyone is known, so they are limited per client IP.
  const authLimit = new KeyedLimit(deps.config.authRatePerMinute ?? 60, 60_000);
  app.use('/auth/*', async (c, next) => {
    if (c.req.method === 'POST' && !authLimit.allow(clientIp(c.req.header('x-real-ip'), c.req.header('x-forwarded-for')))) {
      return c.json({ error: { code: 'rate_limited', message: 'Too many sign-in requests. Try again in a minute.' } }, 429);
    }
    await next();
  });

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    description: 'Session token from POST /auth/verify',
  });

  app.onError((err, c) => {
    if (err instanceof AuthError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.code === 'invalid_wallet' ? 400 : 401);
    }
    if (err instanceof AdapterNotEnabledError) {
      return c.json({ error: { code: 'not_enabled', message: err.message } }, 501);
    }
    if (err instanceof OrderRejectedError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.code === 'not_found' ? 404 : 400);
    }
    if (err instanceof ChatLimitError) {
      return c.json({ error: { code: err.code, message: err.message } }, 429);
    }
    if (err instanceof InvalidSettingsError) {
      return c.json({ error: { code: 'invalid_settings', message: err.message } }, 400);
    }
    if (err instanceof PhoenixError) {
      return c.json({ error: { code: 'venue_unavailable', message: err.message } }, 502);
    }
    if (err instanceof UnknownMarketError) {
      return c.json({ error: { code: 'unknown_market', message: err.message } }, 404);
    }
    if (err instanceof CoinGeckoError || err instanceof FixtureMissingError || err instanceof CapabilityUnavailableError) {
      return c.json({ error: { code: 'upstream_unavailable', message: err.message } }, 502);
    }
    if (err instanceof HTTPException) return err.getResponse();
    console.error(err);
    return c.json({ error: { code: 'internal_error', message: 'Internal error' } }, 500);
  });

  app.openapi(healthRoute, async (c) => {
    const dbOk = await deps.db
      .query('select 1')
      .then(() => true)
      .catch(() => false);
    const s = deps.coingecko.status();
    const l = deps.llm.stats();
    const admin = isAdmin(deps.config.adminToken, c.req.header('x-admin-token'));
    return c.json(
      {
        status: dbOk ? ('ok' as const) : ('degraded' as const),
        version: API_VERSION,
        mode: s.mode === 'live' ? ('live' as const) : ('offline' as const),
        adapter: deps.execution.id === 'phoenix' ? ('phoenix' as const) : ('paper' as const),
        agent_model: l.mode !== 'off',
        attribution: { text: ATTRIBUTION, url: ATTRIBUTION_URL },
        ...(admin
          ? {
              details: {
                uptime_s: Math.round((Date.now() - startedAt) / 1000),
                database: { kind: deps.db.kind, ok: dbOk },
                coingecko: {
                  tier: s.tier,
                  plan: s.plan,
                  rate_limit_per_minute: s.rateLimitPerMinute,
                  capabilities: s.capabilities,
                  requests: { upstream: s.requests.upstream, cache_hits: s.requests.cacheHits, errors: s.requests.errors },
                },
                llm: { mode: l.mode, models: l.models, requests: l.requests, input_tokens: l.input_tokens, output_tokens: l.output_tokens, cost_usd: Number(l.cost_usd.toFixed(5)) },
              },
            }
          : {}),
      },
      200,
    );
  });

  // While a demo overlay is live for a market, market endpoints show the overlaid price so price
  // and paper P&L agree on screen. Only the response changes; stored snapshots and stats never see it.
  const overlay = (symbol: string) => deps.demoFeed.overlayFor(symbol);
  const scaled = (x: number | null, m: number) => (x === null ? null : x * m);

  // Before /markets/{symbol}: /markets/notable is its own route, not a symbol.
  registerHistoryRoutes(app, deps);

  app.openapi(listMarketsRoute, async (c) => {
    const list = await deps.market.listMarkets();
    const markets = list.markets.map((m) => {
      const o = overlay(m.symbol);
      return o ? { ...m, price_usd: scaled(m.price_usd, o.multiplier), change_24h_pct: o.change24hPct } : m;
    });
    return c.json({ ...list, markets }, 200);
  });

  app.openapi(getMarketRoute, async (c) => {
    const { symbol } = c.req.valid('param');
    const d = await deps.market.getMarket(symbol);
    const o = overlay(d.symbol);
    return c.json(o ? { ...d, price: { ...d.price, usd: scaled(d.price.usd, o.multiplier), change_24h_pct: o.change24hPct } } : d, 200);
  });

  app.openapi(getMarketStatsRoute, async (c) => {
    const { symbol } = c.req.valid('param');
    return c.json({ stats: await deps.market.getStatsRows(symbol) }, 200);
  });

  app.openapi(getMarketHistoryRoute, async (c) => {
    const { symbol } = c.req.valid('param');
    const h = await deps.market.history(symbol, c.req.valid('query').window);
    const o = overlay(h.symbol);
    const last = h.points[h.points.length - 1];
    if (!o || !last) return c.json(h, 200);
    return c.json({ ...h, points: [...h.points.slice(0, -1), { ...last, price: last.price * o.multiplier }] }, 200);
  });

  app.openapi(getMarketCandlesRoute, async (c) => {
    const { symbol } = c.req.valid('param');
    const { interval, limit } = c.req.valid('query');
    const k = await deps.market.candles(symbol, interval, limit);
    const o = overlay(k.symbol);
    const last = k.candles[k.candles.length - 1];
    if (!o || !last) return c.json(k, 200);
    // The newest candle closes at the overlaid price; high and low stretch to keep it a valid candle.
    const close = last.c * o.multiplier;
    const candle = { ...last, c: close, h: Math.max(last.h, close), l: Math.min(last.l, close) };
    return c.json({ ...k, candles: [...k.candles.slice(0, -1), candle] }, 200);
  });

  app.openapi(getMarketPulseRoute, async (c) => {
    const { symbol } = c.req.valid('param');
    return c.json(await deps.pulse.pulse(symbol), 200);
  });

  registerUserRoutes(app, deps);
  registerAgentRoutes(app, deps);
  registerInsightRoutes(app, deps);
  registerRecordRoutes(app, deps);

  const openApiConfig = {
    openapi: '3.0.0',
    info: {
      title: 'sine API',
      version: API_VERSION,
      description:
        'Backend for sine, a Solana perp trading app built on trading psychology. The user makes every trade; the agent only informs. Market data provided by CoinGecko.',
    },
  };
  app.doc('/openapi.json', openApiConfig);
  app.doc('/docs/openapi.json', openApiConfig);
  app.get('/docs', swaggerUI({ url: '/openapi.json' }));
  app.get('/', (c) => c.redirect('/docs'));

  return app;
}

export type App = ReturnType<typeof createApp>;
