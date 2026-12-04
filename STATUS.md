# Status

_Updated 4 Dec 2026 (milestone 3 complete: the agent layer; backend deployed to Railway)._

## Run it

```sh
cd backend && npm install && npm run dev     # http://localhost:8787, docs at /docs
OFFLINE=1 npm run dev                         # CoinGecko and Phoenix from recorded fixtures, no keys
npm test                                      # 154 tests, offline, one file at a time (+4 real-Postgres tests with TEST_DATABASE_URL)
npm run harness                               # scripted price paths -> which triggers fire
npm run eval                                  # 18 scenarios: right triggers, no advice language (recorded model output)
npm run demo [-- http://localhost:8787]       # whole paper flow against a running service
npm run llm:record -- --yes                   # the only script that spends Claude credit (capped)
npm run phoenix:read -- <wallet>              # Phoenix read calls once, live
npm run phoenix:build-check -- [<wallet>]     # build unsigned Phoenix txs live + read-only simulation
```

Keys come from the root `.env` (`.env.example` lists the names). With no CoinGecko key the service runs offline automatically. Trades run on the paper adapter unless `PERP_ADAPTER=phoenix`, which builds unsigned Solana mainnet transactions for the wallet to sign and send (needs `HELIUS_RPC_URL`).

## For the app (answers to app/STATUS.md "Needs from backend")

- **Done 4 Dec:** `GET /markets/{symbol}/history?window=15m|1h|1d` (points `{t, price, index}`, oldest first; `index` is null; 1d has ~288 five-minute points, 15m and 1h are coarser and say so in `coarser_than_requested` and `note`). CORS on every route (any origin, `Authorization` allowed). `venue.funding_interval_hours` and `venue.next_funding_at` on `GET /markets` and `/markets/{symbol}`. `POST /orders/quote` and `GET /positions` already exist. Spec: `backend/openapi.json`.

- **Done 4 Dec, later:** `GET /markets/{symbol}/candles?interval=1m|5m|15m|1h|4h|1d&limit=N` (default 60, max 200): real OHLC candles `{t, t_unix, o, h, l, c, v}`, oldest first, with `last_candle_forming`, `missing_intervals` and `note`, from CoinGecko's onchain pool OHLCV (one deep USDC pool per market, named in `pool`). Live: 60/60 candles for every interval on SOL and BTC. `/history` is unchanged until the app switches. To use it: `npm run gen:api` in `app/`, then draw candles; the "CoinGecko's finest price history..." note only applies to `/history`.

## Works

- **Milestone 1:** scaffold, schema, CoinGecko client with cache, rate limit and fixtures, derived market stats, `GET /markets` and `/markets/:symbol`.
- **Wallet sign-in** (`backend/src/auth`): `POST /auth/nonce` and `/auth/verify` verify an ed25519 signature of a one-time message (base58 or base64) and issue a bearer token (hashed at rest, 7 days). Every authenticated query runs as the restricted role `sine_app` with `app.user_id` set, so row-level security is enforced, not bypassed (tested across two wallets).
- **Paper adapter** (`backend/src/perps/paper`): isolated-margin positions, $10,000 play balance per wallet, 5 bps taker fee, 2 bps spread, max 20x, maintenance margin 2.5% of notional, hourly-normalized funding accrual, liquidation. Every position reports liquidation price, distance to it and margin health. Builds clearly marked simulated transactions (`simulated: true`, `network: "paper"`, payload `sine-paper-sim:...`) that `POST /tx/confirm` executes with no chain call. Open, add (same side), reduce and close; one `decisions` row per action with `followed_plan` on closes.
- **Trading and portfolio API:** `POST /orders/quote`, `/orders/build`, `/positions/:id/close/build`, `/tx/confirm`, `GET /positions`, `/positions/:id`, `/portfolio` (plain).
- **Thesis capture:** `PUT` / `GET /positions/:id/thesis` with typed invalidations (`price_level`, `time_elapsed`, `funding_above`, `oi_drop`, `custom_text`). `POST /positions/:id/thesis/draft` returns a rule-based draft with no LLM, behind the `ThesisDrafter` interface; nothing is saved until the PUT. No thesis is fine.
- **Trigger engine** (`backend/src/agent`): every trigger in the brief plus `liquidated`, in plain code, with per-user thresholds and on/off switches (`GET` / `PUT /settings`), quiet hours (high severity ignores them), notify level, de-duplication, cooldowns and liquidation-distance re-arming. Each firing stores a `triggers` row with a data snapshot and the notify decision. `normal_move` is logged only. `close_in_drawdown` is queued in the background on a close request and never delays the close. Runs every 60 s and on paper events. `GET /triggers` lists them.
- **Price-path harness** (`backend/src/sim`): 17 synthetic scenarios and a replay of 72 recorded SOL hours, all through the real API, each firing exactly the expected triggers.
- **Phoenix transaction building, unsigned only** (`backend/src/perps/phoenix/tx.ts`, `trading.ts`): with `PERP_ADAPTER=phoenix`, `/orders/build` and `/positions/:id/close/build` return an unsigned mainnet transaction (market order on the cross-margin account; reduce-only close). The wallet is the fee payer and only signer, sizes are lot-rounded and capped ($50 notional), there is a worst-price limit and a description with the amounts, and a read-only simulation is attached. `POST /tx/confirm {reference, signature}` reads the reported transaction from chain, checks it is the wallet's and carries the built instruction, and writes the decisions row. `POST /venue/deposit/build` (USDC, capped $25), `POST /venue/register/build` (the client submits it to Phoenix, which co-signs) and `GET /venue/tx/:signature` cover a new wallet. The backend never signs or sends.
- **Phoenix adapter reads** (`backend/src/perps/phoenix`): markets (max leverage, fees, funding, open interest), funding percentile from 30 days of Phoenix's own hourly funding, a wallet's positions and account (liquidation price, health, risk tier). `GET /markets` and `/markets/:symbol` now carry a `venue` block with Phoenix's own funding next to CoinGecko's aggregate. `GET /venue/account` shows the signed-in wallet's real Phoenix account. Fixtures recorded 4 Dec 2026.

Verified on 4 Dec by hand against the running service (paper adapter, live CoinGecko): sign-in with a throwaway keypair, quote, build, confirm, thesis draft and save, positions, portfolio, settings, close build and confirm, triggers, venue account. Phoenix read calls run once live. Phoenix building verified live by building for a throwaway unfunded keypair (order, reduce-only close, deposit, registration: correct signers, simulation `AccountNotFound` as expected) and by read-only simulation against a public registered wallet (order and reduce-only close simulate OK, about 305k and 273k CU). No transaction was signed or sent.

- **Milestone 3, the agent** (`backend/src/agent`): Claude-written alerts for notifying triggers (fast model, template fallback, advice guard, evidence stored) at `GET /agent/feed` and `POST /agent/messages/:id/dismiss`; the close check-in at `GET /positions/:id/close/checkin` for paper and Phoenix positions (template within 1.8 s, strong model replaces it, never gates close/build); LLM thesis drafting (rule-based fallback); reframed `GET /portfolio` with horizon P&L, moves against typical volatility, liquidation distance, a long-term group and a risk block that is never hidden; `hide_pnl` (show, positions, all) on portfolio, positions and recaps, with `?reveal=true`; recaps on the user's cadence (template) and on demand (model) at `GET /digests`, `/digests/latest`, `POST /digests`; `POST /demo/scenario` (dip replays the largest recorded 24h SOL drop, -12.6%; also invalidation, near_liquidation, recover, reset).

Verified on 4 Dec: `npm test` 148/148 offline; `npm run eval` 18/18; `npm run demo` end to end against a running service, once with templates and once with the live model (real alert, check-in, thesis draft and recap seen). 9 real Claude API requests in the whole milestone, about $0.032 in total.

- **Deployed (4 Dec):** https://backend-production-2f31927d.up.railway.app on Railway (project `sine`: `backend` service from `backend/Dockerfile`, Railway Postgres). Paper adapter, live CoinGecko, live model, `DEMO_ENABLED=1`. Redeploy steps are in README.md, "Deployment". Fixes for real Postgres: pool settings (TLS option `DATABASE_SSL`, size, timeouts, a handler for dropped idle connections) and migrations on one pooled client under an advisory lock.

Verified on 4 Dec against the public URL: `GET /health` (`database: {kind: postgres, ok: true}`, mode live, CoinGecko pro), `GET /markets/SOL` (live price and Phoenix venue block), `GET /docs` and `/openapi.json` (200), migrations applied on first boot, `npm run demo` once end to end (sign-in, open, model thesis draft, dip replay, two model alerts, hidden numbers, check-in template then Opus text, close, model recap: 5 Claude requests, about $0.016), and a restart kept a signed-in wallet's session, settings and paper balance. Not run: `test/postgres.test.ts` against the Railway database (it has no public proxy and running it in the container needs an SSH key registered with Railway).

## Limits to know

- **Funding:** the paper adapter and triggers use Phoenix's hourly rate and its own 30-day history when reachable, otherwise CoinGecko's aggregate (assumed per 8 hours) and sine's own snapshots (null until 24 samples).
- **Offline data is frozen** at 4 Dec 2026 00:17 UTC (CoinGecko) and 00:45 UTC (Phoenix). Offline prices do not move, so offline triggers only fire in the harness.
- **One paper position per market per wallet** (adding on the same side merges; the opposite side must be closed first).
- **With `PERP_ADAPTER=phoenix`** positions and portfolio read the venue, and orders and closes build unsigned mainnet transactions. Theses and the `close_in_drawdown` check-in still need the paper adapter. Offline, or without `HELIUS_RPC_URL`, Phoenix building returns 501.
- **Not yet run end to end with real funds:** the owner's wallet needs a Phoenix account and a few USDC first (REQUESTS.md).
- **Notifications are not delivered.** Notifying triggers go to a stub `Notifier` (push is later); the alert is in the feed.
- **The model check-in takes about 3 to 4 s** on Opus 5.5, so the first GET usually returns the template and the model text appears in the feed (and on the next GET within 15 minutes) a few seconds later.
- **The demo overlay is per process and global:** a scenario moves the price for every user of that market until `reset`. This includes the public deployment, where the route is on (`DEMO_ENABLED=1`) for any signed-in wallet.
- **Recorded model responses** in `backend/fixtures/llm` are replayed by key; their numbers belong to the recorded situation, so the eval checks their language, not their figures.

## Stubbed

- `get_news` tool (returns `available: false`; no news source yet).
- Push delivery (`Notifier` interface, log-only).

## Next

Weekly process review, agent chat and memory endpoints, push delivery (milestone 4). Point the app at the Railway URL.
