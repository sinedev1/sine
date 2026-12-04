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

Other commands: `npm run harness` replays the scripted price paths through the paper adapter and trigger engine and prints which triggers fired; `npm run phoenix:read -- <wallet>` runs the Phoenix read calls once (live, or `OFFLINE=1` from fixtures); `npm run fixtures:record:phoenix -- <wallet>` re-records the Phoenix fixtures.

Configuration beyond keys: `PERP_ADAPTER` (`paper` by default, or `phoenix`), `TRIGGER_INTERVAL_MS` (trigger engine period, default 60 s), `AUTH_DOMAIN` (shown in the sign-in message).

### API

The OpenAPI spec is at `/openapi.json` (Swagger UI at `/docs`, a copy committed as `backend/openapi.json`, regenerated with `npm run openapi`). Authenticated routes take `Authorization: Bearer <token>`.

| Area | Endpoints |
| - | - |
| System | `GET /health` |
| Markets | `GET /markets`, `GET /markets/:symbol`, `GET /markets/:symbol/stats` (CoinGecko context plus the venue's own funding in `venue`) |
| Auth | `POST /auth/nonce`, `POST /auth/verify`, `GET /auth/me`, `POST /auth/logout` |
| Trading | `POST /orders/quote`, `POST /orders/build`, `POST /positions/:id/close/build`, `POST /tx/confirm` |
| Portfolio | `GET /positions`, `GET /positions/:id`, `GET /portfolio` (plain view) |
| Thesis | `POST /positions/:id/thesis/draft`, `PUT /positions/:id/thesis`, `GET /positions/:id/thesis` |
| Settings | `GET /settings`, `PUT /settings` |
| Agent | `GET /triggers` (raw trigger engine output) |
| Venue | `GET /venue/account` (your wallet's real Phoenix account, read-only) |

Sign-in: `POST /auth/nonce {wallet}` returns a message; the wallet signs those exact bytes (ed25519 `signMessage`, not a transaction); `POST /auth/verify {wallet, nonce, signature}` (base58 or base64) returns a session token valid for 7 days. Every authenticated query runs as a restricted database role with the user's id set, so row-level security applies.

Paper trading: every new wallet gets a $10,000 play balance. `/orders/build` and `/close/build` return a transaction with `simulated: true` and `network: "paper"` whose payload starts `sine-paper-sim:`; it must not be signed or sent. `POST /tx/confirm {reference}` executes it at the current price with no chain call.

## Architecture

There is one TypeScript service (Hono, zod-openapi) with five modules in `backend/src/`:

| Module | Responsibility | State |
| - | - | - |
| `market` | CoinGecko client, caching, rate limiting, derived volatility, move and funding stats | Built |
| `api` | REST endpoints, wallet sign-in and the OpenAPI spec | Markets, auth, trading, portfolio, thesis, settings, triggers |
| `jobs` | Scheduler: funding and open-interest snapshots, trigger engine tick | Built |
| `perps` | `PerpAdapter` interface, paper adapter, Phoenix adapter | Paper built; Phoenix read-only |
| `agent` | Trigger engine (plain code), settings, thesis capture; LLM messages and memory later | Triggers and thesis built |

## How CoinGecko API is used

CoinGecko is sine's source of market data (prices, history, cross-venue funding and open interest). The live venue's own numbers (Phoenix funding, mark price, open interest) are shown next to it, labelled by source. All CoinGecko calls go through one typed module, `backend/src/market/coingecko/client.ts`. That module caches each endpoint for its documented update interval, queues requests under the plan's rate limit, backs off on 429 and 5xx errors, and puts paid-plan endpoints behind capability flags with a fallback.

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

## How the Phoenix API is used

Phoenix (Ellipsis Labs) is the live Solana perp venue. sine reads its public REST API (`https://perp-api.phoenix.trade`, no key) through `backend/src/perps/phoenix/client.ts`, with recorded fixtures in `backend/fixtures/phoenix` for offline mode and tests.

| Endpoint | Cache | Used for |
| - | - | - |
| `GET /v1/view/exchange/status` | 30 s | Exchange running state |
| `GET /v1/view/exchange/markets` | 5 min | Max leverage, fees, funding interval and lot sizes per market |
| `GET /v1/market/{symbol}/stats/latest` | 15 s | Mark price, open interest, current funding (hourly, 8h, annualized) |
| `GET /v1/funding/{symbol}/rates` | 10 min | 30 days of hourly funding, to rank current funding against the venue's own history |
| `GET /v1/trader/state/{wallet}` | 5 s | A wallet's positions, collateral, margin, liquidation prices and risk tier |

CoinGecko's per-ticker funding figure for Phoenix is a placeholder (see `docs/VENUE.md`), so venue funding always comes from Phoenix directly.

## Project docs

- `STATUS.md`: what works, what is stubbed, what is next
- `DECISIONS.md`: choices made while building, one line of reasoning each
- `REQUESTS.md`: keys, access and confirmations needed
