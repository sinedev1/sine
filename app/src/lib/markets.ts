/**
 * Market display rules. Every market comes from GET /markets; nothing here is
 * keyed by symbol. Prices are set from their own size (significant digits
 * below a dollar), so a market at $0.00001 and one at $100,000 both read well.
 */

/** How a market is named on screen: its symbol, "SOL". */
export const waveName = (symbol: string) => symbol;

/* ---------- the last known price and image per market ---------- */

// A market's prices (axis, entry, liquidation) share one number of decimals,
// taken from its last known price, so a chart's labels do not jump in width.
const refPrice = new Map<string, number>();
const images = new Map<string, string>();

type Remembered = { symbol: string; price_usd?: number | null; price?: { usd: number | null } };

/** Called by the market hooks with every answer from /markets and /markets/:symbol. */
export function rememberMarket(m: Remembered) {
  const p = m.price_usd ?? m.price?.usd ?? null;
  if (p !== null && Number.isFinite(p) && p > 0) refPrice.set(m.symbol, p);
  const img = marketImage(m);
  if (img) images.set(m.symbol.toUpperCase(), img);
}

export const knownPrice = (symbol: string): number | null => refPrice.get(symbol) ?? null;
export const knownImage = (symbol: string): string | null => images.get(symbol.toUpperCase()) ?? null;

/** Decimals for a price of this size: 2 from $100 up, more below; 4 significant digits under $1, at most 10 decimals. */
export function priceDecimals(v: number): number {
  const a = Math.abs(v);
  if (!Number.isFinite(a) || a === 0) return 2;
  if (a >= 10) return 2;
  if (a >= 1) return 3;
  return Math.min(10, Math.ceil(-Math.log10(a)) + 3);
}

/** Decimals for a size in the asset: whole units for cheap coins, more for dear ones. */
export function sizeDecimals(price: number | null): number {
  if (price === null || !(price > 0)) return 2;
  if (price >= 10_000) return 4;
  if (price >= 1_000) return 3;
  if (price >= 10) return 2;
  if (price >= 0.1) return 1;
  return 0;
}

/* ---------- fields the backend is adding (read defensively) ---------- */

/** Market facts from CoinGecko, on the list item and the detail. Every number may be null. */
export type MarketFacts = {
  market_cap_usd?: number | null;
  market_cap_rank?: number | null;
  volume_24h_usd?: number | null;
  high_24h_usd?: number | null;
  low_24h_usd?: number | null;
  ath_usd?: number | null;
  ath_change_pct?: number | null;
  circulating_supply?: number | null;
  fully_diluted_valuation_usd?: number | null;
};

/** `facts` on a market, or an empty object until the backend ships it. */
export function marketFacts(m: unknown): MarketFacts {
  const f = (m as { facts?: MarketFacts | null } | null)?.facts;
  return f && typeof f === "object" ? f : {};
}

/** A finite number, or null: a figure that is missing is left out, never shown as 0 or NaN. */
export const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The one place that decides "practice only": a market the live venue cannot
 * trade. Reads the boolean `live_tradable` on the list item or the detail;
 * when the field is missing the market counts as tradable.
 */
export function isPracticeOnly(m: unknown): boolean {
  return (m as { live_tradable?: unknown } | null)?.live_tradable === false;
}

/** An image URL for the market's logo when the payload carries one (`image_url`, or `image`). */
export function marketImage(m: unknown): string | null {
  const o = m as { image_url?: unknown; image?: unknown; facts?: { image_url?: unknown } | null } | null;
  const v = o?.image_url ?? o?.image ?? o?.facts?.image_url;
  return typeof v === "string" && /^https:\/\//.test(v) ? v : null;
}
