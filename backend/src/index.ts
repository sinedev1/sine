import { serve } from '@hono/node-server';
import { createApp } from './api/app.js';
import { config } from './config.js';
import { digestJob, marketSnapshotJob, startScheduler, tradeRecordJob, triggerEngineJob, type Job, type Scheduler } from './jobs/index.js';
import { buildServices } from './services.js';

const log = (msg: string) => console.log(`[sine] ${msg}`);

async function main() {
  if (config.offline) log(`offline mode (${config.offlineReason}): CoinGecko data served from recorded fixtures`);
  const services = await buildServices(config, { logger: log });
  const app = createApp(services);

  let scheduler: Scheduler | null = null;
  if (config.jobsEnabled) {
    const jobs: Job[] = [triggerEngineJob(services.engine, config.triggerIntervalMs, log), digestJob(services.digests, 15 * 60_000, log)];
    if (!config.offline) jobs.push(marketSnapshotJob(services.market, config.snapshotIntervalMs, log));
    if (!config.offline) jobs.push(tradeRecordJob(services.record, 5 * 60_000, log));
    scheduler = startScheduler(jobs, log);
  }

  const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
    log(`listening on http://localhost:${info.port} (docs at /docs, database: ${services.db.kind}, adapter: ${services.execution.id})`);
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
