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
