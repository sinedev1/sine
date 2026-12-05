/**
 * Demo scenarios (POST /demo/scenario, dev only, paper adapter only). A price overlay on the live
 * (or offline) market feed lets the demo show a dip, an alert and a check-in on demand. The
 * overlay changes only what the paper adapter and the trigger engine see in this process; no
 * real market and no real position is touched.
 *
 * dip: replays the largest 24-hour drop in the recorded 90 days of SOL hourly prices (CoinGecko
 * fixture), scaled to the current price, so the move is a real one.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { MarketFeed, MarketPoint } from '../perps/feed.js';
import { FIXTURES_DIR } from '../services.js';

export const DEMO_SCENARIOS = ['dip', 'invalidation', 'near_liquidation', 'recover', 'reset'] as const;
export type DemoScenario = (typeof DEMO_SCENARIOS)[number];

interface Overlay {
  multiplier: number;
  change24hPct: number;
  scenario: DemoScenario;
  appliedAt: string;
  expiresAt: string;
}

/** An overlay clears itself after this long, so a forgotten demo cannot leave prices moved. */
export const DEMO_OVERLAY_TTL_MS = 10 * 60_000;

/** Wraps a MarketFeed; with no overlay it passes everything through unchanged. */
export class DemoOverlayFeed implements MarketFeed {
  private readonly overlays = new Map<string, Overlay>();

  constructor(
    private readonly base: MarketFeed,
    private readonly now: () => Date = () => new Date(),
  ) {}

  set(symbol: string, scenario: DemoScenario, multiplier: number, change24hPct: number) {
    const at = this.now();
    this.overlays.set(symbol, { multiplier, change24hPct, scenario, appliedAt: at.toISOString(), expiresAt: new Date(at.getTime() + DEMO_OVERLAY_TTL_MS).toISOString() });
  }

  /** The overlay for a market, or undefined once it has expired. */
  private live(symbol: string): Overlay | undefined {
    const o = this.overlays.get(symbol);
    if (o && o.expiresAt <= this.now().toISOString()) {
      this.overlays.delete(symbol);
      return undefined;
    }
    return o;
  }

  /** The live overlay's multiplier and 24h change for a market, or undefined. */
  overlayFor(symbol: string): { multiplier: number; change24hPct: number } | undefined {
    const o = this.live(symbol);
    return o ? { multiplier: o.multiplier, change24hPct: o.change24hPct } : undefined;
  }

  /** Price multiplier in force for a market (1 when none). */
  multiplier(symbol: string): number {
    return this.live(symbol)?.multiplier ?? 1;
  }

  clear(symbol?: string) {
    if (symbol) this.overlays.delete(symbol);
    else this.overlays.clear();
  }

  active(): Record<string, Overlay> {
    for (const s of [...this.overlays.keys()]) this.live(s);
    return Object.fromEntries(this.overlays);
  }

  async basePrice(symbol: string) {
    return this.base.price(symbol);
  }

  async price(symbol: string): Promise<number> {
    const p = await this.base.price(symbol);
    const o = this.live(symbol);
    return o ? p * o.multiplier : p;
  }

  async point(symbol: string): Promise<MarketPoint> {
    const pt = await this.base.point(symbol);
    const o = this.live(symbol);
    if (!o) return pt;
    return { ...pt, price: pt.price * o.multiplier, change24hPct: o.change24hPct, at: this.now().toISOString() };
  }
}

/** The largest recorded 24h drop in the SOL hourly fixture, as a path of multipliers. */
export function recordedDip(): { changePct: number; from: string; to: string; path: number[] } {
  const prices = (
    JSON.parse(readFileSync(path.join(FIXTURES_DIR, 'coins_solana_market_chart__days-90_vs_currency-usd.json'), 'utf8')).body.prices as Array<[number, number]>
  ).slice(0, -1);
  let worst = 0;
  let at = 24;
  for (let i = 24; i < prices.length; i++) {
    const c = (prices[i]![1] - prices[i - 24]![1]) / prices[i - 24]![1];
    if (c < worst) {
      worst = c;
      at = i;
    }
  }
  const start = prices[at - 24]!;
  return {
    changePct: worst * 100,
    from: new Date(start[0]).toISOString(),
    to: new Date(prices[at]![0]).toISOString(),
    path: prices.slice(at - 24, at + 1).map((p) => Number((p[1] / start[1]).toFixed(5))),
  };
}
