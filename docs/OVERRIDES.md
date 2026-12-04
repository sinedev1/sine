# Changes to the build brief (3 Dec 2026, from the owner)

These override docs/BUILD-BRIEF.md wherever they disagree.

- The product is named **sine**. Use it in place of APP_NAME.
- We build the mobile app too (in `app/`), using the sine design language at `~/demo/sine` (start with `SINE-RAW-PIECES.md` and `design-language/DESIGN.md`). The brief's "frontend is out of scope" no longer holds.
- The demo should be live: real market data, and a real Solana perp venue chosen from research (see docs/VENUE.md when it exists).
- The user makes every trade and keeps full autonomy. The agent only informs.
- Keys are in the root `.env` (never commit, never print): `COINGECKO_API_KEY`, `HELIUS_RPC_URL`.
- The Helius URL is a **mainnet** RPC. Use it for reads only. Do not send any transaction, on any network, without the owner saying so.
- Repo layout: `backend/` (service), `app/` (mobile client), `docs/`.
- sine vocabulary (crest, trough, amplitude) belongs in the UI. The API uses standard trading terms.

## 3 Dec 2026, later

- The mobile app is **native, built with Expo (React Native)**, in `app/`. the owner chose this over a mobile web app.
- Live perp venue: Phoenix (see docs/VENUE.md). Read-only until the owner decides on real funds.
- the owner approved a live Phoenix demo with a few dollars of real USDC on mainnet, and is outside the US. Phoenix order and close building may be enabled. The backend still only builds unsigned transactions; the owner signs and sends every one from his own wallet. Keep sizes tiny and show the amount before signing.
- Pacifica is dropped.
- `ANTHROPIC_API_KEY` is now in the root `.env`. The budget is 100 dollars of credits in total, so be conservative: call the LLM only on a fired trigger or a user request (never in a loop or on a schedule), use the small fast model by default and the stronger one only for check-ins and reviews, cap output tokens, cache results, and run tests and evals from recorded fixtures. Any live LLM test run must be a handful of calls, not a suite.
