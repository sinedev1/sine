# App status

_Updated 4 Dec 2026 (phone layout rebuild)._

## Layout

- Bottom tabs (Markets, Agent, You) are the only navigation; the hamburger menu and the web-style top bar are gone.
- The market screen is pushed from a row and fits one phone screen: price, candle chart, position card, one funding line, More sheet, and a Crest/Trough (or Add/Close) bar.
- The order is a modal with an on-screen number pad, so no system keyboard opens while trading. Amplitude and the order figures are bottom sheets.
- Candles come from `GET /markets/:symbol/candles` (one DEX pool per market, attribution in the More sheet). `src/api/candles.ts` reads the body in one place. If the endpoint is missing (older backend), the screen draws the wave line from `/history`.

## Works

- **API client** (`src/api/client.ts`) is the only module that calls the backend. Types are generated from `backend/openapi.json` (`npm run gen:api`), and `npm run check:api` checks that every operation (33 of 33) has a client call. The session token is kept in expo-secure-store, or localStorage on web. A 401 signs the user out.
- **Sign-in, behind one `Wallet` interface** (`src/wallet/`):
  - Practice: an ed25519 keypair made on the device. It is labelled as play money and keeps the Mock badge.
  - Phantom: the deeplink protocol (`connect`, `signMessage`, `signTransaction`, `disconnect`) with the x25519 encrypted handshake. The redirect comes from `Linking.createURL`, so it works from Expo Go (`exp://…/--/phantom/<method>`). The pure protocol code is in `phantomCore.ts`, with 9 unit tests (`npm test`). Phantom state is stored separately from the practice key.
  - Either wallet runs `GET /auth/nonce`, signs the message, then calls `POST /auth/verify`.
- **Paper trading for real:**
  - The ticket quotes with a debounced `POST /orders/quote`.
  - Submit runs `POST /orders/build`, then a confirm dialog showing the backend's figures, then `POST /tx/confirm`.
  - Positions and history come from `GET /portfolio` and `GET /positions?status=closed`.
  - Close runs `close/build`, then the confirm dialog, then `/tx/confirm`.
  - The top bar shows equity from the portfolio.
  - Sample rows appear only when the network fails, with a "Sample" badge.
- **Live Phoenix path** (Phantom only, `src/trading/execute.ts`, `src/app/venue.tsx`):
  - Before anything is signed, the confirm dialog shows the exact notional, collateral, fee and the "real money on Phoenix" line.
  - Then Phantom signs (`signTransaction`), the app checks that the fee payer signed, sends the transaction to the RPC, and polls `/tx/confirm` every 2 s for up to 120 s.
  - `not_registered`, `above_size_cap`, `below_min_size` and the other error codes get plain messages. `not_registered` links to the guided "Live trading on Phoenix" screen, which covers checking the account, registering and depositing.
  - Nothing is signed or sent without a tap on the confirm button.
- **Thesis:** after an order confirms, an optional "Why this ride?" sheet uses `POST …/thesis/draft` to suggest a time frame and typed invalidations from your words, then saves with `PUT …/thesis`. The "Your plan" link on a position opens it again to view or edit.
- **Close check-in:** requested at the same time as `close/build` and shown inside the close confirm. It can be dismissed in one tap and never holds up the close.
- **Settings:** every switch in `PUT /settings`:
  - hide numbers (show everything, hide results, hide all money)
  - recap cadence
  - agent on/off, check-in on close
  - each trigger
  Hidden values show as three calm dots, with a "Show" link that reveals them in one tap (`?reveal=1`).
- **Agent tab** (the feed as cards, with dismiss), **You tab** (reframed portfolio, hide numbers switch, history, latest recap row), **recap** (`/recap`: latest digest plus "Make one now"), **candles** (`GET /markets/:symbol/candles`, 1m to 1d, hold to read one), and the **wave line** (`GET /markets/:symbol/history`) as the fallback.
- The offline "Sample" positions were removed with the old trade screen. When the backend cannot be reached, the screens show the calm error state.

## Verified (4 Dec, after the rebuild)

- `npx tsc --noEmit`: clean.
- `npm test`: 9 of 9 pass.
- `npm run check:api`: 34 of 34.
- `npx expo lint` is not configured; no ESLint config was added.
- `node scripts/flow.mjs` walks the paper flow in headless Chrome at 402 by 874 against the backend (paper adapter, live data); `FLOW_FULL=1` adds the steps that can reach the model:
  - practice sign-in, Markets, the SOL market screen and its More sheet
  - the order modal: number pad, amplitude sheet, details sheet, quote, build, confirm
  - thesis draft and save, the position card and its sheet
  - a recorded SOL dip (`POST /demo/scenario`), then close
  - Agent, You, recap, settings with hide all money, Markets and You with numbers hidden
  It finishes with no console errors or warnings. Screenshots are `docs/screens/01-*.png` to `19-*.png`.
- `npx expo export --platform ios`: bundles without errors.

## Not verified

- Phantom on a real phone. The protocol is unit tested, but the full round trip with the Phantom app has not run.
- Live Phoenix end to end. No mainnet transaction was sent, on purpose. The registration body POSTed to the `submit_to` URL sends the signed transaction as base64; that encoding is an assumption.
- The public RPC used to send signed transactions (`EXPO_PUBLIC_SOLANA_RPC_URL`, default `https://api.mainnet-beta.solana.com`) is rate limited. Use a private RPC URL for anything more than a try.
- The native iOS simulator build of the new layout (only the iOS bundle export and the web build were checked here).
- The close check-in did not show in the last flow run: the backend answered `show: false` for that close.
- Holding the candle chart to read one candle was not exercised by the flow.

## Known differences between web and native

- Phantom sign-in is disabled on web, which shows "works on a phone with Phantom installed".
- Hover colours and the focus ring are web only. The slider's arrow keys are web only; on native it is an adjustable control.
- Fonts are static instances (no optical sizing) on both platforms.

## Notes

- After the `/demo/scenario` dip, positions are marked at the dipped price, but the market stage still shows the recorded spot price. That comes from the backend's demo, not the app.
- The agent's wording comes from the backend and is laid out as is. For example, "SOL is -12.6% since entry" is backend copy.
- No desktop two-column layout; the web build is phone width at any size.
