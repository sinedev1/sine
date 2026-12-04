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
