# Requests

Things the build needs from the owner or Go. Each says what, why, and which plan or tier.

## Open

1. **Confirm the CoinGecko plan.** `/key` reports plan `"Other"` (500 req/min, 500k credits/month) on the Pro API. All paid REST endpoints in the brief answer. Please confirm whether the plan includes **WebSocket** and **webhooks**. Milestone 5 needs one of them for real-time triggers. Until then sine polls.
2. **Supabase project (`DATABASE_URL`) and a hosting account (Railway, Fly or Render).** These are needed for the public deployment in milestone 4. Until then the backend runs on embedded PGlite.
3. **Accept the Xcode license (`sudo xcodebuild -license`).** Until then `git` on this machine only works with `DEVELOPER_DIR=/Library/Developer/CommandLineTools`.
4. **Confirm the Phoenix fixture wallet is fine to keep.** `backend/fixtures/phoenix` includes the public trader state of one active Phoenix wallet (found from a public fill) so tests cover a populated account. Swap in the owner's own wallet once it has a position (`npm run fixtures:record:phoenix -- <wallet>`).
5. **Phoenix live demo: the owner's wallet needs a Phoenix trader account and a few USDC.** Register at phoenix.trade (simplest), or use `POST /venue/register/build` and post the signed transaction to Phoenix. Then deposit with `POST /venue/deposit/build` (capped at $25) and run with `PERP_ADAPTER=phoenix`. The wallet signs and sends every transaction; the backend never does.

## Done
- `ANTHROPIC_API_KEY` in `.env` (not used until milestone 3).
- Devnet RPC no longer needed: Phoenix has no devnet; the owner approved a tiny live mainnet demo (OVERRIDES.md).
- `docs/` committed.
- CoinGecko key (Pro) present in `.env` and working.
