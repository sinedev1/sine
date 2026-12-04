/** Display rules per market. Prices come from the API; this is only how to show them. */

export type MarketMeta = {
  symbol: string;
  /** decimals for prices */
  decimals: number;
  /** decimals for sizes in the asset */
  sizeDecimals: number;
};

// From the design language's data display rules.
const META: Record<string, MarketMeta> = {
  BTC: { symbol: "BTC", decimals: 2, sizeDecimals: 4 },
  ETH: { symbol: "ETH", decimals: 2, sizeDecimals: 3 },
  SOL: { symbol: "SOL", decimals: 2, sizeDecimals: 2 },
  XRP: { symbol: "XRP", decimals: 4, sizeDecimals: 0 },
  LINK: { symbol: "LINK", decimals: 3, sizeDecimals: 1 },
  AVAX: { symbol: "AVAX", decimals: 2, sizeDecimals: 1 },
};

export function marketMeta(symbol: string): MarketMeta {
  return META[symbol] ?? { symbol, decimals: 2, sizeDecimals: 2 };
}

/** How a market is named on screen: its symbol, "SOL". */
export const waveName = (symbol: string) => symbol;

/** The market opened when the app starts: sine is a Solana app. */
export const DEFAULT_MARKET = "SOL";
