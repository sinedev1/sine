/**
 * Read-only Hyperliquid client for Pulse: the public info API (no key) and the stats leaderboard.
 * Nothing here signs or sends anything.
 *
 * - Every call has a timeout. Failures throw HyperliquidError; callers turn them into notes.
 * - The leaderboard is about 47,000 rows and 38 MB. It is scanned as a stream: one row at a time
 *   is parsed and only a running top-N is kept, so the whole body is never held in memory.
 * - Offline (tests, OFFLINE=1) every response comes from backend/fixtures/hyperliquid.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';
export const HL_LEADERBOARD_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';

export class HyperliquidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HyperliquidError';
  }
}

// ---------------------------------------------------------------- upstream shapes

export interface HlUniverseEntry {
  name: string;
  szDecimals: number;
  maxLeverage: number;
  isDelisted?: boolean;
}
export interface HlAssetCtx {
  funding: string;
  openInterest: string;
  dayNtlVlm: string;
  markPx: string;
  midPx?: string | null;
}
export type HlMetaAndCtxs = [{ universe: HlUniverseEntry[] }, HlAssetCtx[]];

export interface HlClearinghouseState {
  assetPositions: Array<{
    position: {
      coin: string;
      szi: string;
      entryPx: string | null;
      leverage?: { type: string; value: number };
      liquidationPx: string | null;
      unrealizedPnl: string | null;
      positionValue: string;
    };
  }>;
  time?: number;
}
export interface HlTrade {
  coin: string;
  side: 'B' | 'A';
  px: string;
  sz: string;
  time: number;
  tid?: number;
  hash?: string;
}
export interface HlBook {
  coin: string;
  time: number;
  levels: [Array<{ px: string; sz: string; n: number }>, Array<{ px: string; sz: string; n: number }>];
}

// ---------------------------------------------------------------- transport

/** Something that answers Hyperliquid requests: the live API or recorded fixtures. */
export interface HlTransport {
  readonly mode: 'live' | 'fixture';
  info(body: Record<string, unknown>, timeoutMs: number): Promise<unknown>;
  /** The leaderboard body as text chunks. */
  leaderboard(timeoutMs: number): AsyncIterable<string>;
}

type FetchLike = (url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

export class LiveHlTransport implements HlTransport {
  readonly mode = 'live' as const;
  constructor(private readonly fetchFn: FetchLike = fetch) {}

  async info(body: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const res = await this.fetchFn(HL_INFO_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((err: Error) => {
      throw new HyperliquidError(`Hyperliquid ${String(body.type)} failed: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`);
    });
    if (!res.ok) throw new HyperliquidError(`Hyperliquid ${String(body.type)} failed: HTTP ${res.status}`);
    return res.json();
  }

  async *leaderboard(timeoutMs: number): AsyncIterable<string> {
    const res = await this.fetchFn(HL_LEADERBOARD_URL, { signal: AbortSignal.timeout(timeoutMs) }).catch((err: Error) => {
      throw new HyperliquidError(`Hyperliquid leaderboard failed: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`);
    });
    if (!res.ok || !res.body) throw new HyperliquidError(`Hyperliquid leaderboard failed: HTTP ${res.status}`);
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) yield decoder.decode(chunk, { stream: true });
    const tail = decoder.decode();
    if (tail) yield tail;
  }
}

/** File name for a recorded info response, e.g. clearinghouseState_0xabc.json or l2Book_SOL.json. */
export function hlFixtureName(body: Record<string, unknown>): string {
  const extra = body.user ?? body.coin;
  return `${String(body.type)}${extra ? `_${String(extra)}` : ''}.json`;
}

/** Serves recorded responses from disk (raw response bodies). Never touches the network. */
export class FixtureHlTransport implements HlTransport {
  readonly mode = 'fixture' as const;
  constructor(private readonly dir: string) {}

  private read(name: string): string {
    const file = path.join(this.dir, name);
    if (!existsSync(file)) throw new HyperliquidError(`No recorded Hyperliquid fixture ${name}`);
    return readFileSync(file, 'utf8');
  }

  async info(body: Record<string, unknown>): Promise<unknown> {
    return JSON.parse(this.read(hlFixtureName(body)));
  }

  async *leaderboard(): AsyncIterable<string> {
    const text = this.read('leaderboard.json');
    // Small chunks so offline runs go through the same streaming scan as live ones.
    for (let i = 0; i < text.length; i += 1024) yield text.slice(i, i + 1024);
  }
}

// ---------------------------------------------------------------- leaderboard scan

export interface LeaderboardRow {
  ethAddress: string;
  accountValue: string;
  windowPerformances: Array<[string, { pnl: string; roi: string; vlm?: string }]>;
}

/**
 * Scan a JSON body of the form {"leaderboardRows":[{...},{...}]} chunk by chunk and call onRow
 * with each row object. Only the row being read is buffered. Strings (including escaped quotes
 * and braces inside them) are tracked so a brace in a display name cannot split a row.
 */
export async function scanLeaderboardRows(chunks: AsyncIterable<string>, onRow: (row: LeaderboardRow) => void): Promise<number> {
  let seeking = true;
  let done = false;
  let seekTail = '';
  let depth = 0; // object depth inside the array; 0 between rows
  let inString = false;
  let escaped = false;
  let row = '';
  let count = 0;
  for await (const chunk of chunks) {
    let part = chunk;
    if (seeking) {
      const text = seekTail + chunk;
      const at = text.indexOf('"leaderboardRows"');
      const open = at < 0 ? -1 : text.indexOf('[', at);
      if (open < 0) {
        seekTail = at < 0 ? text.slice(-32) : text.slice(at);
        continue;
      }
      seeking = false;
      part = text.slice(open + 1);
    }
    if (scanPart(part)) {
      done = true;
      break;
    }
  }
  if (!done) throw new HyperliquidError('Hyperliquid leaderboard ended early or had an unexpected shape');
  return count;

  /** Scan one piece of the array; true at its closing bracket. */
  function scanPart(s: string): boolean {
    let start = depth > 0 ? 0 : -1;
    for (let j = 0; j < s.length; j++) {
      const ch = s[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        if (depth > 0) inString = true;
        continue;
      }
      if (ch === '{') {
        if (depth === 0) start = j;
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const text = row + s.slice(start, j + 1);
          row = '';
          start = -1;
          onRow(JSON.parse(text) as LeaderboardRow);
          count++;
        }
      } else if (ch === ']' && depth === 0) {
        return true;
      }
    }
    if (depth > 0) row += s.slice(start);
    return false;
  }
}

// ---------------------------------------------------------------- client

export interface HyperliquidClientOptions {
  transport: HlTransport;
  /** Timeout for one info call. */
  infoTimeoutMs?: number;
  /** Timeout for the whole leaderboard download. */
  leaderboardTimeoutMs?: number;
}

export class HyperliquidClient {
  private readonly stats = { upstream: 0, errors: 0 };
  constructor(private readonly opts: HyperliquidClientOptions) {}

  get mode(): 'live' | 'fixture' {
    return this.opts.transport.mode;
  }

  status() {
    return { mode: this.mode, requests: { ...this.stats } };
  }

  private async info<T>(body: Record<string, unknown>): Promise<T> {
    this.stats.upstream++;
    try {
      return (await this.opts.transport.info(body, this.opts.infoTimeoutMs ?? 5_000)) as T;
    } catch (err) {
      this.stats.errors++;
      throw err instanceof HyperliquidError ? err : new HyperliquidError(`Hyperliquid ${String(body.type)} failed: ${(err as Error).message}`);
    }
  }

  metaAndAssetCtxs(): Promise<HlMetaAndCtxs> {
    return this.info({ type: 'metaAndAssetCtxs' });
  }
  clearinghouseState(user: string): Promise<HlClearinghouseState> {
    return this.info({ type: 'clearinghouseState', user });
  }
  recentTrades(coin: string): Promise<HlTrade[]> {
    return this.info({ type: 'recentTrades', coin });
  }
  l2Book(coin: string): Promise<HlBook> {
    return this.info({ type: 'l2Book', coin });
  }

  /** Stream the leaderboard through onRow. Returns the number of rows read. */
  async scanLeaderboard(onRow: (row: LeaderboardRow) => void): Promise<number> {
    this.stats.upstream++;
    try {
      return await scanLeaderboardRows(this.opts.transport.leaderboard(this.opts.leaderboardTimeoutMs ?? 60_000), onRow);
    } catch (err) {
      this.stats.errors++;
      throw err instanceof HyperliquidError ? err : new HyperliquidError(`Hyperliquid leaderboard failed: ${(err as Error).message}`);
    }
  }
}
