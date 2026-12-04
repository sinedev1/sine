/** Perp markets sine supports at launch. symbol is the API identifier; coingeckoId keys CoinGecko. */
export interface AssetDef {
  symbol: string;
  name: string;
  coingeckoId: string;
}

export const ASSETS: readonly AssetDef[] = [
  { symbol: 'SOL', name: 'Solana', coingeckoId: 'solana' },
  { symbol: 'BTC', name: 'Bitcoin', coingeckoId: 'bitcoin' },
  { symbol: 'ETH', name: 'Ethereum', coingeckoId: 'ethereum' },
];

export function findAsset(symbol: string): AssetDef | undefined {
  const s = symbol.toUpperCase().replace(/-PERP$/, '');
  return ASSETS.find((a) => a.symbol === s);
}

/** Lookback windows used for derived stats. */
export const DAILY_HISTORY_DAYS = 365; // daily points (auto granularity above 90 days)
export const HOURLY_HISTORY_DAYS = 90; // hourly points (auto granularity for 2-90 days)
