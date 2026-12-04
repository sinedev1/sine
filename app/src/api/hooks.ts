/**
 * Small data hooks over the API client: load, poll, keep the last good data
 * when a refresh fails (so a dropped connection shows a calm note, not a blank screen).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { api, toFailure, type ApiFailure } from "./client";
import type { MarketDetail, MarketList } from "./types";

export type Remote<T> = {
  data: T | null;
  /** true only before the first answer */
  loading: boolean;
  /** the latest failure; data may still hold an older good answer */
  error: ApiFailure | null;
  refresh: () => void;
};

/**
 * Load now and every `everyMs` while the app is active. A new `key` reloads.
 * Keys are "family:variant": when only the variant changes (for example a
 * reveal), the old data stays on screen until the new answer arrives. A null
 * key stops polling and clears the data (signed out).
 */
export function usePolled<T>(key: string | null, load: () => Promise<T>, everyMs: number): Remote<T> {
  const [data, setData] = useState<T | null>(null);
  const lastKey = useRef<string | null>(null);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const seq = useRef(0);

  const run = useCallback(() => {
    const mine = ++seq.current;
    loadRef
      .current()
      .then((d) => {
        if (mine !== seq.current) return;
        setData(d);
        setError(null);
      })
      .catch((e) => {
        if (mine !== seq.current) return;
        setError(toFailure(e));
      })
      .finally(() => {
        if (mine === seq.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    const family = (k: string | null) => (k === null ? null : k.replace(/:[^:]*$/, ""));
    const sameFamily = key !== null && lastKey.current !== null && key.includes(":") && family(key) === family(lastKey.current);
    lastKey.current = key;
    if (key === null) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    if (!sameFamily) {
      setLoading(true);
      setData(null);
    }
    setError(null);
    run();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") run();
    }, everyMs);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") run();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
      seq.current++;
    };
  }, [key, everyMs, run]);

  return { data, loading, error, refresh: run };
}

/** GET /markets, every 20 seconds (the backend caches CoinGecko prices for 20 s). */
export const useMarkets = () => usePolled<MarketList>("markets", api.markets, 20_000);

/** GET /markets/:symbol, every 20 seconds. */
export const useMarket = (symbol: string | null) =>
  usePolled<MarketDetail>(symbol, () => api.market(symbol ?? ""), 20_000);

/** GET /portfolio (balance, equity, open positions), every 15 seconds while signed in. */
export const usePortfolio = (userId: string | null, reveal = false) =>
  usePolled(userId && `portfolio:${userId}:${reveal}`, () => api.portfolio(reveal), 15_000);

/** GET /positions?status=closed, every 60 seconds while signed in (refreshed after each close). */
export const useClosedPositions = (userId: string | null, reveal = false) =>
  usePolled(userId && `closed:${userId}:${reveal}`, () => api.positions("closed", reveal), 60_000);

/** GET /markets/:symbol/history for the stage's line, every 60 seconds. */
export const useHistory = (symbol: string, window: "15m" | "1h" | "1d") =>
  usePolled(`${symbol}:${window}`, () => api.history(symbol, window), 60_000);

/** 24 hour lines for the picker's sparklines, every 5 minutes. A market that fails is left out. */
export const useSparklines = (symbols: string[]) =>
  usePolled<Record<string, number[]>>(
    symbols.length ? `spark:${symbols.join(",")}` : null,
    async () => {
      const res = await Promise.allSettled(symbols.map((s) => api.history(s, "1d")));
      const out: Record<string, number[]> = {};
      res.forEach((r, i) => {
        if (r.status === "fulfilled" && r.value.points.length > 1) out[symbols[i]] = r.value.points.map((p) => p.price);
      });
      return out;
    },
    300_000,
  );
