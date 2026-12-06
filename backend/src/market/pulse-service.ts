/**
 * Pulse: a market read per market (GET /markets/{symbol}/pulse and the get_market_pulse tool).
 * What the most profitable Hyperliquid traders hold, which way perp and DEX trades are flowing, how
 * the order book leans, and funding and open interest. Facts with sources, never advice.
 *
 * Caching (everything is fetched only when a pulse is asked for):
 * - Leaderboard cohort: at most once every 6 hours, streamed (see hyperliquid.ts).
 * - Cohort positions: one snapshot for every market, 5 minutes, stale-while-revalidate. The first
 *   request ever waits up to about 8 s and otherwise answers with top_traders null ("warming up").
 * - Meta (funding, open interest, the coin list): 30 s. Trades and book: 20 s per coin. Perp
 *   trades go into a rolling 15-minute buffer per coin, restarted after any gap (mergeTrades).
 * - CoinGecko pool trades: 60 s per pool in the client, and one attempt a minute after a failure.
 * Every block has a timeout; a failed block is null plus a plain note, and the request still answers.
 */
import { TtlCache } from '../lib/ttlCache.js';
import { ASSETS, findAsset, type AssetDef } from './assets.js';
import type { CoinGeckoClient } from './coingecko/client.js';
import type { HlMetaAndCtxs, HyperliquidClient } from './hyperliquid.js';
import {
  aggregateTopTraders,
  CohortPicker,
  compactPositions,
  crowdFrom,
  mapHlMarket,
  mergeTrades,
  pulseReading,
  thinFlowNote,
  type TradeBuffer,
  PULSE_ATTRIBUTION,
  summarizeBook,
  summarizeFlow,
  summarizeSpotFlow,
  type BookBlock,
  type CohortMember,
  type CohortPosition,
  type CrowdBlock,
  type FlowBlock,
  type HlMarket,
  type SpotFlowBlock,
  type TopTradersBlock,
} from './pulse.js';
import { UnknownMarketError } from './service.js';

export const LEADERBOARD_TTL_MS = 6 * 60 * 60_000;
export const COHORT_TTL_MS = 5 * 60_000;
export const META_TTL_MS = 30_000;
export const FLOW_TTL_MS = 20_000;
export const SPOT_RETRY_MS = 60_000;
/** After a failed cohort refresh, wait this long before trying again. */
export const COHORT_RETRY_MS = 60_000;
const COHORT_CONCURRENCY = 5;

export interface MarketPulse {
  symbol: string;
  as_of: string;
  top_traders: TopTradersBlock | null;
  flow: FlowBlock | null;
  book: BookBlock | null;
  spot_flow: SpotFlowBlock | null;
  crowd: CrowdBlock | null;
  reading: string[];
  notes: string[];
  attribution: string;
}

interface CohortSnapshot {
  asOf: number;
  members: Array<CohortMember & { positions: Record<string, CohortPosition> }>;
  /** Accounts whose positions could not be read. */
  failed: number;
}

export interface PulseServiceOptions {
  hl: HyperliquidClient;
  coingecko: CoinGeckoClient;
  now?: () => Date;
  logger?: (msg: string) => void;
  /** How long the first-ever request waits for the cohort. */
  coldWaitMs?: number;
  /** Timeout for each of the other blocks. */
  blockTimeoutMs?: number;
}

class Timeout extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Timeout('timed out')), ms)))]).finally(() => clearTimeout(timer));
}

export class PulseService {
  private readonly cache: TtlCache;
  private readonly log: (msg: string) => void;
  private readonly now: () => Date;
  private cohort: { members: CohortMember[]; at: number } | null = null;
  private snapshot: CohortSnapshot | null = null;
  private refreshing: Promise<void> | null = null;
  private lastRefreshFailedAt = 0;
  private readonly spotFailedAt = new Map<string, number>();
  /** Rolling buffer of perp trades per coin (see mergeTrades). */
  private readonly tradeBuffers = new Map<string, TradeBuffer>();
  /** Last coin list seen, kept when a later meta read fails. */
  private universe: HlMetaAndCtxs[0]['universe'] | null = null;

  constructor(private readonly opts: PulseServiceOptions) {
    this.now = opts.now ?? (() => new Date());
    this.log = opts.logger ?? (() => {});
    this.cache = new TtlCache(() => this.now().getTime());
  }

  /** Hyperliquid coins for our markets (the ones that have a perp there), from the last coin list. */
  private trackedCoins(): Set<string> {
    const coins = new Set<string>();
    for (const a of ASSETS) {
      const m = this.universe ? mapHlMarket(a.symbol, this.universe) : null;
      if (m) coins.add(m.coin);
      else if (!this.universe) {
        coins.add(a.symbol);
        coins.add(`k${a.symbol}`);
      }
    }
    return coins;
  }

  private meta(): Promise<HlMetaAndCtxs> {
    return this.cache.getOrLoad('meta', META_TTL_MS, async () => {
      const m = await this.opts.hl.metaAndAssetCtxs();
      if (!Array.isArray(m) || !Array.isArray(m[0]?.universe) || !Array.isArray(m[1])) throw new Error('unexpected metaAndAssetCtxs shape');
      this.universe = m[0].universe;
      return m;
    });
  }

  // ---------------------------------------------------------------- cohort

  private async loadCohort(): Promise<CohortMember[]> {
    const t = this.now().getTime();
    if (this.cohort && t - this.cohort.at < LEADERBOARD_TTL_MS) return this.cohort.members;
    const picker = new CohortPicker();
    const rows = await this.opts.hl.scanLeaderboard((row) => picker.add(row));
    const members = picker.result();
    if (!members.length) throw new Error(`no leaderboard row passed the cohort rule (${rows} rows read)`);
    this.cohort = { members, at: t };
    this.log(`pulse: cohort of ${members.length} picked from ${rows} leaderboard rows`);
    return members;
  }

  private async refreshSnapshot(): Promise<void> {
    // The coin list says which positions to keep; a failed read falls back to name guesses.
    const [members] = await Promise.all([this.loadCohort(), this.meta().catch(() => null)]);
    const coins = this.trackedCoins();
    const read: CohortSnapshot['members'] = [];
    let failed = 0;
    for (let i = 0; i < members.length; i += COHORT_CONCURRENCY) {
      const batch = members.slice(i, i + COHORT_CONCURRENCY);
      const states = await Promise.allSettled(batch.map((m) => this.opts.hl.clearinghouseState(m.address)));
      states.forEach((s, j) => {
        if (s.status === 'fulfilled' && s.value && Array.isArray(s.value.assetPositions)) read.push({ ...batch[j]!, positions: compactPositions(s.value, coins) });
        else failed++;
      });
    }
    if (!read.length) throw new Error('no cohort account could be read');
    this.snapshot = { asOf: this.now().getTime(), members: read, failed };
  }

  /** Start a refresh unless one is running or the last one failed less than a minute ago. */
  private startRefresh(): Promise<void> | null {
    if (this.refreshing) return this.refreshing;
    if (this.now().getTime() - this.lastRefreshFailedAt < COHORT_RETRY_MS) return null;
    this.refreshing = this.refreshSnapshot()
      .catch((err: Error) => {
        this.lastRefreshFailedAt = this.now().getTime();
        this.log(`pulse: cohort refresh failed: ${err.message}`);
        throw err;
      })
      .finally(() => {
        this.refreshing = null;
      });
    // A background refresh that fails is logged above; nobody else awaits it.
    this.refreshing.catch(() => {});
    return this.refreshing;
  }

  /** The cohort snapshot: cached, served stale while a refresh runs, waited for only the first time. */
  private async cohortSnapshot(notes: string[]): Promise<CohortSnapshot | null> {
    const fresh = this.snapshot && this.now().getTime() - this.snapshot.asOf < COHORT_TTL_MS;
    if (this.snapshot) {
      if (!fresh) this.startRefresh();
      return this.snapshot;
    }
    const p = this.startRefresh();
    if (!p) {
      notes.push('Top trader positions could not be read from Hyperliquid just now.');
      return null;
    }
    try {
      await withTimeout(p, this.opts.coldWaitMs ?? 8_000);
      return this.snapshot;
    } catch (err) {
      notes.push(err instanceof Timeout ? 'Top trader positions are warming up. Try again in a few seconds.' : 'Top trader positions could not be read from Hyperliquid just now.');
      return null;
    }
  }

  // ---------------------------------------------------------------- blocks

  private async block<T>(notes: string[], note: string, load: () => Promise<T>): Promise<T | null> {
    try {
      return await withTimeout(load(), this.opts.blockTimeoutMs ?? 5_000);
    } catch (err) {
      notes.push(note);
      if (!(err instanceof Timeout)) this.log(`pulse: ${note} (${(err as Error).message})`);
      return null;
    }
  }

  private spotFlow(asset: AssetDef, notes: string[]): Promise<SpotFlowBlock | null> {
    const pool = asset.chartPool;
    const key = `${pool.network}/${pool.address}`;
    if (this.now().getTime() - (this.spotFailedAt.get(key) ?? 0) < SPOT_RETRY_MS) {
      notes.push(`DEX trades for ${asset.symbol} could not be read from CoinGecko just now.`);
      return Promise.resolve(null);
    }
    return this.block(notes, `DEX trades for ${asset.symbol} could not be read from CoinGecko just now.`, async () => {
      try {
        const r = await this.opts.coingecko.poolTrades(pool.network, pool.address);
        return summarizeSpotFlow(r.data ?? [], pool);
      } catch (err) {
        this.spotFailedAt.set(key, this.now().getTime());
        throw err;
      }
    });
  }

  async pulse(symbol: string): Promise<MarketPulse> {
    const asset = findAsset(symbol);
    if (!asset) throw new UnknownMarketError(symbol);
    const sym = asset.symbol;
    const notes: string[] = [];
    const hlNotes: string[] = [];

    const metaP = this.block(hlNotes, 'Funding and open interest could not be read from Hyperliquid just now.', () => this.meta());
    const spotP = this.spotFlow(asset, notes);
    const snapP = this.cohortSnapshot(hlNotes);

    const meta = await metaP;
    let market: HlMarket | null = null;
    let crowd: CrowdBlock | null = null;
    let flow: FlowBlock | null = null;
    let book: BookBlock | null = null;
    let topTraders: TopTradersBlock | null = null;
    const universe = meta?.[0].universe ?? this.universe;
    if (universe) market = mapHlMarket(sym, universe);

    if (universe && !market) {
      notes.push(`${sym} has no perp market on Hyperliquid, so top traders, perp trades, order book and funding are not shown.`);
      snapP.catch(() => null); // keeps warming the shared cohort for other markets
    } else if (!market) {
      await snapP.catch(() => null);
      notes.push(...hlNotes);
    } else {
      const coin = market.coin;
      const scale = market.priceScale;
      const ctx = meta?.[1][market.index];
      crowd = ctx ? crowdFrom(ctx) : null;
      const [f, k, snap] = await Promise.all([
        this.block(hlNotes, `Recent ${sym} perp trades could not be read from Hyperliquid just now.`, () =>
          this.cache.getOrLoad(`trades:${coin}`, FLOW_TTL_MS, async () => {
            const batch = await this.opts.hl.recentTrades(coin);
            if (!Array.isArray(batch)) throw new Error('unexpected recentTrades shape');
            const buf = mergeTrades(this.tradeBuffers.get(coin) ?? null, batch, this.now().getTime());
            this.tradeBuffers.set(coin, buf);
            return buf.trades;
          }),
        ),
        this.block(hlNotes, `The ${sym} order book could not be read from Hyperliquid just now.`, () => this.cache.getOrLoad(`book:${coin}`, FLOW_TTL_MS, () => this.opts.hl.l2Book(coin))),
        snapP.catch(() => null),
      ]);
      if (Array.isArray(f)) {
        flow = summarizeFlow(f, scale);
        if (!flow.trades) {
          flow = null;
          hlNotes.push(`Hyperliquid returned no recent ${sym} perp trades.`);
        }
      }
      if (k?.levels) {
        const b = summarizeBook(k);
        book = b.block;
        if (b.shallow) hlNotes.push(`The order book read covers 20 price levels a side, which reach less than ${b.block.within_pct}% from price, so depth further out is not counted.`);
      }
      if (snap) {
        topTraders = aggregateTopTraders(snap.members, coin, scale, new Date(snap.asOf).toISOString());
        if (snap.failed) hlNotes.push(`${snap.failed} of the top trader accounts could not be read, so they are left out.`);
      }
      notes.push(...hlNotes);
    }

    const spot_flow = await spotP;
    const blocks = { top_traders: topTraders, flow, book, spot_flow };
    const thin = thinFlowNote(blocks);
    if (thin) notes.push(thin);
    return {
      symbol: sym,
      as_of: this.now().toISOString(),
      ...blocks,
      crowd,
      reading: pulseReading(sym, blocks),
      notes: [...new Set(notes)],
      attribution: PULSE_ATTRIBUTION,
    };
  }
}
