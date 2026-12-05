# Submission text

Draft text for the two submissions. Fill the three blanks marked TODO before sending.

- Repo: TODO (public GitHub link)
- Video (3 minutes or less): TODO
- Live backend: https://backend-production-2f31927d.up.railway.app (`/health`, API docs at `/docs`)
- App: Expo, opened on a phone with Expo Go (`app/README.md`). TODO: a build link if one is made.

## One line

sine is a mobile perp trading app on Solana with an agent that watches your positions against the plan you wrote, and tells you when your own lines are hit.

## The problem

Most people who lose money on perps do not lose it to bad ideas. They lose it by dropping their own plan: closing early on a normal dip, holding past the point they said they would leave, adding leverage after a loss. Trading apps show price and profit every second, which makes this worse.

## What sine does

1. You open a long or short and write why, in your own words, with the price that would prove you wrong.
2. The agent turns that into lines it can watch, and stays quiet while the market does normal things.
3. It sends one or two sentences when a line is hit, when the position nears liquidation, or when a move is unusual for that coin ("a 7% day happens about once every 9 days for SOL").
4. When you close, it shows your plan beside what happened. Over time you get a score for how often you followed your plan.
5. You can ask it anything about a market or your positions in a chat.

The trader makes every trade. The agent never places, closes or blocks a trade, and gives no buy or sell advice.

## Solana Foundation: Perps and Prediction Markets

- **Live venue:** Phoenix perps on Solana mainnet. Orders, closes, deposits and registration are built as unsigned transactions; the trader's wallet (Phantom) signs and sends each one. The backend holds no keys.
- **Why Solana:** a phone-first perp app needs transactions that cost a fraction of a cent and settle in about a second, a wallet that signs from the phone, and an onchain venue where the trader keeps custody.
- **Works end to end:** sign in with a wallet, browse 20 markets, open a position, write a plan, get an alert, close with a check-in, see the recap. A practice account with $10,000 runs the same flow with no funds.
- **Viability:** the agent's cost is bounded (a daily dollar budget, short model calls only on real events, templates as fallback). The agent is the paid part: a subscription for always-on watching, with trading itself free.

## Superteam Long Tail: Consumer Apps (CoinGecko)

**How Coingecko API is used.** CoinGecko is the source of sine's market data and of every number the agent quotes.

- `/coins/markets`: market cap, rank, 24h high and low, all-time high, supply and logos for all 20 markets, including long-tail Solana tokens (JUP, PYTH, BONK, WIF, JTO, RAY, PENGU, POPCAT, FARTCOIN, TRUMP).
- `/simple/price`: live price and 24h move.
- `/coins/{id}/market_chart`: a year of daily and 90 days of hourly prices. sine derives each coin's usual daily move, how rare today's move is, realized volatility and drawdowns. This is what lets the agent say a move is normal or unusual.
- `/derivatives` and `/derivatives/underlyings`: funding and open interest across perp venues, shown next to Phoenix's own funding.
- `/onchain/networks/{network}/pools/{pool}/ohlcv`: chart candles from DEX pools, from 1 minute to 1 day.

All calls go through one cached, rate-limited client (`backend/src/market/coingecko/client.ts`), with recorded fixtures so tests run offline. The README has the full table. Attribution ("Market data provided by CoinGecko") is in every market response and under the Markets list in the app.

**How Solana is used.** Wallet sign-in by signed message, Phoenix perp transactions on mainnet signed by the trader's wallet, live positions and funding read from Phoenix, and chart data from Solana DEX pools.

## Built during the hackathon

Everything. The first commit is 3 December 2026.

## Stack

Backend: TypeScript, Hono, Postgres, deployed on Railway. Agent: Claude (a fast model for alerts and chat, a stronger one for the close check-in), read-only tools, an advice guard and template fallbacks. App: Expo and React Native. Venue: Phoenix through the Rise SDK and `@solana/kit`.
