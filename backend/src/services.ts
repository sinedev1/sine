import path from 'node:path';
import { TriggerEngine, type Notifier } from './agent/engine.js';
import { ensureSettings } from './agent/settings.js';
import type { ThesisDrafter } from './agent/thesis.js';
import { CheckinService } from './agent/checkin.js';
import { DigestService } from './agent/digest.js';
import { createLlm, type Llm } from './agent/llm.js';
import { LlmThesisDrafter } from './agent/llm-drafter.js';
import { AgentMessenger } from './agent/messages.js';
import { ChatService } from './agent/chat.js';
import { InsightService } from './agent/insight-service.js';
import { CalcService } from './agent/calc-service.js';
import { MemoryService } from './agent/memory.js';
import { HistoryService } from './agent/history-service.js';
import { WatchService } from './agent/watch-service.js';
import { TradeRecordService } from './record/service.js';
import { DemoOverlayFeed } from './sim/demo.js';
import { AuthService } from './auth/service.js';
import { BACKEND_ROOT, type AppConfig } from './config.js';
import { openDb, type Db } from './db/index.js';
import { migrate } from './db/migrate.js';
import { CoinGeckoClient } from './market/coingecko/client.js';
import type { Transport } from './market/coingecko/transport.js';
import { MarketService } from './market/service.js';
import { FixtureHlTransport, HyperliquidClient, LiveHlTransport, type HlTransport } from './market/hyperliquid.js';
import { PulseService } from './market/pulse-service.js';
import { LiveMarketFeed, type MarketFeed } from './perps/feed.js';
import { PaperAdapter } from './perps/paper/adapter.js';
import { PhoenixAdapter } from './perps/phoenix/adapter.js';
import { RpcSolanaReader, type SolanaReader } from './perps/phoenix/chain.js';
import { PhoenixClient } from './perps/phoenix/client.js';
import { PhoenixTrading } from './perps/phoenix/trading.js';
import { PhoenixTxBuilder } from './perps/phoenix/tx.js';
import type { PerpAdapter } from './perps/types.js';

export const FIXTURES_DIR = path.join(BACKEND_ROOT, 'fixtures', 'coingecko');
export const PHOENIX_FIXTURES_DIR = path.join(BACKEND_ROOT, 'fixtures', 'phoenix');
export const LLM_FIXTURES_DIR = path.join(BACKEND_ROOT, 'fixtures', 'llm');
export const HL_FIXTURES_DIR = path.join(BACKEND_ROOT, 'fixtures', 'hyperliquid');

export interface Services {
  config: AppConfig;
  db: Db;
  coingecko: CoinGeckoClient;
  market: MarketService;
  /** Market read per market: top traders, flow and book (Hyperliquid), DEX flow (CoinGecko). */
  pulse: PulseService;
  phoenixClient: PhoenixClient;
  phoenix: PhoenixAdapter;
  /** Read-only Solana RPC (blockhash, simulation, reading reported signatures). null offline or without an RPC URL. */
  solana: SolanaReader | null;
  /** Pending rows and chain-read confirmation for Phoenix transactions. */
  phoenixTrading: PhoenixTrading;
  feed: MarketFeed;
  paper: PaperAdapter;
  /** The adapter trades run on, chosen by PERP_ADAPTER (paper by default). */
  execution: PerpAdapter;
  auth: AuthService;
  engine: TriggerEngine;
  drafter: ThesisDrafter;
  /** Claude API layer (off, live or fixture); every feature falls back to templates. */
  llm: Llm;
  /** Writes alerts for fired triggers; the agent feed. */
  messenger: AgentMessenger;
  checkins: CheckinService;
  digests: DigestService;
  /** The Agent tab chat. */
  chat: ChatService;
  /** Overview, since-you-last-looked, plan status and order preview figures (no model). */
  insights: InsightService;
  /** The trade record (results of closed trades, live and practice), playbooks and debriefs (no model). */
  record: TradeRecordService;
  /** Fingerprint, replay, notable markets and the daily brief (no model). */
  history: HistoryService;
  /** The trader's watches: drafting (the one model call of wave 3), storing, evaluating on the engine's tick. */
  watches: WatchService;
  /** Calculators (compare leverage, partial close, funding cost, stress), in code. */
  calc: CalcService;
  /** What sine remembers: the trader's notes and, read-only, the records the agent reads. */
  memory: MemoryService;
  /** Price overlay for POST /demo/scenario (passes through when inactive). */
  demoFeed: DemoOverlayFeed;
  now: () => Date;
  close(): Promise<void>;
}

export interface BuildOptions {
  /** Override the CoinGecko transport (tests). */
  transport?: Transport;
  /** Override the Hyperliquid transport (tests). */
  hlTransport?: HlTransport;
  /** Override the market feed (the price-path harness). */
  feed?: MarketFeed;
  now?: () => Date;
  notifier?: Notifier;
  /** Override the read-only Solana RPC (tests). null turns Phoenix building off. */
  solana?: SolanaReader | null;
  /** Phoenix REST base URL for the transaction builder (tests). */
  phoenixApiUrl?: string;
  /** Phoenix fixtures directory for offline mode (tests). */
  phoenixFixturesDir?: string;
  logger?: (msg: string) => void;
  /** Override the LLM layer (tests and the eval use recorded fixtures). */
  llm?: Llm;
  /** How long the check-in waits for the model before answering with the template. */
  checkinBudgetMs?: number;
  /** Override the per-user daily cap on chat replies that call the model (config AGENT_CHAT_DAILY_CAP). */
  chatDailyCap?: number;
}

/** Wire up the database (migrated), market data, perp adapters, auth and the trigger engine. */
export async function buildServices(config: AppConfig, opts: BuildOptions = {}): Promise<Services> {
  const log = opts.logger ?? (() => {});
  const now = opts.now ?? (() => new Date());
  const db = await openDb({ databaseUrl: config.databaseUrl, databaseSsl: config.databaseSsl, poolMax: config.databasePoolMax, pgliteDir: config.pgliteDir });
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
    fixturesDir: opts.phoenixFixturesDir ?? PHOENIX_FIXTURES_DIR,
    logger: log,
  });
  const solana: SolanaReader | null =
    opts.solana !== undefined ? opts.solana : !config.offline && config.solanaRpcUrl ? new RpcSolanaReader(config.solanaRpcUrl) : null;
  const phoenix = new PhoenixAdapter(phoenixClient, now, solana ? new PhoenixTxBuilder(solana, opts.phoenixApiUrl) : null, {
    maxNotionalUsd: config.phoenixMaxNotionalUsd,
    maxDepositUsd: config.phoenixMaxDepositUsd,
    defaultSlippagePct: config.phoenixDefaultSlippagePct,
  });

  const market = new MarketService(db, coingecko, {
    statsMaxAgeMs: config.statsMaxAgeMs,
    recordSnapshots: coingecko.status().mode === 'live',
    logger: log,
    venue: phoenix,
  });

  // Hyperliquid reads follow the same offline switch: fixtures when offline.
  const hl = new HyperliquidClient({ transport: opts.hlTransport ?? (config.offline ? new FixtureHlTransport(HL_FIXTURES_DIR) : new LiveHlTransport()) });
  const pulse = new PulseService({ hl, coingecko, now, logger: log });

  const demoFeed = new DemoOverlayFeed(opts.feed ?? new LiveMarketFeed(market, phoenix, now), now);
  const feed: MarketFeed = demoFeed;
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

  // Phoenix allows about two reads a second: space per-user venue reads when live.
  const engine = new TriggerEngine(db, paper, feed, { now, notifier: opts.notifier, logger: log, venue: phoenix, venueSpacingMs: phoenixClient.mode === 'live' ? 600 : 0 });
  engine.start();

  const llm =
    opts.llm ??
    createLlm(
      {
        ...config.llm,
        fixturesDir: LLM_FIXTURES_DIR,
        budget: {
          dailyUsd: config.llm.dailyBudgetUsd,
          userDailyUsd: config.llm.userDailyBudgetUsd,
          // Read from the table every call writes to, so the limit holds across restarts.
          spent: async (userId) => {
            const r = await db.query(
              `select coalesce(sum(cost_usd), 0) as total, coalesce(sum(cost_usd) filter (where user_id = $1), 0) as mine
               from llm_calls where source = 'live' and created_at > now() - interval '24 hours'`,
              [userId],
            );
            const row = r.rows[0] as { total: unknown; mine: unknown };
            return { total: Number(row.total), user: Number(row.mine) };
          },
        },
      },
      {
        logger: log,
        onCall: async (r) => {
          await db.query(
            `insert into llm_calls (user_id, purpose, model, source, input_tokens, output_tokens, cache_read_tokens, cost_usd, latency_ms, outcome)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [r.userId, r.purpose, r.model, r.source, r.usage.input_tokens, r.usage.output_tokens, r.usage.cache_read_tokens, r.usage.cost_usd, r.latencyMs, r.outcome],
          );
        },
      },
    );
  if (llm.mode !== 'off') log(`agent: LLM ${llm.mode} (fast ${llm.stats().models.fast}, smart ${llm.stats().models.smart}, strong ${llm.stats().models.strong}, budget $${config.llm.dailyBudgetUsd} a day, $${config.llm.userDailyBudgetUsd} a user)`);
  // The venue's position history gives exact live results; read-only, public, nothing signed.
  const record = new TradeRecordService({ db, now, venue: phoenixClient, live: config.perpAdapter === 'phoenix', logger: log });
  const toolDeps = {
    db,
    feed,
    market,
    pulse,
    paper,
    now,
    venue: phoenix,
    venueAlways: config.perpAdapter === 'phoenix',
    record,
    quoteOrder: (req: Parameters<PerpAdapter['quoteOrder']>[0]) => execution.quoteOrder(req),
  };
  const messenger = new AgentMessenger(toolDeps, llm, { now, logger: log });
  engine.onFired((t) => messenger.onFired(t));
  const checkins = new CheckinService({ db, feed, market, paper, phoenix, llm, now, logger: log, budgetMs: opts.checkinBudgetMs });
  const digests = new DigestService({ db, paper, feed, llm, now, logger: log, record });
  const insights = new InsightService(toolDeps);
  const watches = new WatchService({ db, feed, llm, insights, now, logger: log });
  engine.addPass('watches', () => watches.tick());
  const history = new HistoryService({ db, feed, market, paper, now, insights, record, venueAlways: config.perpAdapter === 'phoenix' });
  const chat = new ChatService({ ...toolDeps, watches }, llm, { now, logger: log, llmRepliesPerUserPerDay: opts.chatDailyCap ?? config.agentChatDailyCap });

  return {
    config,
    db,
    coingecko,
    market,
    pulse,
    phoenixClient,
    phoenix,
    solana,
    phoenixTrading: new PhoenixTrading(db, solana, now),
    feed,
    paper,
    execution,
    auth,
    engine,
    drafter: new LlmThesisDrafter(llm, log),
    llm,
    messenger,
    checkins,
    digests,
    chat,
    insights,
    record,
    history,
    watches,
    calc: new CalcService(toolDeps),
    memory: new MemoryService({ db, now }),
    demoFeed,
    now,
    close: async () => {
      engine.stop();
      await engine.drain();
      await messenger.drain();
      await checkins.drain();
      await record.drain();
      await db.close();
    },
  };
}
