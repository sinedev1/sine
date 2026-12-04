import { serve } from '@hono/node-server';
import { createApp } from './api/app.js';
import { config } from './config.js';
import { marketSnapshotJob, startScheduler, type Scheduler } from './jobs/index.js';
import { buildServices } from './services.js';

const log = (msg: string) => console.log(`[sine] ${msg}`);

async function main() {
  if (config.offline) log(`offline mode (${config.offlineReason}): CoinGecko data served from recorded fixtures`);
  const services = await buildServices(config, { logger: log });
  const app = createApp({ db: services.db, coingecko: services.coingecko, market: services.market });

  let scheduler: Scheduler | null = null;
  if (!config.offline && config.jobsEnabled) {
    scheduler = startScheduler([marketSnapshotJob(services.market, config.snapshotIntervalMs, log)], log);
  }

  const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
    log(`listening on http://localhost:${info.port} (docs at /docs, database: ${services.db.kind})`);
  });

  const shutdown = async () => {
    scheduler?.stop();
    server.close();
    await services.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(`[sine] failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
