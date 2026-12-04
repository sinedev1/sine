# Requests

Things the build needs from the owner or Go. Each says what, why, and which plan or tier.

## Open

1. **Confirm the CoinGecko plan.** `/key` reports plan `"Other"` (500 req/min, 500k credits/month) on the Pro API. All paid REST endpoints in the brief answer. Please confirm whether the plan includes **WebSocket** and **webhooks**. Milestone 5 needs one of them for real-time triggers. Until then sine polls.
2. **`ANTHROPIC_API_KEY` in the root `.env`.** The agent's messages (milestone 3) need it. Per the brief: a small fast model for routine checks and a stronger one for check-ins and reviews.
3. **Solana devnet RPC URL.** `HELIUS_RPC_URL` is mainnet and is used for reads only. The live perp adapter (milestone 2) needs a devnet RPC if the chosen venue has a devnet deployment. A Helius devnet URL or the OrbitFlare plan offered by the perps hackathon would work.
4. **Supabase project (`DATABASE_URL`) and a hosting account (Railway, Fly or Render).** These are needed for the public deployment in milestone 4. Until then the backend runs on embedded PGlite.
5. **Commit `docs/`.** The brief and overrides are untracked; this milestone's scope didn't include committing them.

## Done
- CoinGecko key (Pro) present in `.env` and working.
