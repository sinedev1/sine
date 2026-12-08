# Submission text

Text for the two submissions. The Solana Foundation section is current as of 7 Dec; the Long Tail section is revised after that one is in. Fill the blanks marked TODO before sending.

- Repo: https://github.com/sinedev1/sine
- Video (3 minutes or less): https://drive.google.com/file/d/1FX44o30mKQPLLpVCglOXqkIvltqmbgfJ/view?usp=sharing
- Technical video (how the agent layer works, about 7 minutes): https://drive.google.com/file/d/1AsB9CRnC5e5oaE8mzmHxyZ_oKX26WtEJ/view?usp=sharing
- Live backend: https://backend-production-2f31927d.up.railway.app (`/health`, API docs at `/docs`)
- Live demo (browser, practice account, no wallet needed): https://web-demo-production-a47a05e3.up.railway.app
- App: Expo, opened on a phone with Expo Go (`app/README.md`). Live Phoenix trading needs the phone app with Phantom.

## One line

sine is a mobile perp trading app on Solana where you write your plan, and an always-on agent watches the position against it and tells you when your own lines are hit.

Tagline: Trade with understanding.

## The problem

Most people who lose money on perps do not lose it to bad ideas. They lose it by dropping their own plan: closing early on a normal dip, holding past the point they said they would leave, adding leverage after a loss. Trading apps show price and profit every second, which makes this worse. The data that would help (funding, positioning, how unusual a move is, their own track record) is public or theirs already, but scattered and hard to read on a phone.

## What sine does

1. **Before the trade:** you see what the order would mean at a few price moves, how far it sits from liquidation, and any rules you set for yourself.
2. **The plan:** you write why you are in it and what would prove you wrong, in your own words, or tag the trade with one of your playbooks. The agent turns that into lines it can watch.
3. **While you hold:** the agent stays quiet while the market does normal things. It sends one or two sentences when a line is hit, when the position nears liquidation, or when a move is unusual for that coin ("a 7% day happens about once every 9 days for SOL"). You can add your own watches in plain words. When you open the app, a short brief says what changed, or that nothing did.
4. **When you close:** your plan beside what happened, then a debrief and a replay of the trade over the chart.
5. **Over time:** "How you trade" shows figures and patterns from your own closed trades, each with its sample size.
6. **Ask:** a chat grounded in live market data and your own record. It runs calculators as cards (compare leverage, partial close, funding cost, stress test), and you can read and remove everything it remembers about you.

Three rules hold everywhere:

- **The trader makes every trade.** The agent has no tool that builds, signs or sends a transaction, and it never blocks one.
- **Code computes every number; the model only explains.** Nothing on a card comes from the model.
- **It knows when to say nothing.** No scores, no predictions, no buy or sell advice.

## Solana Foundation: Perps and Prediction Markets

- **Live venue:** Phoenix perps on Solana mainnet. Orders, closes, deposits and registration are built as unsigned transactions; the trader's wallet (Phantom) signs and sends each one from the phone. The backend holds no keys and has no code path that sends a transaction.
- **Why Solana:** a phone-first perp app needs transactions that cost a fraction of a cent and settle in about a second, a wallet that signs from the phone, and an onchain venue where the trader keeps custody.
- **Works end to end:** sign in with a wallet, browse 20 markets, preview and open a position, write a plan, get an alert, close with a check-in, read the debrief. A practice account with $10,000 runs the same flow with no funds.
- **Who it is for:** people who trade perps from their phone and know their problem is discipline, not ideas.
- **Viability:** the agent's cost is bounded (a daily dollar budget, short model calls only on real events and on chat, and most features make no model call at all). The agent is the paid part: a subscription for always-on watching, with trading itself free.

### Known limits

- The public backend runs the practice account. Live Phoenix trading runs when the backend is started with the Phoenix adapter and is demonstrated in the video with a small real balance.
- Withdrawals are made in Phoenix's own app; sine has deposits only.
- Alerts appear in the app. Push notifications to a locked phone are not built.
- Markets Phoenix does not list are practice only.
- The app runs through Expo Go; there is no store build yet.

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

Backend: TypeScript, Hono, Postgres, deployed on Railway. Agent: Claude (a fast model for alerts and drafts, a mid model for the chat, the strongest for the close check-in), read-only tools, an advice guard and template fallbacks. App: Expo and React Native. Venue: Phoenix through the Rise SDK and `@solana/kit`.
