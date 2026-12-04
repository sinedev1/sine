import path from 'node:path';
import { BACKEND_ROOT, type AppConfig } from './config.js';
import { openDb, type Db } from './db/index.js';
import { migrate } from './db/migrate.js';
import { CoinGeckoClient } from './market/coingecko/client.js';
import type { Transport } from './market/coingecko/transport.js';
import { MarketService } from './market/service.js';

export const FIXTURES_DIR = path.join(BACKEND_ROOT, 'fixtures', 'coingecko');

export interface Services {
  config: AppConfig;
  db: Db;
  coingecko: CoinGeckoClient;
  market: MarketService;
  close(): Promise<void>;
}

export interface BuildOptions {
  /** Override the CoinGecko transport (tests). */
  transport?: Transport;
  logger?: (msg: string) => void;
}

/** Wire up the database (migrated), the CoinGecko client and the market service. */
export async function buildServices(config: AppConfig, opts: BuildOptions = {}): Promise<Services> {
  const log = opts.logger ?? (() => {});
  const db = await openDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir });
  const applied = await migrate(db);
  if (applied.length) log(`db: applied migrations ${applied.join(', ')}`);

  const coingecko = new CoinGeckoClient({
    apiKey: config.coingecko.apiKey,
    tier: config.coingecko.tier,
    offline: config.offline,
    fixturesDir: FIXTURES_DIR,
    transport: opts.transport,
    logger: log,
  });
  await coingecko.init();

  const market = new MarketService(db, coingecko, {
    statsMaxAgeMs: config.statsMaxAgeMs,
    recordSnapshots: coingecko.status().mode === 'live',
    logger: log,
  });

  return {
    config,
    db,
    coingecko,
    market,
    close: () => db.close(),
  };
}
