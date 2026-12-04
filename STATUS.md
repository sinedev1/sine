# Status

_Updated 3 Dec 2026 (milestone 1 complete)._

## Run it

```sh
cd backend && npm install && npm run dev     # http://localhost:8787, docs at /docs
OFFLINE=1 npm run dev                         # from recorded fixtures, no keys
npm test                                      # 45 tests, offline
```

Keys come from the root `.env` (`.env.example` lists the names). With no CoinGecko key the service runs offline automatically.

## Works

- **Scaffold:** a Node + TypeScript service on Hono with modules `market`, `perps`, `agent`, `api` and `jobs`.
- **Database:** migrations for every table in the brief's data model, plus `market_snapshots` and RLS policies. Runs on embedded PGlite, or on Postgres or Supabase through `DATABASE_URL`.
- **CoinGecko client** (`backend/src/market/coingecko/client.ts`): Pro/Demo detection, per-endpoint TTL cache, a rate-limit queue with backoff, capability flags with fallback, and recorded fixtures with a recorder (`npm run fixtures:record`).
- **Derived stats in `market_stats`:** 7/30/90/365-day realized volatility, daily and hourly move distributions ("once every N days"), max drawdown with typical recovery time, funding percentile against sine's own recorded history, and open-interest change flags.
- **API:** `GET /health`, `GET /markets`, `GET /markets/:symbol` (SOL, BTC, ETH: price, funding, open interest, top venues and volatility context), and `GET /markets/:symbol/stats`. OpenAPI at `/openapi.json`, Swagger UI at `/docs`, and a copy committed at `backend/openapi.json` (`npm run openapi`).
- **Jobs:** in live mode, funding and open interest are snapshotted every 5 minutes.

Verified on 3 Dec: `GET /markets/SOL` live with the Pro key, the same call offline from fixtures, and the test suite passing in a fresh clone with no `.env`.

## Limits to know

- **Funding percentile is null until sine has recorded 24 snapshots** (about 2 hours of live running). It covers less than 30 days until the service has run that long. CoinGecko has no funding history endpoint, and the API response says this.
- **Funding rates are percent per each venue's own interval and are not normalized** (see DECISIONS.md).
- **Offline data is frozen at 4 Dec 2026 00:17 UTC.**
- **No auth yet.** All current endpoints serve public market data.

## Stubbed

- `perps`: the `PerpAdapter` interface and types exist (`backend/src/perps/types.ts`); no adapters yet.
- `agent`: trigger kinds, severities and tool names only.
- `jobs`: only the snapshot job exists.

## Next (milestone 2)

The paper adapter, positions, thesis capture, the trigger engine with scripted price-path tests, and a read-only live Solana adapter once the venue is chosen (see docs/VENUE.md).
