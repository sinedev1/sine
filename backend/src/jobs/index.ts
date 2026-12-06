/**
 * jobs: scheduled work that feeds the agent.
 * - market-snapshot records funding and open interest so sine can build the 30-day funding
 *   history CoinGecko does not provide (live mode only).
 * - trigger-engine brings paper positions up to date (funding, liquidations) and runs the
 *   plain-code trigger rules. It runs on its own timer and never blocks a trade.
 */
import type { DigestService } from '../agent/digest.js';
import type { TriggerEngine } from '../agent/engine.js';
import type { MarketService } from '../market/service.js';
import type { TradeRecordService } from '../record/service.js';

export interface Job {
  name: string;
  intervalMs: number;
  run(): Promise<void>;
}

export interface Scheduler {
  stop(): void;
}

export function marketSnapshotJob(market: MarketService, intervalMs: number, log: (m: string) => void): Job {
  return {
    name: 'market-snapshot',
    intervalMs,
    async run() {
      const n = await market.snapshotAll();
      if (n) log(`jobs: recorded ${n} market snapshots`);
    },
  };
}

export function triggerEngineJob(engine: TriggerEngine, intervalMs: number, log: (m: string) => void): Job {
  return {
    name: 'trigger-engine',
    intervalMs,
    async run() {
      const fired = await engine.tick();
      await engine.drain();
      if (fired.length) log(`jobs: trigger engine fired ${fired.length} trigger(s)`);
    },
  };
}

/** Recap digests on each user's cadence. Template only: the LLM is never called from a timer. */
export function digestJob(digests: DigestService, intervalMs: number, log: (m: string) => void): Job {
  return {
    name: 'digests',
    intervalMs,
    async run() {
      const n = await digests.runDue();
      if (n) log(`jobs: wrote ${n} recap digest(s)`);
    },
  };
}

/** Live trade record: reads the venue's position history for exact results and closes made elsewhere. Read-only. */
export function tradeRecordJob(record: TradeRecordService, intervalMs: number, log: (m: string) => void): Job {
  return {
    name: 'trade-record',
    intervalMs,
    async run() {
      const n = await record.refreshAll();
      if (n) log(`jobs: trade record checked for ${n} user(s)`);
    },
  };
}

/** Runs each job now and then on its interval. A failing run is logged and does not stop the job. */
export function startScheduler(jobs: Job[], log: (m: string) => void): Scheduler {
  const timers: NodeJS.Timeout[] = [];
  for (const job of jobs) {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await job.run();
      } catch (err) {
        log(`jobs: ${job.name} failed: ${(err as Error).message}`);
      } finally {
        running = false;
      }
    };
    void tick();
    const t = setInterval(tick, job.intervalMs);
    t.unref();
    timers.push(t);
  }
  return { stop: () => timers.forEach(clearInterval) };
}
