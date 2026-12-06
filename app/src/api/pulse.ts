/**
 * The market's Pulse, polled: GET /markets/:symbol/pulse about every 30 s,
 * only while the market screen is focused and the app is active. The last
 * good answer stays on screen when a refresh fails or the screen comes back.
 *
 * The body is read by `toPulse` (pulseContent.ts). If the endpoint is missing
 * (an older backend: 404 or 501 that is not unknown_market) the hook reports
 * `unavailable` and the block does not render, as with candles.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useIsFocused } from "expo-router";
import { api } from "./client";
import { isMissing } from "./candles";
import { toPulse, type MarketPulse } from "./pulseContent";

export * from "./pulseContent";

export const PULSE_POLL_MS = 30_000;

export type PulseState = {
  data: MarketPulse | null;
  /** true until the first answer (or failure) for this market */
  loading: boolean;
  /** the endpoint is not served by this backend */
  unavailable: boolean;
};

export function usePulse(symbol: string): PulseState {
  const focused = useIsFocused();
  const [state, setState] = useState<PulseState & { symbol: string }>({ symbol, data: null, loading: true, unavailable: false });
  const seq = useRef(0);

  const load = useCallback(() => {
    const mine = ++seq.current;
    api
      .pulse(symbol)
      .then((raw) => {
        if (mine !== seq.current) return;
        setState({ symbol, data: toPulse(raw, symbol), loading: false, unavailable: false });
      })
      .catch((e) => {
        if (mine !== seq.current) return;
        // a missing endpoint hides the block; any other failure keeps the last good answer
        setState((st) => (isMissing(e) ? { symbol, data: null, loading: false, unavailable: true } : { ...st, symbol, loading: false }));
      });
  }, [symbol]);

  useEffect(() => {
    if (!focused) return;
    // answers that land after this screen loses focus or changes market are dropped
    const answers = seq;
    load();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") load();
    }, PULSE_POLL_MS);
    const sub = AppState.addEventListener("change", (st) => {
      if (st === "active") load();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
      answers.current++;
    };
  }, [focused, load]);

  // another market's answer never shows here
  if (state.symbol !== symbol) return { data: null, loading: true, unavailable: false };
  return state;
}
