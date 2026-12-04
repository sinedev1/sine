/**
 * Small data hooks over the API client: load, poll, keep the last good data
 * when a refresh fails (so a dropped connection shows a calm note, not a blank screen).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { api, ApiRequestError, type ApiFailure } from "./client";
import type { MarketDetail, MarketList } from "./types";

export type Remote<T> = {
  data: T | null;
  /** true only before the first answer */
  loading: boolean;
  /** the latest failure; data may still hold an older good answer */
  error: ApiFailure | null;
  refresh: () => void;
};

const toFailure = (e: unknown): ApiFailure =>
  e instanceof ApiRequestError ? e.failure : { kind: "network", message: e instanceof Error ? e.message : String(e) };

function usePolled<T>(key: string | null, load: () => Promise<T>, everyMs: number): Remote<T> {
  const [data, setData] = useState<T | null>(null);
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
    if (key === null) return;
    setLoading(true);
    setData(null);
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
