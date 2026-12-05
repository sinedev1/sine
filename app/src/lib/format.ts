/** Number formatting, en-US. Every figure is set with tabular numerals (theme `num`). */
import { knownPrice, priceDecimals, sizeDecimals } from "./markets";
import { t } from "../strings";

/** Hand-rolled grouping so Hermes and web agree exactly. */
function fixed(v: number, digits: number): string {
  const s = Math.abs(v).toFixed(digits);
  const [whole, frac] = s.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

/** A chart guide at a round price, with the decimals its step needs: $96,400, $0.185. */
export const tickText = (v: number, decimals: number): string => `${v < 0 ? "-" : ""}$${fixed(v, decimals)}`;

/** $1,234.56 */
export const money = (v: number): string => `${v < 0 ? "-" : ""}$${fixed(v, 2)}`;

/**
 * A market price: $96,420.18, $142.31, $2.1234, $0.5123, $0.00002345.
 * The decimals come from the market's last known price (so one market's
 * figures line up), or from the value itself when none is known yet.
 */
export const priceText = (symbol: string, v: number): string => `${v < 0 ? "-" : ""}$${fixed(v, priceDecimals(knownPrice(symbol) ?? v))}`;

const split = (s: string): { whole: string; fraction: string } => {
  const i = s.indexOf(".");
  return i < 0 ? { whole: s, fraction: "" } : { whole: s.slice(0, i), fraction: s.slice(i) };
};

/** whole and fraction of a price, for setting the fraction smaller; under $1 the digits that matter are the fraction, so it stays whole */
export const priceParts = (symbol: string, v: number): { whole: string; fraction: string } => {
  const p = priceText(symbol, v);
  return Math.abs(v) < 1 ? { whole: p, fraction: "" } : split(p);
};

/** whole and cents of a dollar amount */
export const moneyParts = (v: number): { whole: string; fraction: string } => split(money(v));

/** a size in the asset, with decimals that suit its price */
export const sizeText = (symbol: string, v: number): string => fixed(v, sizeDecimals(knownPrice(symbol)));

function compact(v: number, digitsSmall: number): string {
  const a = Math.abs(v);
  const unit = a >= 1e12 ? [1e12, "T"] : a >= 1e9 ? [1e9, "B"] : a >= 1e6 ? [1e6, "M"] : a >= 1e3 ? [1e3, "K"] : null;
  if (!unit) return fixed(a, digitsSmall);
  const x = a / (unit[0] as number);
  return `${x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)}${unit[1]}`;
}

/** a big dollar figure, abbreviated: $1.24B, $340M, $12.5K, $812.40 */
export const compactUsd = (v: number): string => `${v < 0 ? "-" : ""}$${compact(v, 2)}`;

/** a big count, abbreviated: 19.8M, 1.20T */
export const compactNum = (v: number): string => `${v < 0 ? "-" : ""}${compact(v, 0)}`;

/** 1.24% from a fraction (0.0124). No sign: direction is a word or an icon. */
export const pctText = (fraction: number, digits = 2): string => `${fixed(fraction * 100, digits)}%`;

/** 1.24% from a value already in percent (the API's *_pct fields). */
export const pctFromPct = (pct: number, digits = 2): string => `${fixed(pct, digits)}%`;

/** "Up $12.40" or "Down $3.10" */
export const pnlText = (v: number): string =>
  v >= 0 ? t("pos.pnlUp", { amount: money(v) }) : t("pos.pnlDown", { amount: money(Math.abs(v)) });

/** typed amount: "1,000.50" -> 1000.5; empty -> NaN */
export const parseAmount = (s: string): number => {
  if (s.trim() === "") return NaN;
  const v = Number(s.replace(/[$,\s]/g, ""));
  return Number.isFinite(v) ? v : NaN;
};

/** Keep what a person types in a money field to digits and one point, two decimals. */
export const cleanAmount = (s: string): string => {
  const only = s.replace(/[^0-9.]/g, "");
  const [whole, ...rest] = only.split(".");
  if (rest.length === 0) return whole;
  return `${whole}.${rest.join("").slice(0, 2)}`;
};
