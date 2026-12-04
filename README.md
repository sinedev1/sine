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

Agent commands: `npm run demo [-- <url>]` walks the whole paper flow against a running service (sign in, open, thesis, a replayed dip, the alert, numbers hidden, check-in, close, recap); `npm run eval` runs 18 scripted scenarios and checks the right triggers fire and no message uses advice language (from recorded model responses, no network; `-- --template` for templates only); `npm run llm:record -- --yes` is the only script that spends Claude API credit (capped, see below).

Other commands: `npm run harness` replays the scripted price paths through the paper adapter and trigger engine and prints which triggers fired; `npm run phoenix:read -- <wallet>` runs the Phoenix read calls once (live, or `OFFLINE=1` from fixtures); `npm run fixtures:record:phoenix -- <wallet>` re-records the Phoenix fixtures; `npm run phoenix:build-check -- [<registered wallet>]` builds unsigned Phoenix transactions live and simulates them read-only (it never signs or sends).

Configuration beyond keys: `PERP_ADAPTER` (`paper` by default, or `phoenix`), `PHOENIX_MAX_NOTIONAL_USD` (default 50), `PHOENIX_MAX_DEPOSIT_USD` (default 25), `PHOENIX_DEFAULT_SLIPPAGE_PCT` (worst-price limit on Phoenix market orders, default 1), `TRIGGER_INTERVAL_MS` (trigger engine period, default 60 s), `AUTH_DOMAIN` (shown in the sign-in message). Agent: `LLM_MODE` (`live` when `ANTHROPIC_API_KEY` is set and the service is online, else `off`; `fixture` replays `backend/fixtures/llm`), `LLM_MAX_REQUESTS` (hard cap of Claude API requests per process, default 40), `LLM_FAST_MODEL` / `LLM_STRONG_MODEL`, `DEMO_ENABLED` (the demo route: on outside production; `1` turns it on in production, paper adapter only), `CORS_ORIGINS`. Database: `DATABASE_SSL` (`auto` follows the URL's `sslmode`; `off`, `require`, `no-verify`), `DATABASE_POOL_MAX` (default 5).

### API

The OpenAPI spec is at `/openapi.json` (Swagger UI at `/docs`, a copy committed as `backend/openapi.json`, regenerated with `npm run openapi`). Authenticated routes take `Authorization: Bearer <token>`.

| Area | Endpoints |
| - | - |
| System | `GET /health` |
| Markets | `GET /markets`, `GET /markets/:symbol`, `GET /markets/:symbol/stats` (CoinGecko context plus the venue's own funding and next funding time in `venue`), `GET /markets/:symbol/history?window=15m\|1h\|1d`, `GET /markets/:symbol/candles?interval=1m\|5m\|15m\|1h\|4h\|1d&limit=N` |
| Auth | `POST /auth/nonce`, `POST /auth/verify`, `GET /auth/me`, `POST /auth/logout` |
| Trading | `POST /orders/quote`, `POST /orders/build`, `POST /positions/:id/close/build`, `POST /tx/confirm` |
| Portfolio | `GET /positions`, `GET /positions/:id`, `GET /portfolio` (with `reframed`: horizon P&L, moves against typical volatility, liquidation distance, long-term group, risk block). All take `?reveal=true` to show numbers hidden by `hide_pnl` |
| Thesis | `POST /positions/:id/thesis/draft`, `PUT /positions/:id/thesis`, `GET /positions/:id/thesis` |
| Settings | `GET /settings`, `PUT /settings` |
| Agent | `GET /agent/feed`, `POST /agent/messages/:id/dismiss`, `GET /positions/:id/close/checkin`, `GET /digests`, `GET /digests/latest`, `POST /digests`, `GET /triggers` (raw trigger engine output), `POST /demo/scenario` (dev only, paper only) |
| Venue | `GET /venue/account` (your wallet's real Phoenix account), `POST /venue/deposit/build`, `POST /venue/register/build`, `GET /venue/tx/:signature` |

Sign-in: `POST /auth/nonce {wallet}` returns a message; the wallet signs those exact bytes (ed25519 `signMessage`, not a transaction); `POST /auth/verify {wallet, nonce, signature}` (base58 or base64) returns a session token valid for 7 days. Every authenticated query runs as a restricted database role with the user's id set, so row-level security applies.

Paper trading: every new wallet gets a $10,000 play balance. `/orders/build` and `/close/build` return a transaction with `simulated: true` and `network: "paper"` whose payload starts `sine-paper-sim:`; it must not be signed or sent. `POST /tx/confirm {reference}` executes it at the current price with no chain call.

Phoenix (`PERP_ADAPTER=phoenix`; needs `HELIUS_RPC_URL`; off when offline): `/orders/build` and `/positions/:id/close/build` (ids like `phoenix:0:SOL`) return an **unsigned Solana mainnet transaction** with `simulated: false`, the wallet as fee payer and only signer, a description with the amounts, and a read-only simulation. Orders go to the wallet's Phoenix cross-margin account; closes are reduce-only. Sizes are rounded down to the market's lot and capped. The wallet signs and sends it, then `POST /tx/confirm {reference, signature}` reads that transaction from chain and records the decision. The transaction must be paid by the signed-in wallet and contain the Phoenix instruction sine built. `status` stays `pending` until it is confirmed. Deposits (`/venue/deposit/build`) work the same way; check them with `GET /venue/tx/:signature`. Registration (`/venue/register/build`) is Phoenix's no-referral onboarding: the wallet signs, then the client posts the signed transaction to the `submit_to` URL. Phoenix adds its onboarder signature there and sends it. The backend never signs or sends any transaction.

## Deployment

The backend runs on Railway: **https://backend-production-2f31927d.up.railway.app** (`/health`, API docs at `/docs`).

- Railway project `sine`: a `backend` service built from `backend/Dockerfile` (`backend/railway.json`: health check on `/health`, restart on failure) and a Railway Postgres database. Migrations run on startup.
- Service variables: `DATABASE_URL` is a reference to the Postgres service (`${{Postgres.DATABASE_URL}}`, private network, no TLS needed); `COINGECKO_API_KEY`, `HELIUS_RPC_URL` and `ANTHROPIC_API_KEY` are set from the root `.env`; `NODE_ENV=production`, `PORT=8787`, `PERP_ADAPTER=paper`, `DEMO_ENABLED=1` (keeps `POST /demo/scenario` for the demo; paper only).
- It is deployed from the local directory, not GitHub. To redeploy from the repo root:

```sh
railway up backend --path-as-root --service backend --detach   # build and deploy the current backend/
railway restart --service backend -y                            # restart without rebuilding
railway logs --service backend -n 100
```

- `backend/test/postgres.test.ts` runs the migrations and row-level security checks against a real Postgres when `TEST_DATABASE_URL` is set (skipped otherwise). The image includes the tests so it can run in place: `railway ssh --service backend`, then `TEST_DATABASE_URL=$DATABASE_URL NODE_ENV=test npx vitest run test/postgres.test.ts` (needs an SSH key registered with Railway).

## Architecture

There is one TypeScript service (Hono, zod-openapi) with five modules in `backend/src/`:

| Module | Responsibility | State |
| - | - | - |
| `market` | CoinGecko client, caching, rate limiting, derived volatility, move and funding stats | Built |
| `api` | REST endpoints, wallet sign-in and the OpenAPI spec | Markets, auth, trading, portfolio, thesis, settings, triggers |
| `jobs` | Scheduler: funding and open-interest snapshots, trigger engine tick | Built |
| `perps` | `PerpAdapter` interface, paper adapter, Phoenix adapter | Paper built; Phoenix reads and unsigned transaction building |
| `agent` | Trigger engine (plain code), settings, thesis capture, Claude-written alerts, close check-in, reframed portfolio, recaps, each with a template fallback | Built; agent chat and memory later |

## How the Claude API is used

The agent informs; the user makes every trade. It never blocks, delays, changes or places a trade, and it gives no advice or price predictions.

- **Fast model (`claude-haiku-5-5`):** alerts for notifying triggers, thesis drafting, on-demand recaps. **Strong model (`claude-opus-5-5`, effort low):** the close check-in only.
- **Tools offered (read only, no trading):** `get_price`, `get_history_stats`, `get_funding_and_oi`, `get_news` (stub), `get_position`, `get_thesis`, `get_user_memory`, `write_user_memory`. The facts are fetched through the same tools before the call, so every message stores its evidence (trigger snapshot, tool calls and results, model, tokens).
- **Every feature has a deterministic template** used with no key, offline, on error, on timeout, past the request cap, or when the output fails the advice guard (`src/agent/guard.ts`) or carries a P&L figure. The check-in returns within 1.8 s (template if the model is slower) and the model's text replaces it when it arrives.
- **Cost guards:** model calls only for notifying triggers (max 10 per user per day) and user requests; scheduled recaps are template only; `LLM_MAX_REQUESTS` per process; capped `max_tokens`; `maxRetries: 0`. Usage is logged per call and stored in `llm_calls`. Tests and `npm run eval` never call the API.

## How CoinGecko API is used

CoinGecko is sine's source of market data (prices, history, cross-venue funding and open interest). The live venue's own numbers (Phoenix funding, mark price, open interest) are shown next to it, labelled by source. All CoinGecko calls go through one typed module, `backend/src/market/coingecko/client.ts`. That module caches each endpoint for its documented update interval, queues requests under the plan's rate limit, backs off on 429 and 5xx errors, and puts paid-plan endpoints behind capability flags with a fallback.

| Endpoint | Cache | Used for |
| - | - | - |
| `GET /simple/price` | 20 s (Pro), 60 s (Demo) | Current price, 24h change and volume for each market. The 24h move is then placed in the asset's own move distribution. |
| `GET /derivatives` (`contract_type=perpetual`, by open interest) | 30 s | Per-venue perp tickers: funding rate, open interest, basis and spread. Gives the cross-venue funding range and the top venues list. It is also the Demo-plan fallback for aggregate funding and open interest. |
| `GET /derivatives/underlyings` (paid) | 30 s | Open-interest-weighted funding, total open interest, and 1h and 24h open-interest change per asset. These drive the open-interest change flags and the funding history sine records. |
| `GET /coins/{id}/market_chart?days=365` | 30 s | Daily closes for 7, 30, 90 and 365-day realized volatility, the daily move distribution ("once every N days"), max drawdown and typical recovery time. |
| `GET /coins/{id}/market_chart?days=90` | 30 s | Hourly prices for the hourly move distribution and finer drawdowns over 7, 30 and 90 days. |
| `GET /onchain/networks/{network}/pools/{pool}/ohlcv/{minute\|hour\|day}` | 15 s (1m) to 10 min (1d) | Chart candles for all six intervals from one deep USDC pool per market (SOL/USDC and cbBTC/USDC on Orca, WETH/USDC on Uniswap v3; set in `market/assets.ts`). 200 candles per call, shared by every `limit`. |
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
| `GET /v1/trader/state/{wallet}` | 5 s | A wallet's positions, collateral, margin, liquidation prices, risk tier and whether it is registered |
| `GET /v1/exchange/snapshot` | SDK | Read by the Rise SDK (`@ellipsis-labs/rise`, pinned 0.12.1) for market accounts and lot sizes when building instructions |
| `POST /v1/exchange/build-register-ixs` | none | Registration instructions for a new wallet (a builder; submits nothing) |

Transactions are built with the Rise SDK (market order, reduce-only close, USDC deposit) and `@solana/kit`, with a compute-unit limit and a small priority fee. The Solana RPC (`HELIUS_RPC_URL`) is used only for three things: a recent blockhash, `simulateTransaction` with signature verification off, and reading back signatures the wallet reports. There is no code path that sends a transaction.

CoinGecko's per-ticker funding figure for Phoenix is a placeholder (see `docs/VENUE.md`), so venue funding always comes from Phoenix directly.

## Project docs

- `STATUS.md`: what works, what is stubbed, what is next
- `DECISIONS.md`: choices made while building, one line of reasoning each
- `REQUESTS.md`: keys, access and confirmations needed
