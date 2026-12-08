# sine

**Trade with understanding.** sine is a mobile perp trading app on Solana built on trading psychology. You write a plan when you open a position; an always-on agent watches the position against that plan, stays quiet while the market does normal things, and tells you in a sentence or two when one of your own lines is hit, when liquidation risk climbs, or when a move is unusual for that coin ("a 7% daily move happens about once every 9 days for this asset").

The user makes every trade. The agent only informs: it never places, closes or changes a position, never blocks a trade, and gives no buy or sell recommendations or price predictions. Every number it shows is computed in code from market data and the trader's own record; the model only writes the sentence around it. sine does not claim to improve returns.

**Try it:** https://web-demo-production-a47a05e3.up.railway.app runs the app in a browser with a practice account (best at phone width; no wallet needed). Live trading on Phoenix needs the phone app with Phantom.

This repo holds the backend service (`backend/`) and the mobile app (`app/`, Expo; see `app/README.md` to open it on a phone).

## What it does

**Trade**

- **Markets:** 20 perp markets (SOL, BTC, ETH, XRP, BNB, HYPE, DOGE, LINK, AVAX, SUI, JUP, TRUMP, PENGU, RAY, PYTH, BONK, WIF, JTO, FARTCOIN, POPCAT) with live price, candles, funding, open interest, volatility, market cap, all-time high, supply and the largest perp venues. Markets Phoenix does not list are marked practice only.
- **Long or short with leverage**, on Phoenix with the trader's own wallet (Phantom signs every transaction), or in a practice account with $10,000 that runs the same flow with no funds.
- **Before you confirm:** what the order would mean at a few price moves, how far it sits from liquidation, what it does to the account, and any rules you set for yourself.

**Plan**

- **A plan per position:** why you are in it and what would prove you wrong, in your own words. The agent turns the words into price lines and conditions it can watch. Nothing is saved until you confirm it.
- **Playbooks:** reusable plans you tag a trade with, and the results of your closed trades per playbook.
- **Challenge my plan:** the agent points out what the plan leaves open (no exit line, no time limit) and offers a draft. It does not judge the idea.

**While you hold**

- **Alerts** when a line in the plan is hit, a position nears liquidation, or a move is unusual for that coin. Otherwise the agent says nothing.
- **Watches:** ask in plain words ("tell me if SOL funding turns negative") and confirm the rule the agent drafted.
- **What changed:** a short brief when you open the app, and on each position what moved since you last looked. When nothing material changed, it says so.
- **Market read:** funding across venues, open interest, order book lean, trade flow, where the most profitable Hyperliquid accounts stand in that market, and a short list of markets where something measurably unusual is happening. Facts with their source, not advice.
- **Hide your numbers:** profit and loss can be hidden across the app, including from the agent's messages.

**When you close**

- **Close check-in:** your plan beside what happened, shown on the close sheet. It never holds the close back.
- **Debrief and replay:** the closed trade as a story of events, and the position drawn over the market's candles with its lines.

**Over time**

- **How you trade:** figures and patterns from your own closed trades (from 8 trades up), each with its sample size and period.
- **Weekly recap** of how trades went against their plans.

**Ask**

- **Chat** grounded in live market data and your own positions and history. It can run calculators as cards (compare leverage, close part of a position, funding cost over time, a stress test), set up a watch, or open an order for you to review. It cannot trade.
- **What sine remembers:** a screen listing every note the agent keeps about you, editable and removable.

## Why Solana

- A perp app for people on a phone needs fast, cheap transactions and a wallet that signs from the phone. A Phoenix order costs a fraction of a cent and lands in about a second, and Phantom's deeplinks sign it without leaving the phone.
- Phoenix is an onchain order book: the trader's collateral and positions sit in their own Phoenix account, not with sine. sine builds an unsigned transaction and the wallet signs and sends it. The backend holds no keys and cannot move funds.
- Sign-in is a signed wallet message (ed25519), so there is no password or email.

## How Solana is used

- **Wallet sign-in:** the wallet signs a one-time message; the backend checks the signature and issues a session.
- **Phoenix perps on mainnet:** market orders, reduce-only closes, USDC deposits and account registration are built as unsigned transactions with the Rise SDK and `@solana/kit`, simulated read-only over RPC, then signed and sent by the trader's wallet. After the wallet reports a signature the backend reads the transaction from chain and checks it is the one it built.
- **Reads:** positions, collateral, liquidation prices and funding come from Phoenix; the agent's plans and alerts attach to those live positions.
- **Onchain pool data:** chart candles come from Solana DEX pools through CoinGecko's onchain endpoints.

## What was built during the hackathon

Everything in this repo. The first commit is 3 December 2026: the backend, the agent, the Phoenix adapter and the mobile app were all written for these hackathons.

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

Configuration beyond keys: `PERP_ADAPTER` (`paper` by default, or `phoenix`), `PHOENIX_MAX_NOTIONAL_USD` and `PHOENIX_MAX_DEPOSIT_USD` (optional size caps on live orders and deposits; no cap when unset), `PHOENIX_DEFAULT_SLIPPAGE_PCT` (worst-price limit on Phoenix market orders, default 1), `TRIGGER_INTERVAL_MS` (trigger engine period, default 60 s), `AUTH_DOMAIN` (shown in the sign-in message). Agent: `LLM_MODE` (`live` when `ANTHROPIC_API_KEY` is set and the service is online, else `off`; `fixture` replays `backend/fixtures/llm`), `LLM_DAILY_BUDGET_USD` (live model spend allowed per rolling day, default 3) and `LLM_USER_DAILY_BUDGET_USD` (per user, default 0.5), `DEMO_WALLETS` (wallets allowed to run demo scenarios; required in production), `LLM_FAST_MODEL` / `LLM_SMART_MODEL` (the chat, default `claude-sonnet-5-5`) / `LLM_STRONG_MODEL`, `DEMO_ENABLED` (the demo route: on outside production; `1` turns it on in production, paper adapter only), `CORS_ORIGINS`, `ADMIN_TOKEN` (unlocks `details` on `/health`; unset means they are never served), `AUTH_RATE_PER_MINUTE` (sign-in calls per client IP per minute, default 60). Database: `DATABASE_SSL` (`auto` follows the URL's `sslmode`; `off`, `require`, `no-verify`), `DATABASE_POOL_MAX` (default 5).

### API

The OpenAPI spec is at `/openapi.json` (Swagger UI at `/docs`, a copy committed as `backend/openapi.json`, regenerated with `npm run openapi`). Authenticated routes take `Authorization: Bearer <token>`.

| Area | Endpoints |
| - | - |
| System | `GET /health` (public: `status`, `version`, `mode` live or offline, `adapter` paper or phoenix, `agent_model`; running figures such as model cost and the CoinGecko plan only in `details`, with header `x-admin-token` matching `ADMIN_TOKEN`) |
| Markets | `GET /markets`, `GET /markets/notable` (markets where something measurably unusual is happening, rules in code), `GET /markets/:symbol/pulse` (order book lean, trade flow, top Hyperliquid accounts' positioning), `GET /markets/:symbol`, `GET /markets/:symbol/stats` (CoinGecko context plus the venue's own funding and next funding time in `venue`), `GET /markets/:symbol/history?window=15m\|1h\|1d`, `GET /markets/:symbol/candles?interval=1m\|5m\|15m\|1h\|4h\|1d&limit=N` |
| Auth | `POST /auth/nonce`, `POST /auth/verify`, `GET /auth/me`, `POST /auth/logout` |
| Trading | `POST /orders/quote`, `POST /orders/preview` (what the order would mean before it is placed; builds nothing), `POST /orders/build`, `POST /positions/:id/close/build`, `POST /tx/confirm` |
| Portfolio | `GET /positions`, `GET /positions/:id`, `GET /portfolio` (with `reframed`: horizon P&L, moves against typical volatility, liquidation distance, long-term group, how many trades had a plan and kept to it, risk block). All take `?reveal=true` to show numbers hidden by `hide_pnl`. `POST /paper/reset` starts the practice account over (5 a day) |
| Thesis | `POST /positions/:id/thesis/draft`, `PUT /positions/:id/thesis`, `GET /positions/:id/thesis` (practice ids and live Phoenix ids like `phoenix:0:SOL`) |
| Playbooks | `GET /playbooks`, `POST /playbooks`, `PUT /playbooks/:id`, `DELETE /playbooks/:id`, `GET /playbooks/results`, `POST /positions/:id/playbook` |
| Watches | `POST /watches/draft` (plain words to a rule), `POST /watches`, `GET /watches`, `PUT /watches/:id`, `DELETE /watches/:id` |
| Trade record | `GET /positions/:id/debrief`, `GET /positions/:id/replay`, `POST /positions/:id/close-reason`, `GET /positions/:id/changes` and `POST /positions/:id/seen` (what changed since you last looked), `GET /agent/fingerprint` (how you trade) |
| Settings | `GET /settings`, `PUT /settings` |
| Agent | `GET /agent/chat`, `POST /agent/chat`, `DELETE /agent/chat`, `POST /agent/calc` (calculators, computed in code), `GET /agent/memory`, `POST /agent/memory`, `PUT /agent/memory/:id`, `DELETE /agent/memory/:id`, `GET /agent/overview` (what matters now, at most three items), `GET /agent/brief`, `POST /agent/brief/seen`, `GET /agent/feed`, `POST /agent/messages/:id/dismiss`, `GET /positions/:id/close/checkin`, `GET /digests`, `GET /digests/latest`, `POST /digests`, `GET /triggers` (raw trigger engine output), `GET /demo/access`, `POST /demo/scenario` (dev only, paper only) |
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

There is one TypeScript service (Hono, zod-openapi) with six modules in `backend/src/`:

| Module | Responsibility | State |
| - | - | - |
| `market` | CoinGecko client, caching, rate limiting, derived volatility, move and funding stats | Built |
| `api` | REST endpoints, wallet sign-in and the OpenAPI spec | Built |
| `jobs` | Scheduler: funding and open-interest snapshots, trigger engine tick | Built |
| `perps` | `PerpAdapter` interface, paper adapter, Phoenix adapter | Paper built; Phoenix reads, unsigned transaction building, plans and alerts on live positions |
| `agent` | Trigger engine (plain code), plans, playbooks, watches, alerts, close check-in, the brief and overview, calculators, the chat and its memory, each with a template fallback | Built |
| `record` | The record of every trade and its events: debrief, replay, and the figures behind "How you trade" | Built |

## How the Claude API is used

The agent informs; the user makes every trade. It never blocks, delays, changes or places a trade, and it gives no advice or price predictions.

- **Fast model (`claude-haiku-5-5`, effort low):** alerts for notifying triggers, plan and watch drafting, on-demand recaps. **Smart model (`claude-sonnet-5-5`, effort medium):** the Agent tab chat. **Strong model (`claude-opus-5-5`, effort low):** the close check-in only.
- **Tools offered (read only, no trading):** market data (`get_price`, `get_history_stats`, `get_funding_and_oi`, `list_markets`, `get_market_detail`, `get_price_path`, `get_chart_range`, `get_market_pulse`, `get_notable_markets`, `get_news` as a stub), the trader's own record (`list_positions`, `get_position`, `get_thesis`, `get_position_changes`, `get_account`, `get_trade_history`, `get_debrief`, `get_playbook_results`, `get_fingerprint`, `get_overview`, `get_recent_alerts`), maths done in code (`what_if`, `calculate`), a watch drafted for the trader to confirm (`watch_rule`), and notes (`get_user_memory`, `write_user_memory`). There is no tool that builds, signs or sends a transaction. Profit and loss come back empty when the trader hides them. The facts are fetched through the same tools before the call, so every message stores its evidence (trigger snapshot, tool calls and results, model, tokens).
- **Code computes, the model explains:** the brief, the overview, notable markets, "How you trade", the debrief, the replay and the calculators make no model call at all.
- **Chat replies:** up to five rounds of tool calls, then the model answers by calling a `reply` tool with the text, the markets and positions the answer is about, up to two buttons (open a market, a pre-filled order to review only when the trader asked for one, write a plan, confirm a watch) and follow-up questions. The model only names things: the server builds the cards from live data and checks every button, so no number on a card comes from the model. The chat saves short notes when the trader states a lasting rule or goal and uses them in later answers; the trader can read, edit and remove every note.
- **Every feature has a deterministic template** used with no key, offline, on error, on timeout, past the daily budget, or when the output fails the advice guard (`src/agent/guard.ts`) or carries a P&L figure. The check-in returns within 1.8 s (template if the model is slower) and the model's text replaces it when it arrives.
- **Cost guards:** model calls only for notifying triggers (max 10 per user per day) and user requests; scheduled recaps are template only; chat replies that call the model are capped per user per day (`AGENT_CHAT_DAILY_CAP`, default 60), with a 30 s budget each; the chat's system prompt and tool list are prompt-cached, so repeat chats read them from cache (cache reads and writes are counted in the cost); a daily dollar budget read from `llm_calls` (`LLM_DAILY_BUDGET_USD`, default 3, and `LLM_USER_DAILY_BUDGET_USD`, default 0.5), so it holds across restarts; capped `max_tokens`; `maxRetries: 0`. Usage is logged per call and stored in `llm_calls`. Tests and `npm run eval` never call the API.

## How CoinGecko API is used

CoinGecko is sine's source of market data (prices, history, cross-venue funding and open interest). The live venue's own numbers (Phoenix funding, mark price, open interest) are shown next to it, labelled by source. All CoinGecko calls go through one typed module, `backend/src/market/coingecko/client.ts`. That module caches each endpoint for its documented update interval, queues requests under the plan's rate limit, backs off on 429 and 5xx errors, and puts paid-plan endpoints behind capability flags with a fallback.

| Endpoint | Cache | Used for |
| - | - | - |
| `GET /coins/markets` | 45 s (Pro), 60 s (Demo) | Market cap and rank, 24h high and low, all-time high, circulating supply, fully diluted value and the coin logo for every market. |
| `GET /simple/price` | 20 s (Pro), 60 s (Demo) | Current price, 24h change and volume for each market. The 24h move is then placed in the asset's own move distribution. |
| `GET /derivatives` (`contract_type=perpetual`, by open interest) | 30 s | Per-venue perp tickers: funding rate, open interest, basis and spread. Gives the cross-venue funding range and the top venues list. It is also the Demo-plan fallback for aggregate funding and open interest. |
| `GET /derivatives/underlyings` (paid) | 30 s | Open-interest-weighted funding, total open interest, and 1h and 24h open-interest change per asset. These drive the open-interest change flags and the funding history sine records. |
| `GET /coins/{id}/market_chart?days=365` | 30 s | Daily closes for 7, 30, 90 and 365-day realized volatility, the daily move distribution ("once every N days"), max drawdown and typical recovery time. |
| `GET /coins/{id}/market_chart?days=90` | 30 s | Hourly prices for the hourly move distribution and finer drawdowns over 7, 30 and 90 days. |
| `GET /onchain/networks/{network}/pools/{pool}/ohlcv/{minute\|hour\|day}` | 15 s (1m) to 10 min (1d) | Chart candles for all six intervals from one deep pool per market (Solana pools on Orca, Raydium and Meteora where the coin trades there, the coin's home chain otherwise; set in `market/assets.ts`). 200 candles per call, shared by every `limit`. |
| `GET /key` (Pro), `GET /ping` | none | Plan detection at startup (Pro or Demo, rate limit). |

Derived stats are stored in the `market_stats` table and recomputed every 15 minutes. CoinGecko has no funding-rate history endpoint, so in live mode sine records funding and open interest every 5 minutes (`market_snapshots`) and ranks current funding against that history. Until 24 samples exist, the API says so plainly instead of returning a percentile.

Where it shows in the app: the Markets list (price, 24h move, logo), every market screen (chart, the 24h move against the coin's usual day, funding across venues, open interest, volatility, market cap, all-time high, supply, top venues), and every agent message, which quotes these numbers and stores them as evidence.

Planned next: `/news` for "what changed" context in check-ins, `/onchain/wallets/{address}/balances` for a spot portfolio view, and WebSocket price streams for real-time triggers.

Attribution: every market response includes a `source` block (provider, "Market data provided by CoinGecko", link) and the app shows it under the Markets list. Data provided by [CoinGecko](https://www.coingecko.com).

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

- `STATUS.md`: build notes from the first milestones (not kept up to date after 4 Dec)
- `DECISIONS.md`: choices made while building, one line of reasoning each
- `docs/VENUE.md`: why Phoenix, and how the live venue is wired
- `SUBMISSION.md`: the text for the two hackathon submissions

## License

MIT. See `LICENSE`.
