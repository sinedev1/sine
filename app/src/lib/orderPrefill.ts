/**
 * Opening the order screen with figures already in it (the agent's "draft an
 * order" action). The route takes optional params `side` (long or short),
 * `leverage` (whole number) and `margin` (dollars); anything missing or
 * unreadable is left to the screen's usual defaults. Nothing is ever placed
 * from here: the trader still reviews and confirms.
 * Pure functions: covered by test/order-prefill.test.mjs.
 */
import { MAX_AMPLITUDE, MIN_AMPLITUDE, type Side } from "./trading";

/** The most the number pad can show: 9 digits with two decimals. */
export const MAX_PREFILL_MARGIN = 9_999_999.99;

export type OrderPrefill = { side: Side; leverage: number | null; margin: string | null };

const one = (v: unknown): string | null => (typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : null);

/** A leverage the slider can show: a whole number from 1 to 20 (the market's own cap is applied by the screen). */
export function clampLeverage(v: unknown): number | null {
  const x = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(x) || x <= 0) return null;
  return Math.max(MIN_AMPLITUDE, Math.min(MAX_AMPLITUDE, Math.round(x)));
}

/** A margin as the number pad would hold it ("250", "12.5"), or null. Two decimals at most, capped to what the pad shows. */
export function clampMargin(v: unknown): string | null {
  const x = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(x)) return null;
  const c = Math.floor(Math.min(x, MAX_PREFILL_MARGIN) * 100) / 100;
  if (c <= 0) return null;
  return c.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

/** Read the order route's params. Side defaults to long, as it always has. */
export function readOrderPrefill(p: { side?: unknown; leverage?: unknown; margin?: unknown }): OrderPrefill {
  const side = one(p.side);
  return {
    side: side === "short" || side === "trough" ? "trough" : "crest",
    leverage: clampLeverage(one(p.leverage)),
    margin: clampMargin(one(p.margin)),
  };
}

/** Route params for the order screen from a drafted order; only the figures that are there. */
export function draftOrderParams(a: { symbol: string; side: "long" | "short"; leverage: number | null; margin_usd: number | null }): Record<string, string> {
  const out: Record<string, string> = { symbol: a.symbol, side: a.side };
  const lev = clampLeverage(a.leverage);
  const margin = clampMargin(a.margin_usd);
  if (lev !== null) out.leverage = String(lev);
  if (margin !== null) out.margin = margin;
  return out;
}
