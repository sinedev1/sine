# Decisions

One line of reasoning per choice. Newest at the bottom of each section.

## Milestone 1 (3 Dec 2026)

### Stack and layout
- **Service lives in `backend/`, run with `cd backend && npm install && npm run dev`.** This matches the repo layout in OVERRIDES.md. There is no root package.json, so the backend stays self-contained.
- **Hono + `@hono/zod-openapi` + Swagger UI.** Route schemas are zod objects, so the OpenAPI spec at `/openapi.json` (UI at `/docs`) is generated from the same code that validates and types responses.
- **`tsx` for dev and start, with no build step.** That is one less thing to break before Dec 8. `tsc --noEmit` (`npm run typecheck`) keeps types honest.
- **Default port 8787**, overridable with `PORT`.

### Database
- **Embedded PGlite by default, node-postgres when `DATABASE_URL` is set.** PGlite is real Postgres compiled to WebAssembly, so a fresh clone runs with zero setup, and the same SQL runs on Supabase later.
- **Plain SQL migrations in `backend/migrations`, applied on startup and tracked in `schema_migrations`.** They are portable to Supabase with no ORM lock-in, and each file runs in a transaction.
- **Row-level security keyed on `current_setting('app.user_id')`, not Supabase's `auth.uid()`.** The same policies run on PGlite and Supabase, and the service sets the variable per request. Owners and superusers bypass RLS, so API queries also filter by user.
- **Brief table and column names kept. Extra columns are additive:** `settings.trigger_thresholds`; `positions.collateral, close_price, external_id, horizon_class`; `triggers.severity`; `agent_messages.trigger_id, created_at`; `market_stats.volatility_daily, max_drawdown, oi_flags, sample_count, data_from, data_to`.
- **New table `market_snapshots`.** CoinGecko has no funding-rate history endpoint, so sine must record its own to compute a 30-day funding percentile.
- **Enum-like fields are `text` with check constraints.** They are easier to extend than Postgres enums during a hackathon.

### CoinGecko
- **Key tier: Pro.** The key is rejected by `api.coingecko.com` (error 10010, "use pro-api") and accepted by `pro-api.coingecko.com` with header `x-cg-pro-api-key`. `/key` reports plan `"Other"`, 500 requests/min and 500,000 monthly credits.
- **Paid REST endpoints verified with this key (all HTTP 200):** `/derivatives/underlyings`, `/coins/{id}/ohlc?interval=hourly`, `/news`, `/insights`, `/coins/top_gainers_losers`, `/onchain/wallets/{address}/balances`, `/onchain/networks/solana/tokens/{address}`. Webhooks and WebSocket were not probed; the `websocket` capability stays off until milestone 5.
- **Tier is detected automatically at startup** (`/key` on Pro, then `/ping` on Demo). `COINGECKO_TIER` can force it. With a Demo key, paid capabilities turn off and fallbacks are used.
- **Own thin fetch client instead of `@coingecko/coingecko-typescript`.** sine needs a swappable transport (live, recorded fixtures, recorder), a per-endpoint TTL cache and a shared rate-limit queue. A small typed module gives that directly, and it is still the only place that calls CoinGecko.
- **Paths and parameters confirmed against docs.coingecko.com/llms.txt and the linked reference pages.** Cache TTLs come from each page's "Cache / Update Frequency": simple/price 20 s Pro and 60 s Demo; derivatives, underlyings and market_chart 30 s; ohlc 15 min.
- **Price history uses `market_chart` auto granularity:** `days=365` gives daily points at 00:00 UTC and `days=90` gives hourly points. This works on every plan, so no paid `interval` parameter is needed.
- **Rate limit is 90% of the plan limit** (450/min on this key; 27/min on Demo), with at most 4 requests in flight. A 429 honors `Retry-After` and pauses the whole queue. 5xx and network errors back off exponentially with jitter, up to 4 retries. Other 4xx errors are not retried.
- **A 401/403 or error 10005 on a flagged endpoint turns that capability off at runtime.** The market service then falls back. For example, without `/derivatives/underlyings` it computes OI-weighted funding and summed OI from `/derivatives` tickers.
- **Fixtures are committed (about 860 KB, recorded 4 Dec 2026 00:17 UTC).** Tests and offline mode need them in a fresh clone. They are keyed by path and sorted params, and `/key` responses are never recorded.
- **Offline mode turns on with `OFFLINE=1` or when no key is set.** A fresh clone works without a `.env`.
- **The market service always asks for all three assets in batch calls** (simple/price, underlyings). One upstream call serves every market, and offline requests match the recorded fixtures exactly.

### Derived stats (maths)
- **Volatility = sample stdev of daily log returns, annualized with sqrt(365).** Crypto trades every day. Windows are 7, 30, 90 and 365 days.
- **User-facing moves are simple percent returns between 00:00 UTC daily closes, or between hourly points.** "Once every N days" = days in sample / number of moves at least that large. Up, down and absolute moves are reported separately. If a move never happened, the API says "not seen in N days" and does not invent a frequency.
- **CoinGecko appends a partial "now" point to every chart, and it is dropped** so the last return is a full period.
- **The 24h move is CoinGecko's rolling 24h change, placed in the 365-day daily-close distribution.** This is close enough for context, and the difference is noted here.
- **`abnormal` means |24h change| ≥ 2 standard deviations of 365-day daily moves.** This matches the brief's abnormal_move definition.
- **Drawdown episodes run from a peak to the first return to that peak.** Typical recovery time is the median peak-to-recovery days of recovered episodes deeper than the window's threshold (7d: 3%, 30d: 5%, 90d and 365d: 10%). Windows up to 90 days use hourly prices; 365 days uses daily.
- **Funding percentile = mid-rank percentile of current funding within sine's own snapshots from the last 30 days.** It is null until 24 samples exist, and `full_window` is false (with a note) until about 30 days are covered. Snapshots are taken every 5 minutes, in live mode only, because offline data would repeat one moment.
- **Funding rates are percent per each venue's funding interval, as CoinGecko reports them, and are not normalized.** CoinGecko does not expose intervals: most venues fund every 8 h, Hyperliquid hourly. The API says this in `funding.interval_note`.
- **Open-interest flags default to a sharp move of ≥5% in 1 h or ≥15% in 24 h.** These are inclusive thresholds; per-user thresholds come with the trigger engine.
- **Stats are recomputed when stored rows are older than 15 minutes.** They come from daily and hourly data, so a faster refresh adds nothing.
- **`funding_pctile` and `oi_flags` describe the current state and are stored on the `30d` row of `market_stats`.**

### API
- **Units are in the field names:** `*_pct` is percent (5 = 5%), `*_usd` is US dollars, and times are ISO 8601 UTC. Field names use standard trading terms.
- **Market symbols are `SOL`, `BTC` and `ETH`.** Matching is case-insensitive, and a `-PERP` suffix is accepted.
- **Every market response carries a `source` block with the CoinGecko attribution text and link**, so the app can display attribution.
- **`GET /markets/:symbol/stats` exposes the raw `market_stats` rows.** The agent and debugging will want the full distributions.
- **I did not commit `docs/` (the brief and overrides).** It is outside this task's scope; the owner can commit it.

## Milestone 2 (3 to 4 Dec 2026)

### Auth and database
- **Sign-in message is SIWS-style plain text naming the wallet, a one-time nonce (10 min) and that it is not a transaction.** The wallet signs the exact bytes; the nonce is claimed before the signature check, so a failed attempt burns it.
- **Signatures accepted as base58 (Solana convention) or base64**, auto-detected or set by `signature_encoding`.
- **Opaque random bearer tokens, stored only as SHA-256 hashes, valid 7 days.** Simpler than JWTs and revocable (`POST /auth/logout`).
- **Per-user queries run as a restricted role `sine_app` with `app.user_id` set (`db.asUser`).** The service's own role owns the tables and bypasses RLS, so switching role is the only way the existing policies actually apply. Each query or transaction sets both locally.
- **Base58 is a small in-repo function, not a dependency.** It is about 40 lines and tested by round trip.

### Paper adapter
- **Starting play balance: $10,000 per wallet**, created at first sign-in. Large enough to try several positions, small enough to feel real.
- **Isolated margin, one position per market per wallet.** Same-side orders add (weighted entry); the opposite side must be closed first. This keeps liquidation per position and matches how the app shows positions.
- **Fees 5 bps taker on open and close, fills 2 bps worse than mark, max 20x.** Close to Phoenix (3.5 bps taker) while keeping round numbers.
- **Maintenance margin 2.5% of notional**, half the initial margin at max leverage, the same 50% ratio Phoenix uses.
- **Liquidation loses the whole collateral.** Price P&L is booked at the liquidation price; what is left at that price is recorded as a liquidation penalty in fees.
- **Funding accrues continuously at the current hourly rate and mark**, settled on each sync (reads, trades, engine tick); longs pay positive funding.
- **Execution at confirm time, at the then-current price.** Built paper transactions expire after 2 minutes; an optional `slippage_pct` rejects the confirm if the fill moved further from the quote. Confirming twice returns the first result.
- **Simulated transactions are a base64 JSON payload prefixed `sine-paper-sim:`** with `simulated: true` and `network: "paper"`, so no client can mistake one for a Solana transaction.
- **`followed_plan` on a close or reduce is true when an invalidation was hit, the horizon passed or the target was reached; false when a thesis exists and none of those holds; null with no thesis or on opens.**

### Market data and Phoenix
- **Phoenix reads use its public REST API directly, not the `@ellipsis-labs/rise` SDK.** Every read needed is a plain GET verified in VENUE.md, which records cleanly as fixtures; the SDK (bun-first, changing daily) is only needed for transaction building.
- **Phoenix follows the same offline switch as CoinGecko.** Offline, both serve recorded fixtures.
- **Market config comes from the single `/v1/view/exchange/markets` list (cached 5 min)**, not per symbol, so a wallet with 100 positions costs one call.
- **Venue funding is shown in a separate `venue` block, labelled by source, and the CoinGecko `funding` block is unchanged.** CoinGecko's per-ticker funding for Phoenix is a placeholder.
- **Phoenix funding is percent per hour** (`current_funding_rate` x 8760 = `annualized_funding_rate`); the venue funding percentile ranks it within 30 days of Phoenix's hourly history (720 samples), so it works from the first minute.
- **The paper adapter and triggers prefer Phoenix funding** (known interval, real venue), falling back to CoinGecko's aggregate assumed per 8 hours.
- **Phoenix position ids are `phoenix:{subaccount}:{symbol}`**; subaccount 0 is cross margin (collateral shown as that market's initial margin), others are isolated.
- **Fixtures include a real active Phoenix wallet's trader state** (public on-chain data, found from a public fill) so tests cover a populated account.

### Trigger engine
- **Rules are pure functions (`agent/triggers.ts`); the engine handles storage, de-duplication and notify decisions.** The harness and tests exercise the same code the service runs.
- **De-duplication: invalidation, horizon and liquidation fire once per condition; funding_extreme once per 8 h, oi_shift per 4 h, abnormal and normal moves per 24 h, overtrading per 24 h** (all per-user settings).
- **Liquidation-distance levels re-arm once distance is 2 points above the level again**, so a position that recovers and falls back is warned again. Only the tightest level crossed fires.
- **Moves are the rolling 24h change in standard deviations of the asset's daily moves (365 days).** Below 1 sd nothing is logged; 1 to 2 sd is `normal_move` (logged, never notifies); 2 sd and over is `abnormal_move`.
- **`close_in_drawdown` needs a loss of at least 1% of collateral** (setting `min_loss_pct`), so closing a fresh position down only the spread is not a drawdown.
- **The close check-in is queued in the background with the position as it was when the close was requested**, so it is still evaluated if the client confirms the close first. Tests check the close returns while a slow check-in is still running, and that a failing check-in does not fail the close.
- **Added trigger kind `liquidated` (high).** The brief's table has none, but the user must hear about it.
- **`agent_enabled = false` stops all triggers, including `liquidated`**; the position still shows `status: "liquidated"`.
- **Notify policy:** high severity always notifies (ignores quiet hours and notify level); `normal_move` and `close_in_drawdown` never push; others follow notify level and then quiet hours. Every row records why (`notify_reason`).
- **Push delivery is a stub `Notifier`.** The decision and the row are real.
- **The engine runs every 60 s in both live and offline mode, plus on paper events** (trades trigger the overtrading check, liquidations the `liquidated` trigger).

### Thesis
- **The draft is rule-based regular expressions plus one volatility-based suggestion** (two typical daily moves against entry, kept inside the liquidation price, marked `origin: "suggested"`). `ThesisDrafter` is the seam for the LLM version.
- **PUT replaces the whole thesis and its conditions.** Simpler for the client than patching conditions.
- **`horizon_class`: up to 3 days short, up to 30 medium, longer long**, set when the thesis is saved.
- **`funding_above` is expressed per `per_hours` (default 8)** because traders quote 8-hour funding.

### API and tests
- **`GET /triggers` exposes raw engine output.** It is not in the brief, but it is the only way to see the engine work before milestone 3's agent feed.
- **Close requests take `{pct}` (default 100); under 100 is a reduce.**
- **Tests run one file at a time (`fileParallelism: false`)** to keep load low; each file starts its own in-memory Postgres.

## Phoenix transaction building (4 Dec 2026, after milestone 2)

Approved in OVERRIDES.md (3 Dec): a live demo with a few dollars of real USDC on mainnet, with the owner signing and sending every transaction from his own wallet.

- **The backend builds unsigned transactions only.** The wallet is fee payer and the only signer sine asks for. The Rise SDK client is created with no RPC URL, so its own send helpers have nowhere to send to. The Solana RPC is wrapped in a reader with no send method (blockhash, `simulateTransaction` with sigVerify off, reading back signatures).
- **Orders go to Phoenix's cross-margin account (subaccount 0).** It is the account Phoenix registers by default and needs no extra transfer instruction. `collateral_usd` x `leverage` sets the notional; the quote reports the lot-rounded size, notional and the margin that uses. Isolated subaccounts are possible later through Phoenix's isolated-order builder.
- **Market orders carry a worst-price limit**: 1% from mark for opens, 2% for closes. Closes are reduce-only, on the opposite side, and use all lots at 100%.
- **Size caps: $50 notional per order and $25 per deposit** (`PHOENIX_MAX_NOTIONAL_USD`, `PHOENIX_MAX_DEPOSIT_USD`). They keep the demo tiny, as the approval asks. Every build returns a description with the size, notional, margin, fee and worst price, to show before signing.
- **Builds are preflighted and simulated.** Before building, sine checks that the exchange is active, the wallet is registered, the account can add risk and it has enough free collateral. Every built transaction is then simulated read-only and the result is returned with it, so a failing order shows up before the wallet is asked to sign.
- **Compute budget: 1.4M CU limit and a 5,000 micro-lamport priority fee** (at most about 0.000007 SOL). A Phoenix order on a busy account used about 317k CU, more than the 200k default.
- **`/tx/confirm` for Phoenix takes the signature the wallet reports and reads the transaction from chain.** It must be paid by the signed-in wallet and contain the exact Phoenix instruction sine built for that reference, so a different transaction cannot confirm it. It stays `pending` until confirmed. A failed transaction is recorded without a decisions row. A confirmed one writes the decisions row, with no paper position id; the Phoenix position id goes in the context.
- **Registration uses Phoenix's no-referral builder and sine does not relay it.** Phoenix's onboarder must co-sign, which Phoenix's own `send-register-ixs` endpoint does. Relaying from the backend would mean the backend submits a transaction, so the client posts it instead (`submit_to`). Registering at phoenix.trade works too.
- **Phoenix building is off when offline or without `HELIUS_RPC_URL`** (501 `not_enabled`). Offline tests use a fake RPC reader. They serve the SDK's one HTTP read (the exchange snapshot, trimmed to SOL, BTC and ETH) from a fixture, through a fetch stub that refuses every other URL.
- **`close_in_drawdown` runs on paper closes only for now.** The engine's check uses the paper position model. Phoenix closes are never delayed either way.
- **Pinned `@ellipsis-labs/rise@0.12.1` and `@solana/kit@8.6.0`** (Rise's peer range is `^8.4.0`).

## Milestone 3 (4 Dec 2026): the agent layer

### Market additions
- `GET /markets/:symbol/history` uses CoinGecko `market_chart?days=1` (5-minute points) for every window, so 15m and 1h are coarser than requested; the response says so (`coarser_than_requested`, `note`) rather than interpolating. `index` is null (CoinGecko has no index price). The 1-day fixtures were recorded at 03:28 UTC, the rest at 00:17.
- `venue.next_funding_at` snaps Phoenix's last funding time to the interval grid and rolls forward.
- CORS allows any origin unless `CORS_ORIGINS` is set; bearer tokens, not cookies, so this is safe for now.

- **Chart candles come from CoinGecko's onchain pool OHLCV (GeckoTerminal data), not our own sampling or Phoenix.** It is the only CoinGecko source finer than 5 minutes (coin `/ohlc` is 30-minute candles at best, with a 15-minute cache), it has minute/hour/day timeframes with aggregates that map one to one onto 1m, 5m, 15m, 1h, 4h and 1d, it has history from the first request (no warm-up after a deploy), and it keeps CoinGecko as the source. The cost is that prices are trades in one DEX pool, not the cross-exchange aggregate: measured over a day, the median gap to `market_chart` was under 0.04% for the three pools chosen. Pools: the most active USDC pool with fresh indexing (Orca SOL/USDC and cbBTC/USDC on Solana, Uniswap v3 WETH/USDC 0.05% on Ethereum); Base pools trailed by about 3.5 minutes and the token-level OHLCV endpoint picked a SOL/MONERO pool, so both were rejected. No sampler for the forming candle: the pool index trails trades by about 10-30 s, and mixing in the aggregate price would put a different price basis into one candle. Empty intervals are never filled (`include_empty_intervals` off); they are counted in `missing_intervals`. One upstream call per pool and interval, always for 200 candles, cached 15 s (1m) to 10 min (1d): at most about 8 requests per minute per market even if every interval is polled.

### LLM use and budget
- Models: `claude-haiku-5-5` for alerts, thesis drafting and on-demand recaps; `claude-opus-5-5` at effort low for the close check-in only. No `thinking` parameter. Tool choice is `auto` (forced tool choice is rejected with thinking on Opus 5.5).
- The model is called only for notifying triggers (at most 10 per user per day) and for user requests (draft, check-in, on-demand recap). Scheduled recaps and non-notifying triggers are template only. `LLM_MAX_REQUESTS` caps requests per process; each call is at most three requests (two tool rounds), `maxRetries: 0`, with a timeout.
- Facts are fetched through the same read-only tools before the call and passed in, so evidence exists even if the model calls no tool; the tools are still offered. Every call is logged and stored in `llm_calls` (tokens, cost, latency, outcome).
- Tests, the eval and the harness never call the API: they use templates or `FixtureLlm` (recorded responses in `backend/fixtures/llm`, keyed by feature). `npm run llm:record -- --yes` is the only script that spends credit.

### Output rules
- Every model text passes the advice guard (should, recommend, "consider closing", imperatives, "time to", predictions, price targets, certainty, returns claims, buy the dip). The user's own quoted words are excluded. "suggested" on its own is allowed (the drafter labels proposed levels that way); "I suggest" and "suggest you" are not.
- Alerts carry no P&L figure (no dollars, no percent of collateral) because the user may hide numbers; a model alert with one falls back to the template. Prices, moves and liquidation distance are always allowed.
- A failing model text falls back to the template; the reason is stored in the evidence (`fallback_reason`).

### Close check-in
- `GET /positions/:id/close/checkin` waits at most 1.8 s for the model and otherwise returns the template; the model text replaces it in the stored message when it arrives. It is shown only when the position is in drawdown and no invalidation is hit. It never gates or delays `close/build` (tested in parallel). A check-in from the last 15 minutes is reused. Phoenix positions get one too, without a thesis.

### Portfolio and hide-numbers
- `hide_pnl`: `show`, `positions` (per-position P&L nulled), `all` (balances, collateral and notional nulled too). Money fields became nullable in `Position` and the portfolio account; the default `show` is unchanged. `?reveal=true` shows everything for one call without changing the setting. Liquidation price, distance and margin health are never hidden, and high-severity alerts always notify and appear in `reframed.risk`.
- Positions with a horizon over 30 days (horizon class `long`) form a long-term group whose per-position P&L is hidden by default.
- Moves are judged against the asset's daily standard deviation scaled by the square root of days held.

### Recaps and demo
- Recaps on the user's cadence (daily by default) are written by the 15-minute job from templates; the first waits until the user has a position. `POST /digests` writes one on demand with the model.
- `POST /demo/scenario` is dev only (off when `NODE_ENV=production` unless `DEMO_ENABLED=1`) and paper only. It overlays a price multiplier on one market for the whole process. "dip" replays the largest 24h drop in the recorded 90-day SOL series (-12.59%, ending 3 Dec 13:00 UTC).

## Deployment (4 Dec 2026)

- **Railway, with Railway's own Postgres instead of Supabase.** One project (`sine`) holds both, `DATABASE_URL` is a reference variable to the database's private-network URL, and nothing else needs an account. The code stays plain Postgres, so Supabase is still a variable change away.
- **Deployed from the local directory with `railway up backend --path-as-root`, not GitHub.** No GitHub app install on the private repo; a deploy is one command.
- **A Dockerfile, not Railpack.** `tsx` is a dev dependency and the service has no build step, so the image runs `npm ci` with dev dependencies and starts `tsx src/index.ts` directly (not through npm, so SIGTERM reaches the process and the pool closes). Migrations, fixtures and tests are copied in explicitly.
- **`PORT=8787` is set on the service** so the app, the Dockerfile and the generated domain's target port agree instead of depending on Railway's injected default.
- **TLS follows the URL by default (`DATABASE_SSL=auto`).** Railway's private network needs none. `require` and `no-verify` strip `sslmode` from the URL, because node-postgres lets the connection string override its `ssl` option and reads `sslmode=require` as full verification, which fails on self-signed certificates.
- **Pool: 5 connections, 10 s connect timeout, 30 s idle timeout, keep-alive, and an `error` listener.** Without the listener a dropped idle connection (database restart) would crash the process.
- **On Postgres each migration runs inside `db.transaction` on one client under `pg_advisory_xact_lock`, and re-checks `schema_migrations` after taking the lock.** A pool sends each query to any client, so the old `begin; ...; commit;` string could leave a client in an aborted transaction on failure. Railway also starts the new deployment before stopping the old one, so two processes can migrate at once. PGlite keeps the old path.
- **The row-level security role works unchanged on Railway.** Railway's `postgres` login is a superuser and owns the tables; `set_config('role', 'sine_app', true)` per transaction drops to the restricted role, so policies apply. This was exercised through the deployed API by the demo flow; `test/postgres.test.ts` covers it directly against any real server (`TEST_DATABASE_URL`).
- **`DEMO_ENABLED=1` in production, paper adapter only.** `demoEnabledFrom(env)` mounts `/demo/scenario` in production only when the flag is set and `PERP_ADAPTER` is paper; the handler still answers 501 for any other adapter. The demo needs it on the public URL.

