import { config as loadDotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND_ROOT = path.resolve(here, '..');
export const REPO_ROOT = path.resolve(BACKEND_ROOT, '..');

// Root .env holds the keys. A backend/.env, if present, is loaded first and wins.
// Values already in the process environment win over both.
loadDotenv({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });
loadDotenv({ path: path.join(REPO_ROOT, '.env'), quiet: true });

function flag(value: string | undefined): boolean {
  return value !== undefined && ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

const coingeckoApiKey = process.env.COINGECKO_API_KEY?.trim() || undefined;
const offlineRequested = flag(process.env.OFFLINE);

export type CoinGeckoTierSetting = 'auto' | 'demo' | 'pro';

export const config = {
  port: Number(process.env.PORT ?? 8787),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  /** Offline mode serves CoinGecko responses from recorded fixtures. Forced on when no key is set. */
  offline: offlineRequested || !coingeckoApiKey,
  offlineReason: offlineRequested ? 'OFFLINE=1' : !coingeckoApiKey ? 'COINGECKO_API_KEY not set' : null,
  coingecko: {
    apiKey: coingeckoApiKey,
    tier: (process.env.COINGECKO_TIER ?? 'auto') as CoinGeckoTierSetting,
  },
  /** Postgres connection string (Supabase later). Empty means embedded PGlite. */
  databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
  /** TLS for DATABASE_URL: auto (follow the URL's sslmode), off, require or no-verify. */
  databaseSsl: process.env.DATABASE_SSL?.trim() || 'auto',
  /** node-postgres pool size for DATABASE_URL. */
  databasePoolMax: Number(process.env.DATABASE_POOL_MAX ?? 5),
  /** PGlite data directory. "memory" keeps it in memory. */
  pgliteDir: process.env.PGLITE_DIR ?? path.join(BACKEND_ROOT, '.data', 'pglite'),
  /** Run the background market snapshot job (live mode only). */
  jobsEnabled: !flag(process.env.DISABLE_JOBS),
  snapshotIntervalMs: Number(process.env.SNAPSHOT_INTERVAL_MS ?? 5 * 60_000),
  /** How long stored market_stats stay fresh before being recomputed. */
  statsMaxAgeMs: Number(process.env.STATS_MAX_AGE_MS ?? 15 * 60_000),
  /** Execution adapter for trades: paper (default) or phoenix (builds unsigned mainnet transactions for the wallet). */
  perpAdapter: (process.env.PERP_ADAPTER?.trim() || 'paper') as 'paper' | 'phoenix',
  /**
   * Solana RPC for Phoenix transaction building: blockhash, read-only simulation and reading back
   * reported signatures. Never used to send. Without it (or offline) Phoenix building is off.
   */
  solanaRpcUrl: process.env.HELIUS_RPC_URL?.trim() || process.env.SOLANA_RPC_URL?.trim() || undefined,
  /** Size caps for live Phoenix building (mainnet, real funds): keep the demo tiny. */
  phoenixMaxNotionalUsd: Number(process.env.PHOENIX_MAX_NOTIONAL_USD ?? 50),
  phoenixMaxDepositUsd: Number(process.env.PHOENIX_MAX_DEPOSIT_USD ?? 25),
  /** Default worst-price limit on Phoenix market orders, percent from mark. */
  phoenixDefaultSlippagePct: Number(process.env.PHOENIX_DEFAULT_SLIPPAGE_PCT ?? 1),
  /** How often the trigger engine runs its rules over open positions. */
  triggerIntervalMs: Number(process.env.TRIGGER_INTERVAL_MS ?? 60_000),
  /** Shown in the wallet sign-in message. */
  authDomain: process.env.AUTH_DOMAIN?.trim() || 'sine',
  /**
   * Claude API. mode: off (templates only), live, fixture (recorded responses). Default: live when
   * ANTHROPIC_API_KEY is set and the service is online, off otherwise (offline mode and tests).
   */
  llm: {
    mode: (process.env.LLM_MODE?.trim() ||
      (process.env.ANTHROPIC_API_KEY?.trim() && !(offlineRequested || !coingeckoApiKey) && process.env.NODE_ENV !== 'test' ? 'live' : 'off')) as
      | 'off'
      | 'live'
      | 'fixture',
    apiKey: process.env.ANTHROPIC_API_KEY?.trim() || undefined,
    /** Hard cap on Claude API requests per process (cost guard). */
    maxRequests: Number(process.env.LLM_MAX_REQUESTS ?? 40),
    /** Write each live response to fixtures/llm (npm run llm:record). */
    record: flag(process.env.LLM_RECORD),
    models: {
      fast: process.env.LLM_FAST_MODEL?.trim() || 'claude-haiku-5-5',
      strong: process.env.LLM_STRONG_MODEL?.trim() || 'claude-opus-5-5',
    },
  },
  /** Agent chat replies that call the model, per user per rolling day (429 chat_limit beyond). */
  agentChatDailyCap: Number(process.env.AGENT_CHAT_DAILY_CAP ?? 60),
  /** POST /demo/scenario. Off when NODE_ENV=production unless DEMO_ENABLED=1; paper adapter only either way. */
  demoEnabled: demoEnabledFrom(process.env),
};

/**
 * Whether POST /demo/scenario is mounted. Without DEMO_ENABLED it is on outside production only.
 * DEMO_ENABLED=1 turns it on (in production too) for the paper adapter only; with
 * PERP_ADAPTER=phoenix it stays off. The handler also refuses non-paper adapters (501).
 */
export function demoEnabledFrom(env: Record<string, string | undefined>): boolean {
  const explicit = env.DEMO_ENABLED?.trim();
  if (explicit) return flag(explicit) && (env.PERP_ADAPTER?.trim() || 'paper') === 'paper';
  return (env.NODE_ENV ?? 'development') !== 'production';
}

export type AppConfig = typeof config;
