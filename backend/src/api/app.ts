import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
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
import { ASSETS } from '../market/assets.js';
import { CoinGeckoError, CapabilityUnavailableError, type CoinGeckoClient } from '../market/coingecko/client.js';
import { FixtureMissingError } from '../market/coingecko/transport.js';
import { CANDLE_INTERVALS, CANDLE_LIMIT_DEFAULT, CANDLE_LIMIT_MAX, CandlesSchema, HISTORY_WINDOWS, MarketDetailSchema, MarketListSchema, MarketStatsRowSchema, PriceHistorySchema } from '../market/dto.js';
import { ATTRIBUTION, ATTRIBUTION_URL, UnknownMarketError, type MarketService } from '../market/service.js';

export const API_VERSION = '0.1.0';

export interface AppDeps extends AgentRouteDeps {
  db: Db;
  coingecko: CoinGeckoClient;
  market: MarketService;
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

const HealthSchema = z
  .object({
    status: z.enum(['ok', 'degraded']),
    version: z.string(),
    uptime_s: z.number(),
    mode: z.enum(['live', 'offline']),
    database: z.object({ kind: z.enum(['pglite', 'postgres']), ok: z.boolean() }),
    coingecko: z.object({
      tier: z.string(),
      plan: z.string().nullable(),
      rate_limit_per_minute: z.number().nullable(),
      capabilities: z.record(z.string(), z.boolean()),
      requests: z.object({ upstream: z.number(), cache_hits: z.number(), errors: z.number() }),
    }),
    attribution: z.object({ text: z.string(), url: z.string() }),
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
  .openapi('Health');

const errorResponses = {
  404: { description: 'Unknown market', content: { 'application/json': { schema: ErrorSchema } } },
  502: { description: 'Market data provider unavailable', content: { 'application/json': { schema: ErrorSchema } } },
} as const;

const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['System'],
  summary: 'Service health, data mode and CoinGecko plan capabilities',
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
    "Real candles from trades in one deep DEX pool per market (SOL/USDC and cbBTC/USDC on Orca, Solana; WETH/USDC on Uniswap v3, Ethereum), served by CoinGecko's onchain OHLCV endpoint. Every interval is an upstream timeframe; nothing is interpolated or filled. Intervals with no trade have no candle (missing_intervals, note). The newest candle may still be forming (last_candle_forming). The pool index usually trails trades by 10-30 s.",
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
      allowHeaders: ['Authorization', 'Content-Type'],
      maxAge: 600,
    }),
  );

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
    return c.json(
      {
        status: dbOk ? ('ok' as const) : ('degraded' as const),
        version: API_VERSION,
        uptime_s: Math.round((Date.now() - startedAt) / 1000),
        mode: s.mode === 'live' ? ('live' as const) : ('offline' as const),
        database: { kind: deps.db.kind, ok: dbOk },
        coingecko: {
          tier: s.tier,
          plan: s.plan,
          rate_limit_per_minute: s.rateLimitPerMinute,
          capabilities: s.capabilities,
          requests: { upstream: s.requests.upstream, cache_hits: s.requests.cacheHits, errors: s.requests.errors },
        },
        attribution: { text: ATTRIBUTION, url: ATTRIBUTION_URL },
        llm: (() => {
          const l = deps.llm.stats();
          return { mode: l.mode, models: l.models, requests: l.requests, input_tokens: l.input_tokens, output_tokens: l.output_tokens, cost_usd: Number(l.cost_usd.toFixed(5)) };
        })(),
      },
      200,
    );
  });

  app.openapi(listMarketsRoute, async (c) => c.json(await deps.market.listMarkets(), 200));

  app.openapi(getMarketRoute, async (c) => {
    const { symbol } = c.req.valid('param');
    return c.json(await deps.market.getMarket(symbol), 200);
  });

  app.openapi(getMarketStatsRoute, async (c) => {
    const { symbol } = c.req.valid('param');
    return c.json({ stats: await deps.market.getStatsRows(symbol) }, 200);
  });

  app.openapi(getMarketHistoryRoute, async (c) => {
    const { symbol } = c.req.valid('param');
    return c.json(await deps.market.history(symbol, c.req.valid('query').window), 200);
  });

  app.openapi(getMarketCandlesRoute, async (c) => {
    const { symbol } = c.req.valid('param');
    const { interval, limit } = c.req.valid('query');
    return c.json(await deps.market.candles(symbol, interval, limit), 200);
  });

  registerUserRoutes(app, deps);
  registerAgentRoutes(app, deps);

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
