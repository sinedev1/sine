/** Perp markets sine supports at launch. symbol is the API identifier; coingeckoId keys CoinGecko. */
export interface AssetDef {
  symbol: string;
  name: string;
  coingeckoId: string;
  /**
   * DEX pool whose trades give the chart candles (CoinGecko onchain pool OHLCV, GeckoTerminal data).
   * Picked 4 Dec 2026 as the most active USDC pool with fresh indexing (about 10-30 s behind):
   * SOL and BTC on Solana Orca, ETH on Ethereum Uniswap v3. Base pools lagged about 3.5 minutes.
   */
  chartPool: { network: string; address: string; dex: string; pair: string };
}

export const ASSETS: readonly AssetDef[] = [
  {
    symbol: 'SOL',
    name: 'Solana',
    coingeckoId: 'solana',
    chartPool: { network: 'solana', address: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', dex: 'Orca', pair: 'SOL/USDC' },
  },
  {
    symbol: 'BTC',
    name: 'Bitcoin',
    coingeckoId: 'bitcoin',
    chartPool: { network: 'solana', address: 'HxA6SKW5qA4o12fjVgTpXdq2YnZ5Zv1s7SB4FFomsyLM', dex: 'Orca', pair: 'cbBTC/USDC' },
  },
  {
    symbol: 'ETH',
    name: 'Ethereum',
    coingeckoId: 'ethereum',
    chartPool: { network: 'eth', address: '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640', dex: 'Uniswap v3', pair: 'WETH/USDC 0.05%' },
  },
];

export function findAsset(symbol: string): AssetDef | undefined {
  const s = symbol.toUpperCase().replace(/-PERP$/, '');
  return ASSETS.find((a) => a.symbol === s);
}

/** Lookback windows used for derived stats. */
export const DAILY_HISTORY_DAYS = 365; // daily points (auto granularity above 90 days)
export const HOURLY_HISTORY_DAYS = 90; // hourly points (auto granularity for 2-90 days)
