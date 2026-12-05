/** Perp markets sine supports. symbol is the API identifier; coingeckoId keys CoinGecko. */
export interface AssetDef {
  symbol: string;
  name: string;
  coingeckoId: string;
  /**
   * DEX pool whose trades give the chart candles (CoinGecko onchain pool OHLCV, GeckoTerminal data).
   * Picked 4-5 Dec 2026 from the live API: the deepest USDC/USDT pool that trades in nearly every
   * minute. Where no stablecoin pool had real depth (DOGE, LINK, PYTH, BONK, WIF, JTO, FARTCOIN)
   * the deepest active pool against SOL, JitoSOL, WETH or BTCB is used; CoinGecko prices it in USD.
   * token 'quote' means the market's coin is the pool's quote token (candles are asked for it).
   */
  chartPool: { network: string; address: string; dex: string; pair: string; token?: 'quote' };
}

const pool = (network: string, address: string, dex: string, pair: string, token?: 'quote') =>
  token ? { network, address, dex, pair, token } : { network, address, dex, pair };

export const ASSETS: readonly AssetDef[] = [
  // Majors
  { symbol: 'SOL', name: 'Solana', coingeckoId: 'solana', chartPool: pool('solana', 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', 'Orca', 'SOL/USDC') },
  { symbol: 'BTC', name: 'Bitcoin', coingeckoId: 'bitcoin', chartPool: pool('solana', 'HxA6SKW5qA4o12fjVgTpXdq2YnZ5Zv1s7SB4FFomsyLM', 'Orca', 'cbBTC/USDC') },
  { symbol: 'ETH', name: 'Ethereum', coingeckoId: 'ethereum', chartPool: pool('eth', '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640', 'Uniswap v3', 'WETH/USDC 0.05%') },
  {
    symbol: 'XRP',
    name: 'XRP',
    coingeckoId: 'ripple',
    chartPool: pool('xrpl', '5553444300000000000000000000000000000000.rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE_XRP', 'XRPL DEX (First Ledger)', 'XRP/USDC', 'quote'),
  },
  { symbol: 'BNB', name: 'BNB', coingeckoId: 'binancecoin', chartPool: pool('bsc', '0x172fcd41e0913e95784454622d1c3724f546f849', 'PancakeSwap v3', 'WBNB/USDT 0.01%', 'quote') },
  { symbol: 'HYPE', name: 'Hyperliquid', coingeckoId: 'hyperliquid', chartPool: pool('hyperevm', '0x6c9a33e3b592c0d65b3ba59355d5be0d38259285', 'Project X', 'WHYPE/USDC 0.05%', 'quote') },
  { symbol: 'DOGE', name: 'Dogecoin', coingeckoId: 'dogecoin', chartPool: pool('bsc', '0x353d328efbef48b79a570cbc2fde20f40e9f2063', 'PancakeSwap v3', 'DOGE (BNB Chain)/BTCB 0.05%') },
  { symbol: 'LINK', name: 'Chainlink', coingeckoId: 'chainlink', chartPool: pool('arbitrum', '0x91308bc9ce8ca2db82aa30c65619856cc939d907', 'Uniswap v3', 'LINK/WETH 0.05%') },
  { symbol: 'AVAX', name: 'Avalanche', coingeckoId: 'avalanche-2', chartPool: pool('avax', '0xf01449c0ba930b6e2caca3def3ccbd7a3e589534', 'Pharaoh v3', 'WAVAX/USDC 0.09%') },
  { symbol: 'SUI', name: 'Sui', coingeckoId: 'sui', chartPool: pool('sui-network', '0x455cf8d2ac91e7cb883f515874af750ed3cd18195c970b7a2d46235ac2b0c388', 'Momentum', 'SUI/USDC') },
  // Solana tokens
  { symbol: 'JUP', name: 'Jupiter', coingeckoId: 'jupiter-exchange-solana', chartPool: pool('solana', 'HfgjZDmexhFVD28Vkb1NbQwWeXP3uDcVTLPjSGHmRHhL', 'Meteora', 'JUP/USDC') },
  { symbol: 'TRUMP', name: 'Official Trump', coingeckoId: 'official-trump', chartPool: pool('solana', '3C5YE97HADPDxZehYq9Cis8AXr9aNyrUsczKzE1nDbW9', 'Meteora', 'TRUMP/USDC') },
  { symbol: 'PENGU', name: 'Pudgy Penguins', coingeckoId: 'pudgy-penguins', chartPool: pool('solana', '2866MvCKPGz9LdnPcmPueoV3mA2Ac1ceEQ8Xqb9VNefu', 'HumidiFi', 'PENGU/USDC') },
  { symbol: 'RAY', name: 'Raydium', coingeckoId: 'raydium', chartPool: pool('solana', '6UmmUiYoBjSrhakAobJw8BvkmJtDVxaeBtbt7rxWo1mg', 'Raydium', 'RAY/USDC') },
  { symbol: 'PYTH', name: 'Pyth Network', coingeckoId: 'pyth-network', chartPool: pool('solana', '9n3dSLrERZQp95dHXywft7xV8D8xnGFLaUHtEhQVaXaC', 'Raydium CLMM', 'PYTH/SOL 0.25%') },
  { symbol: 'BONK', name: 'Bonk', coingeckoId: 'bonk', chartPool: pool('solana', '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9', 'Orca', 'BONK/SOL') },
  { symbol: 'WIF', name: 'dogwifhat', coingeckoId: 'dogwifcoin', chartPool: pool('solana', 'EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx', 'Raydium', 'WIF/SOL') },
  { symbol: 'JTO', name: 'Jito', coingeckoId: 'jito-governance-token', chartPool: pool('solana', 'G2FiE1yn9N9ZJx5e1E2LxxMnHvb1H3hCuHLPfKJ98smA', 'Orca', 'JTO/JitoSOL') },
  { symbol: 'FARTCOIN', name: 'Fartcoin', coingeckoId: 'fartcoin', chartPool: pool('solana', 'Bzc9NZfMqkXR6fz1DBph7BDf9BroyEf6pnzESP7v5iiw', 'Raydium', 'FARTCOIN/SOL') },
  { symbol: 'POPCAT', name: 'Popcat', coingeckoId: 'popcat', chartPool: pool('solana', 'HBS7a3br8GMMWuqVa7VB3SMFa7xVi1tSFdoF5w4ZZ3kS', 'Raydium', 'POPCAT/USDC') },
];

export function findAsset(symbol: string): AssetDef | undefined {
  const s = symbol.toUpperCase().replace(/-PERP$/, '');
  return ASSETS.find((a) => a.symbol === s);
}

/** Lookback windows used for derived stats. */
export const DAILY_HISTORY_DAYS = 365; // daily points (auto granularity above 90 days)
export const HOURLY_HISTORY_DAYS = 90; // hourly points (auto granularity for 2-90 days)
