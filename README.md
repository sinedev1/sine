# sine

sine is a mobile perp trading app on Solana built on trading psychology. It uses behavioral science and AI to help traders stay consistent with their own strategy. An always-on market agent watches the market so the trader doesn't have to. It stays quiet during normal volatility, speaks up when one of the trader's own invalidation conditions is hit or liquidation risk climbs, and shows moves against the asset's own history ("a 7% daily move happens about once every 9 days for this asset").

The user makes every trade. The agent only informs: it never places, closes or changes a position, never blocks a trade, and gives no buy or sell recommendations. sine does not claim to improve returns.

This repo holds the backend service (`backend/`) and the mobile app (`app/`).

## Run the backend

Requires Node 20 or later.

```sh
cd backend
npm install
npm run dev          # http://localhost:8787, API docs at /docs
```

- **Live data:** put `COINGECKO_API_KEY` in a root `.env` (see `.env.example`). Pro and Demo keys are both detected automatically.
- **Offline:** with no key, or with `OFFLINE=1 npm run dev`, CoinGecko responses are served from recorded fixtures in `backend/fixtures/coingecko`. No network or keys needed.
- **Database:** embedded PGlite (Postgres in WebAssembly) in `backend/.data/` by default. Set `DATABASE_URL` to use any Postgres, such as Supabase. Migrations run on startup (`npm run migrate` runs them on their own).
- **Tests:** `npm test` runs fully offline from fixtures.
- **Fixtures:** `npm run fixtures:record` re-records them with your key. The key is sent only as a header and is never written to disk.

Endpoints so far: `GET /health`, `GET /markets`, `GET /markets/:symbol`, `GET /markets/:symbol/stats`. The OpenAPI spec is at `/openapi.json` (also committed as `backend/openapi.json`).

## Architecture

There is one TypeScript service (Hono, zod-openapi) with five modules in `backend/src/`:

| Module | Responsibility | State |
| - | - | - |
| `market` | CoinGecko client, caching, rate limiting, derived volatility, move and funding stats | Built |
| `api` | REST endpoints and the OpenAPI spec | Market and health routes built |
| `jobs` | Scheduler; records funding and open-interest snapshots | Snapshot job built |
| `perps` | `PerpAdapter` interface, paper adapter, live Solana adapter | Interface only |
| `agent` | Trigger engine, LLM messages, memory | Types only |

## How CoinGecko API is used

CoinGecko is sine's only source of market data. All calls go through one typed module, `backend/src/market/coingecko/client.ts`. That module caches each endpoint for its documented update interval, queues requests under the plan's rate limit, backs off on 429 and 5xx errors, and puts paid-plan endpoints behind capability flags with a fallback.

| Endpoint | Cache | Used for |
| - | - | - |
| `GET /simple/price` | 20 s (Pro), 60 s (Demo) | Current price, 24h change and volume for each market. The 24h move is then placed in the asset's own move distribution. |
| `GET /derivatives` (`contract_type=perpetual`, by open interest) | 30 s | Per-venue perp tickers: funding rate, open interest, basis and spread. Gives the cross-venue funding range and the top venues list. It is also the Demo-plan fallback for aggregate funding and open interest. |
| `GET /derivatives/underlyings` (paid) | 30 s | Open-interest-weighted funding, total open interest, and 1h and 24h open-interest change per asset. These drive the open-interest change flags and the funding history sine records. |
| `GET /coins/{id}/market_chart?days=365` | 30 s | Daily closes for 7, 30, 90 and 365-day realized volatility, the daily move distribution ("once every N days"), max drawdown and typical recovery time. |
| `GET /coins/{id}/market_chart?days=90` | 30 s | Hourly prices for the hourly move distribution and finer drawdowns over 7, 30 and 90 days. |
| `GET /key` (Pro), `GET /ping` | none | Plan detection at startup (Pro or Demo, rate limit). |

Derived stats are stored in the `market_stats` table and recomputed every 15 minutes. CoinGecko has no funding-rate history endpoint, so in live mode sine records funding and open interest every 5 minutes (`market_snapshots`) and ranks current funding against that history. Until 24 samples exist, the API says so plainly instead of returning a percentile.

Planned for later milestones: `/news` and `/insights` for "what changed" context in check-ins, `/onchain/...` token and pool endpoints for long-tail Solana tokens, `/onchain/wallets/{address}/balances` for the spot portfolio view, and WebSocket price streams for real-time triggers.

Attribution: every market response includes a `source` block (provider, "Market data provided by CoinGecko", link) for the app to display. Data provided by [CoinGecko](https://www.coingecko.com).

## Project docs

- `STATUS.md`: what works, what is stubbed, what is next
- `DECISIONS.md`: choices made while building, one line of reasoning each
- `REQUESTS.md`: keys, access and confirmations needed
