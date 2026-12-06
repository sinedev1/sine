/**
 * Candles for the market chart: GET /markets/:symbol/candles?interval=…&limit=…
 *
 * The body (CandleSeries in the contract) is read here, in one place, by
 * `toCandles`: candles [{ t (ISO), t_unix (s), o, h, l, c, v }], oldest first,
 * from one DEX pool (`pool`). It also tolerates { time|ts|open_time, open,
 * high, low, close, volume } and `t` as epoch seconds or ms, should the shape
 * move. Rows that do not parse are dropped. Nothing is made up on the client.
 *
 * If the endpoint is missing (an older backend: 404 that is not unknown_market),
 * the hook reports `unavailable` and the screen draws the wave line from /history.
 */
import { api, errorCode, ApiRequestError } from "./client";
import type { CandlePool } from "./types";
import { usePolled } from "./hooks";
import { CANDLE_LIMIT_MAX, type IntervalId } from "../lib/chartView";

export type CandleInterval = IntervalId;
export const CANDLE_INTERVALS: { id: CandleInterval; label: string; spoken: string; history: "15m" | "1h" | "1d" }[] = [
  { id: "1m", label: "1m", spoken: "1 minute", history: "15m" },
  { id: "5m", label: "5m", spoken: "5 minutes", history: "15m" },
  { id: "15m", label: "15m", spoken: "15 minutes", history: "1h" },
  { id: "1h", label: "1h", spoken: "1 hour", history: "1h" },
  { id: "4h", label: "4h", spoken: "4 hours", history: "1d" },
  { id: "1d", label: "1d", spoken: "1 day", history: "1d" },
];
/**
 * How many candles to ask for: all the API serves (200). There is no paging
 * (no "before"), so the chart pans and zooms within these, and zooming out
 * further moves to a larger interval. The backend fetches and caches the full
 * 200 whatever the limit, so asking for all of them costs nothing extra.
 */
export const CANDLE_LIMIT = CANDLE_LIMIT_MAX;

/** t is epoch milliseconds. */
export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number | null };

const numOf = (x: unknown): number | null => {
  const n = typeof x === "string" ? Number(x) : typeof x === "number" ? x : NaN;
  return Number.isFinite(n) ? n : null;
};

const timeOf = (x: unknown): number | null => {
  if (typeof x === "string" && !/^\d+(\.\d+)?$/.test(x)) {
    const ms = Date.parse(x);
    return Number.isFinite(ms) ? ms : null;
  }
  const n = numOf(x);
  if (n === null) return null;
  return n < 1e12 ? n * 1000 : n; // seconds or milliseconds
};

export function toCandles(raw: unknown): Candle[] {
  const rows = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? ((raw as { candles?: unknown }).candles ?? []) : [];
  if (!Array.isArray(rows)) return [];
  const out: Candle[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    const t = timeOf(x.t_unix ?? x.t ?? x.time ?? x.ts ?? x.open_time ?? x.timestamp);
    const o = numOf(x.o ?? x.open);
    const h = numOf(x.h ?? x.high);
    const l = numOf(x.l ?? x.low);
    const c = numOf(x.c ?? x.close);
    if (t === null || o === null || h === null || l === null || c === null) continue;
    out.push({ t, o, h: Math.max(h, o, c), l: Math.min(l, o, c), c, v: numOf(x.v ?? x.volume) });
  }
  return out.sort((a, b) => a.t - b.t);
}

export type CandleData = {
  interval: CandleInterval;
  candles: Candle[];
  unavailable: boolean;
  /** the pool the candles come from, e.g. Orca SOL/USDC */
  pool: CandlePool | null;
  attribution: { text: string; url: string } | null;
  /** a plain note when candles are fewer than asked for or have gaps */
  note: string | null;
};

/** The endpoint is not there (yet): a 404 or 501 that is not about the market itself. */
export const isMissing = (e: unknown) => {
  if (!(e instanceof ApiRequestError)) return false;
  const f = e.failure;
  if (f.kind === "http") return (f.status === 404 || f.status === 501) && errorCode(e) !== "unknown_market";
  // a route the server does not know answers with a plain-text 404, which the client reports as a parse failure
  return f.kind === "parse" && /\((404|501)\)/.test(f.message);
};

/** Candles for one market and interval, polled (every 15 s for 1m and 5m, 30 s for 15m, 60 s otherwise). */
export const useCandles = (symbol: string, interval: CandleInterval) =>
  usePolled<CandleData>(
    `candles:${symbol}:${interval}`,
    async () => {
      try {
        const r = await api.candles(symbol, interval, CANDLE_LIMIT);
        const raw = r;
        return {
          interval,
          candles: toCandles(r),
          unavailable: false,
          pool: raw.pool ?? null,
          attribution: raw.source?.attribution ? { text: raw.source.attribution, url: raw.source.attribution_url ?? "https://www.coingecko.com" } : null,
          note: raw.note ?? null,
        };
      } catch (e) {
        if (isMissing(e)) return { interval, candles: [], unavailable: true, pool: null, attribution: null, note: null };
        throw e;
      }
    },
    interval === "1m" || interval === "5m" ? 15_000 : interval === "15m" ? 30_000 : 60_000,
  );

/** The interval chosen last, kept for this session. */
let lastInterval: CandleInterval = "15m";
export const rememberedInterval = () => lastInterval;
export const rememberInterval = (i: CandleInterval) => {
  lastInterval = i;
};
