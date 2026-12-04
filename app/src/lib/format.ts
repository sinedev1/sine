/** Number formatting, en-US. Every figure is set with tabular numerals (theme `num`). */
import { marketMeta } from "./markets";
import { t } from "../strings";

/** Hand-rolled grouping so Hermes and web agree exactly. */
function fixed(v: number, digits: number): string {
  const s = Math.abs(v).toFixed(digits);
  const [whole, frac] = s.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

/** $1,234.56 */
export const money = (v: number): string => `${v < 0 ? "-" : ""}$${fixed(v, 2)}`;

/** a market price with that market's decimals: $96,420.18 */
export const priceText = (symbol: string, v: number): string => `$${fixed(v, marketMeta(symbol).decimals)}`;

/** whole and fraction, for setting the cents smaller */
export const priceParts = (symbol: string, v: number): { whole: string; fraction: string } => {
  const s = priceText(symbol, v);
  const i = s.indexOf(".");
  return i < 0 ? { whole: s, fraction: "" } : { whole: s.slice(0, i), fraction: s.slice(i) };
};

export const sizeText = (symbol: string, v: number): string => fixed(v, marketMeta(symbol).sizeDecimals);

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
