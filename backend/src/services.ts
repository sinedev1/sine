import path from 'node:path';
import { TriggerEngine, type Notifier } from './agent/engine.js';
import { ensureSettings } from './agent/settings.js';
import { RuleBasedThesisDrafter, type ThesisDrafter } from './agent/thesis.js';
import { AuthService } from './auth/service.js';
import { BACKEND_ROOT, type AppConfig } from './config.js';
import { openDb, type Db } from './db/index.js';
import { migrate } from './db/migrate.js';
import { CoinGeckoClient } from './market/coingecko/client.js';
import type { Transport } from './market/coingecko/transport.js';
import { MarketService } from './market/service.js';
import { LiveMarketFeed, type MarketFeed } from './perps/feed.js';
import { PaperAdapter } from './perps/paper/adapter.js';
import { PhoenixAdapter } from './perps/phoenix/adapter.js';
import { PhoenixClient } from './perps/phoenix/client.js';
import type { PerpAdapter } from './perps/types.js';

export const FIXTURES_DIR = path.join(BACKEND_ROOT, 'fixtures', 'coingecko');
export const PHOENIX_FIXTURES_DIR = path.join(BACKEND_ROOT, 'fixtures', 'phoenix');

export interface Services {
  config: AppConfig;
  db: Db;
  coingecko: CoinGeckoClient;
  market: MarketService;
  phoenixClient: PhoenixClient;
  phoenix: PhoenixAdapter;
  feed: MarketFeed;
  paper: PaperAdapter;
  /** The adapter trades run on, chosen by PERP_ADAPTER (paper by default). */
  execution: PerpAdapter;
  auth: AuthService;
  engine: TriggerEngine;
  drafter: ThesisDrafter;
  now: () => Date;
  close(): Promise<void>;
}

export interface BuildOptions {
  /** Override the CoinGecko transport (tests). */
  transport?: Transport;
  /** Override the market feed (the price-path harness). */
  feed?: MarketFeed;
  now?: () => Date;
  notifier?: Notifier;
  logger?: (msg: string) => void;
}

/** Wire up the database (migrated), market data, perp adapters, auth and the trigger engine. */
export async function buildServices(config: AppConfig, opts: BuildOptions = {}): Promise<Services> {
  const log = opts.logger ?? (() => {});
  const now = opts.now ?? (() => new Date());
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

  // Phoenix reads follow the same offline switch as CoinGecko: fixtures when offline.
  const phoenixClient = new PhoenixClient({
    mode: config.offline ? 'fixture' : 'live',
    fixturesDir: PHOENIX_FIXTURES_DIR,
    logger: log,
  });
  const phoenix = new PhoenixAdapter(phoenixClient, now);

  const market = new MarketService(db, coingecko, {
    statsMaxAgeMs: config.statsMaxAgeMs,
    recordSnapshots: coingecko.status().mode === 'live',
    logger: log,
    venue: phoenix,
  });

  const feed = opts.feed ?? new LiveMarketFeed(market, phoenix, now);
  const paper = new PaperAdapter(db, feed, { now });
  const execution: PerpAdapter = config.perpAdapter === 'phoenix' ? phoenix : paper;

  const auth = new AuthService(db, {
    domain: config.authDomain,
    now,
    onNewUser: async (tx, user) => {
      await ensureSettings(tx, user.id);
      await paper.ensureAccount(tx, user.id);
    },
  });

  const engine = new TriggerEngine(db, paper, feed, { now, notifier: opts.notifier, logger: log });
  engine.start();

  return {
    config,
    db,
    coingecko,
    market,
    phoenixClient,
    phoenix,
    feed,
    paper,
    execution,
    auth,
    engine,
    drafter: new RuleBasedThesisDrafter(),
    now,
    close: async () => {
      engine.stop();
      await engine.drain();
      await db.close();
    },
  };
}
