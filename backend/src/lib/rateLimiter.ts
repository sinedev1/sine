const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface RateLimiterOptions {
  /** Maximum requests started per minute. */
  requestsPerMinute: number;
  /** Maximum requests in flight at once. */
  maxConcurrent?: number;
}

/**
 * FIFO queue that spaces request starts evenly to stay under a per-minute limit
 * and caps concurrency. Backoff for 429s is handled by the caller via pause().
 */
export class RateLimiter {
  private queue: Array<() => void> = [];
  private active = 0;
  private nextStartAt = 0;
  private pausedUntil = 0;
  private timer: NodeJS.Timeout | null = null;
  private spacingMs: number;
  private readonly maxConcurrent: number;

  constructor(opts: RateLimiterOptions) {
    this.spacingMs = 60_000 / Math.max(1, opts.requestsPerMinute);
    this.maxConcurrent = opts.maxConcurrent ?? 4;
  }

  setRequestsPerMinute(rpm: number): void {
    this.spacingMs = 60_000 / Math.max(1, rpm);
  }

  /** Stop starting new requests for ms (used after a 429). */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
  }

  get pending(): number {
    return this.queue.length;
  }

  schedule<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push(() => {
        this.active++;
        task()
          .then(resolve, reject)
          .finally(() => {
            this.active--;
            this.pump();
          });
      });
      this.pump();
    });
  }

  private pump(): void {
    if (this.timer) return;
    while (this.queue.length > 0 && this.active < this.maxConcurrent) {
      const now = Date.now();
      const startAt = Math.max(this.nextStartAt, this.pausedUntil);
      if (startAt > now) {
        this.timer = setTimeout(() => {
          this.timer = null;
          this.pump();
        }, startAt - now);
        return;
      }
      this.nextStartAt = now + this.spacingMs;
      this.queue.shift()!();
    }
  }
}

/**
 * Fixed-window counter per key (for example a client IP): allow() is false once a key has used
 * its limit in the current window. In memory, per process.
 */
export class KeyedLimit {
  private readonly hits = new Map<string, { start: number; n: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  allow(key: string): boolean {
    const t = this.now();
    const h = this.hits.get(key);
    if (!h || t - h.start >= this.windowMs) {
      // Drop stale keys now and then so the map cannot grow without bound.
      if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (t - v.start >= this.windowMs) this.hits.delete(k);
      this.hits.set(key, { start: t, n: 1 });
      return true;
    }
    h.n++;
    return h.n <= this.limit;
  }
}

export interface RetryOptions {
  retries: number;
  baseDelayMs: number;
  maxDelayMs?: number;
  /** Return a delay in ms to retry, or null to give up. */
  shouldRetry: (err: unknown, attempt: number) => number | null | undefined;
}

/** Exponential backoff with jitter: base * 2^attempt, capped, unless shouldRetry supplies a delay. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= opts.retries) throw err;
      const hinted = opts.shouldRetry(err, attempt);
      if (hinted === null) throw err;
      const backoff = Math.min(opts.maxDelayMs ?? 30_000, opts.baseDelayMs * 2 ** attempt);
      const delay = hinted ?? backoff * (0.75 + Math.random() * 0.5);
      await sleep(delay);
    }
  }
}
