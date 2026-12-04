/**
 * POST /orders/quote for the ticket, debounced. While a quote for the current
 * inputs is loading (or the call fails), `quote` is null and the ticket shows
 * its local estimate, marked as an estimate.
 */
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { OrderSide, Quote } from "../api/types";

const DEBOUNCE_MS = 350;

export type QuoteState = {
  quote: Quote | null;
  loading: boolean;
  /** the error from the last quote, for the ticket's error line (e.g. above_size_cap) */
  error: unknown;
};

export function useQuote(o: { market: string; side: OrderSide; collateral: number; leverage: number; enabled: boolean; refreshKey?: number }): QuoteState {
  const [state, setState] = useState<QuoteState & { key: string }>({ quote: null, loading: false, error: null, key: "" });
  const seq = useRef(0);
  const valid = o.enabled && Number.isFinite(o.collateral) && o.collateral > 0 && o.leverage > 0;
  const key = `${o.market}|${o.side}|${o.collateral}|${o.leverage}|${o.refreshKey ?? 0}`;

  useEffect(() => {
    const mine = ++seq.current;
    if (!valid) {
      setState({ quote: null, loading: false, error: null, key });
      return;
    }
    setState((s) => ({ ...s, loading: true }));
    const timer = setTimeout(() => {
      api
        .quote({ market: o.market, side: o.side, collateral_usd: o.collateral, leverage: o.leverage })
        .then((q) => mine === seq.current && setState({ quote: q, loading: false, error: null, key }))
        .catch((e) => mine === seq.current && setState({ quote: null, loading: false, error: e, key }));
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, valid]);

  // a quote for other inputs is never shown
  const current = state.key === key;
  return { quote: current ? state.quote : null, loading: valid && (!current || state.loading), error: current ? state.error : null };
}
